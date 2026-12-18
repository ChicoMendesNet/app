/**
 * @file JobService.gs
 * @description Fila de tarefas em segundo plano (processamento assíncrono) com gatilho de tempo do Apps Script.
 * @responsibilities Enfileira tarefas conhecidas, executa pelo gatilho a cada 10 minutos, registra estado e erro.
 * @integrations ScriptApp (gatilho), PropertiesService, AppLockService, DashboardService, HealthCheckService.
 * @data Registro curto de cada tarefa (id, nome, estado, quem pediu, datas, resumo ou erro). Guarda as últimas 50.
 * @security Só tarefas da lista HANDLERS rodam (nada é executado a partir do payload). Enfileirar e consultar exigem ADMIN.
 * @extension Para uma tarefa nova, acrescente a função em HANDLERS e uma descrição em tools/gen-api-docs.js se mudar a API.
 *
 * Por que existe: o Apps Script roda cada chamada do navegador por até 6 minutos e a página espera a resposta. Trabalho
 * pesado e repetitivo (como remontar o Painel, que lê 8 abas) roda aqui, fora do clique do usuário, e o resultado vai
 * para o cache. Instalação do gatilho (uma vez, pelo editor do Apps Script): rodar installJobTriggers.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var JobService = (function() {
  var INDEX_KEY = 'JOBS_INDEX';
  var JOB_PREFIX = 'JOB_';
  var MAX_JOBS = 50;
  var TICK_MINUTES = 10;
  var TICK_FUNCTION = 'processJobsTick';
  var MAX_RUNTIME_MS = 4 * 60 * 1000;   // deixa folga para o limite de 6 min do Apps Script
  var STUCK_AFTER_MS = 10 * 60 * 1000;  // 'running' há mais que isso = execução morreu

  /** Tarefas permitidas. Cada uma devolve um resumo pequeno (vai para as propriedades do script). */
  var HANDLERS = {
    'dashboard.refresh': function() {
      var snapshot = DashboardService.refreshCache();
      return { generatedAt: snapshot.generatedAt };
    },
    'health.check': function() {
      var report = HealthCheckService.run();
      return { overall_status: report.overall_status, timestamp: report.timestamp };
    }
  };

  function props() { return PropertiesService.getScriptProperties(); }

  function readIndex() { return JsonService.parse(props().getProperty(INDEX_KEY), []) || []; }

  function writeIndex(ids) { props().setProperty(INDEX_KEY, JsonService.stringify(ids)); }

  function readJob(id) { return JsonService.parse(props().getProperty(JOB_PREFIX + id), null); }

  function writeJob(job) { props().setProperty(JOB_PREFIX + job.id, JsonService.stringify(job)); }

  function invalid(message) {
    var error = new Error(message);
    error.code = 'VALIDATION';
    return error;
  }

  /** Enfileira uma tarefa. Se já houver uma igual esperando, devolve a existente (sem duplicar). */
  function enqueue(name, requestedBy) {
    if (!Object.prototype.hasOwnProperty.call(HANDLERS, name)) {
      throw invalid('Tarefa desconhecida: ' + name + '. Disponíveis: ' + Object.keys(HANDLERS).join(', '));
    }
    return AppLockService.withScriptLock(function() {
      var ids = readIndex();
      for (var i = 0; i < ids.length; i++) {
        var existing = readJob(ids[i]);
        if (existing && existing.name === name && existing.status === 'queued') return existing;
      }
      var job = {
        id: IdService.create('job'),
        name: name,
        status: 'queued',
        requested_by: String(requestedBy || 'sistema'),
        created_at: DateService.nowIso()
      };
      writeJob(job);
      ids.unshift(job.id);
      ids.slice(MAX_JOBS).forEach(function(old) { props().deleteProperty(JOB_PREFIX + old); });
      writeIndex(ids.slice(0, MAX_JOBS));
      return job;
    });
  }

  function status(id) {
    var job = readJob(id);
    if (!job) {
      var error = new Error('Tarefa não encontrada: ' + id);
      error.code = 'NOT_FOUND';
      throw error;
    }
    return job;
  }

  /** Últimas tarefas, da mais nova para a mais antiga. */
  function list(limit) {
    return readIndex().slice(0, limit || 20).map(readJob).filter(Boolean);
  }

  /** Marca como falha as tarefas 'running' esquecidas por uma execução que morreu. */
  function releaseStuck(nowMs) {
    readIndex().forEach(function(id) {
      var job = readJob(id);
      if (job && job.status === 'running' && nowMs - new Date(job.started_at).getTime() > STUCK_AFTER_MS) {
        job.status = 'failed';
        job.error = 'Interrompida (tempo esgotado)';
        job.finished_at = DateService.nowIso();
        writeJob(job);
      }
    });
  }

  /** Pega a tarefa 'queued' mais antiga e a marca como 'running' (sob lock, para dois gatilhos não pegarem a mesma). */
  function claimNext() {
    return AppLockService.withScriptLock(function() {
      var ids = readIndex();
      for (var i = ids.length - 1; i >= 0; i--) {
        var job = readJob(ids[i]);
        if (job && job.status === 'queued') {
          job.status = 'running';
          job.started_at = DateService.nowIso();
          writeJob(job);
          return job;
        }
      }
      return null;
    });
  }

  function execute(job) {
    try {
      job.result = HANDLERS[job.name]();
      job.status = 'done';
    } catch (error) {
      LoggingService.error(error, { job: job.id, name: job.name });
      job.status = 'failed';
      job.error = String(error && error.message || error).slice(0, 300);
    }
    job.finished_at = DateService.nowIso();
    writeJob(job);
    return job;
  }

  /** Executa as tarefas pendentes até acabar a fila ou o tempo (MAX_RUNTIME_MS). */
  function runPending(clock) {
    var now = clock || function() { return Date.now(); };
    var started = now();
    releaseStuck(started);
    var ran = [];
    var job;
    while (now() - started < MAX_RUNTIME_MS && (job = claimNext())) {
      ran.push(execute(job));
    }
    return { ran: ran.length, done: ran.filter(function(j) { return j.status === 'done'; }).length, failed: ran.filter(function(j) { return j.status === 'failed'; }).length };
  }

  /** Cria o gatilho de tempo (idempotente). Rodar uma vez pelo editor do Apps Script. */
  function installTrigger() {
    var existing = ScriptApp.getProjectTriggers().filter(function(t) { return t.getHandlerFunction() === TICK_FUNCTION; });
    if (existing.length) return { installed: false, reason: 'ALREADY_INSTALLED', everyMinutes: TICK_MINUTES };
    ScriptApp.newTrigger(TICK_FUNCTION).timeBased().everyMinutes(TICK_MINUTES).create();
    return { installed: true, everyMinutes: TICK_MINUTES };
  }

  function removeTriggers() {
    var removed = 0;
    ScriptApp.getProjectTriggers().forEach(function(t) {
      if (t.getHandlerFunction() === TICK_FUNCTION) { ScriptApp.deleteTrigger(t); removed++; }
    });
    return { removed: removed };
  }

  return {
    HANDLER_NAMES: Object.keys(HANDLERS),
    enqueue: enqueue,
    status: status,
    list: list,
    runPending: runPending,
    installTrigger: installTrigger,
    removeTriggers: removeTriggers,
    TICK_MINUTES: TICK_MINUTES
  };
})();

/**
 * Alvo do gatilho de tempo. Só age quando chamada pelo gatilho (traz triggerUid): funções públicas do Apps Script
 * também podem ser chamadas pela página, e a fila não deve ser disparada por qualquer visitante.
 */
function processJobsTick(event) {
  if (!event || !event.triggerUid) return { ignored: true };
  JobService.enqueue('dashboard.refresh', 'sistema');
  return JobService.runPending();
}

/** Rodar uma vez pelo editor do Apps Script para instalar o gatilho (idempotente, não expõe nada). */
function installJobTriggers() {
  return JobService.installTrigger();
}

function componentContract_JobService() {
  return {
    file: 'JobService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'ScriptProperties (fila curta) + gatilho de tempo'
  };
}
