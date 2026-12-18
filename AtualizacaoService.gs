/**
 * @file AtualizacaoService.gs
 * @description Importa o pacote da atualização diária gerado por `python notebook.py diario` e informa, para as telas,
 *   de que dia são os dados analíticos e se estão em dia.
 * @responsibilities importarPacote(), getStatus(). Valida o envelope e a proveniência de TODAS as partes antes de gravar
 *   qualquer uma; depois importa cada parte pelo importador que já existe (NcaSemService, AhpFuzzyService, IqsSmafService).
 * @integrations NcaSemService, AhpFuzzyService, IqsSmafService, ProvenanceService, ImportStoreService, AuditService.
 * @data Pacote { tipo: 'atualizacao_diaria', versao: 1, referencia_data, gerado_em_utc, gerador, analises: [...] }.
 *   Guarda só o resumo da atualização (datas e estado de cada análise), nunca os dados de campo.
 * @security Exige sessão e a mesma permissão dos demais importadores. Sem proveniência válida nada é gravado (D-17).
 *   Dado sintético segue marcado como demonstração (D-18/D-19). Não há entrada externa sem sessão: o pacote chega pela tela.
 * @extension Para entrega automática (sem colar o JSON), acrescentar um endpoint com credencial própria de serviço.
 *
 * Gravação por parte: cada parte é validada antes de qualquer escrita, mas a escrita não é atômica entre partes (as
 * propriedades do script não têm transação). Se uma parte falhar ao gravar, as anteriores permanecem e o status diz qual
 * análise ficou desatualizada.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var AtualizacaoService = (function() {

  var VERSAO = 1;
  var TIPO_PACOTE = 'atualizacao_diaria';
  /** Análises que o pacote pode trazer. O notebook gera as quatro primeiras; iqs_smaf vem de outro gerador. */
  var TIPOS = ['nca', 'sem', 'fsqca', 'ahp', 'iqs_smaf'];
  var ROTULOS = { nca: 'NCA', sem: 'SEM', fsqca: 'fsQCA', ahp: 'AHP/Fuzzy', iqs_smaf: 'IQS-SMAF' };
  var ESTADOS = ['ok', 'falha', 'omitida'];
  var CACHE_KEY = 'ATUALIZACAO_CACHE';
  var DIA_ISO = /^\d{4}-\d{2}-\d{2}$/;
  /** Atraso aceito sem alerta: a rotina roda no fim do dia e o servidor conta o dia em UTC. */
  var LIMITE_EM_DIA_DIAS = 1;

  function invalido_(erros) {
    var erro = new Error('Pacote de atualização inválido: ' + [].concat(erros).join('; ') + '. Nada foi importado.');
    erro.code = 'VALIDATION';
    return erro;
  }

  function hojeIso_() {
    return DateService.nowIso().slice(0, 10);
  }

  function diaValido_(texto) {
    return DIA_ISO.test(String(texto || '')) && !isNaN(Date.parse(texto + 'T00:00:00Z')) &&
      new Date(texto + 'T00:00:00Z').toISOString().slice(0, 10) === texto;
  }

  function diasEntre_(deIso, ateIso) {
    return Math.round((Date.parse(ateIso + 'T00:00:00Z') - Date.parse(deIso + 'T00:00:00Z')) / 86400000);
  }

  function dataBr_(iso) {
    return iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4);
  }

  /** Confere o envelope. Devolve a lista de erros (vazia = válido). */
  function errosDoEnvelope_(pacote, hoje) {
    var erros = [];
    if (!pacote || typeof pacote !== 'object' || Array.isArray(pacote)) return ['o pacote precisa ser um objeto JSON'];
    if (pacote.tipo !== TIPO_PACOTE) erros.push('tipo deve ser "' + TIPO_PACOTE + '"');
    if (pacote.versao !== VERSAO) erros.push('versao ' + pacote.versao + ' não suportada (esperada ' + VERSAO + ')');
    if (!diaValido_(pacote.referencia_data)) erros.push('referencia_data deve ser uma data AAAA-MM-DD válida');
    else if (pacote.referencia_data > hoje) erros.push('referencia_data (' + pacote.referencia_data + ') está no futuro');
    if (!Array.isArray(pacote.analises) || !pacote.analises.length) {
      erros.push('analises deve ser uma lista com pelo menos uma análise');
      return erros;
    }
    if (pacote.analises.length > TIPOS.length) erros.push('analises tem mais itens que os tipos conhecidos');
    var vistos = {};
    pacote.analises.forEach(function(parte, i) {
      var p = 'analises[' + i + ']';
      if (!parte || typeof parte !== 'object') { erros.push(p + ' não é um objeto'); return; }
      if (TIPOS.indexOf(parte.tipo) === -1) { erros.push(p + ' com tipo desconhecido: ' + parte.tipo); return; }
      if (vistos[parte.tipo]) erros.push(p + ' repete o tipo ' + parte.tipo);
      vistos[parte.tipo] = true;
      if (ESTADOS.indexOf(parte.status) === -1) erros.push(p + ' com status inválido: ' + parte.status);
      if (parte.status === 'ok' && (!parte.resultado || typeof parte.resultado !== 'object' || Array.isArray(parte.resultado))) {
        erros.push(p + ' (' + parte.tipo + ') está ok mas sem resultado');
      }
    });
    return erros;
  }

  /** Tipo que o conteúdo de uma parte realmente é, conforme o importador que vai recebê-la. */
  function tipoDoConteudo_(parte) {
    var r = parte.resultado;
    if (parte.tipo === 'iqs_smaf') return IqsSmafService.isPayload(r) ? 'iqs_smaf' : null;
    if (parte.tipo === 'ahp') return (Array.isArray(r.resultados) || r.ranking || r.recommendation || r.recomendacao) ? 'ahp' : null;
    return NcaSemService.tipoDoPayload(r);
  }

  /** Proveniência e tipo de cada parte ok, conferidos antes de qualquer gravação. Devolve { erros, sinteticos }. */
  function validaPartes_(partes) {
    var erros = [];
    var sinteticos = {};
    partes.forEach(function(parte) {
      if (parte.status !== 'ok') return;
      var real = tipoDoConteudo_(parte);
      if (real !== parte.tipo) {
        erros.push(parte.tipo + ': o conteúdo não é do tipo declarado (reconhecido como ' + (real || 'desconhecido') + ')');
        return;
      }
      try {
        var prov = ProvenanceService.validate(parte.resultado.proveniencia, parte.tipo);
        sinteticos[parte.tipo] = prov.sintetico === true;
      } catch (e) {
        erros.push(parte.tipo + ': ' + e.message.replace(/ Nada foi importado\.$/, ''));
      }
    });
    return { erros: erros, sinteticos: sinteticos };
  }

  function importaParte_(parte) {
    if (parte.tipo === 'ahp') return AhpFuzzyService.importResults(parte.resultado);
    if (parte.tipo === 'iqs_smaf') return IqsSmafService.importResults(parte.resultado);
    return NcaSemService.importResults(parte.resultado);
  }

  function lerResumo_() {
    return ImportStoreService.get(CACHE_KEY, APP_CONFIG.PROPERTY_KEYS.ATUALIZACAO_STATUS) || null;
  }

  /**
   * Importa o pacote. Devolve { status: 'sucesso'|'parcial', mensagem, partes: [{tipo, status, mensagem}] }.
   * @param {Object} pacote
   * @param {{hoje?: string}} [opcoes] data de hoje (AAAA-MM-DD), para testes
   */
  function importarPacote(pacote, opcoes) {
    var hoje = (opcoes && opcoes.hoje) || hojeIso_();
    var erros = errosDoEnvelope_(pacote, hoje);
    if (erros.length) throw invalido_(erros);
    var conferencia = validaPartes_(pacote.analises);
    if (conferencia.erros.length) throw invalido_(conferencia.erros);
    if (!pacote.analises.some(function(p) { return p.status === 'ok'; })) {
      throw invalido_('nenhuma análise com status ok para importar');
    }

    var resumoAnterior = lerResumo_() || {};
    var porTipo = Object.assign({}, resumoAnterior.por_tipo || {});
    var recebidoEm = DateService.nowIso();
    var partes = [];
    pacote.analises.forEach(function(parte) {
      if (parte.status !== 'ok') {
        partes.push({ tipo: parte.tipo, status: parte.status, mensagem: String(parte.erro || parte.motivo || (parte.status === 'omitida' ? 'omitida pelo gerador' : 'falhou no gerador')).slice(0, 300) });
        return;
      }
      try {
        var r = importaParte_(parte);
        porTipo[parte.tipo] = { referencia_data: pacote.referencia_data, importado_em: recebidoEm, sintetico: conferencia.sinteticos[parte.tipo] === true };
        partes.push({ tipo: parte.tipo, status: 'importada', mensagem: String(r.mensagem || 'importada').slice(0, 300), sintetico: conferencia.sinteticos[parte.tipo] === true });
      } catch (e) {
        partes.push({ tipo: parte.tipo, status: 'falha_na_gravacao', mensagem: String(e.message || e).slice(0, 300) });
      }
    });

    var importadas = partes.filter(function(p) { return p.status === 'importada'; });
    if (!importadas.length) throw invalido_(['nenhuma parte pôde ser gravada: ' + partes.map(function(p) { return p.tipo + ' (' + p.mensagem + ')'; }).join('; ')]);
    var completo = partes.every(function(p) { return p.status === 'importada'; });

    ImportStoreService.put(CACHE_KEY, APP_CONFIG.PROPERTY_KEYS.ATUALIZACAO_STATUS, {
      referencia_data: pacote.referencia_data,
      gerado_em_utc: String(pacote.gerado_em_utc || ''),
      gerador: String(pacote.gerador || '').slice(0, 80),
      recebido_em: recebidoEm,
      partes: partes,
      por_tipo: porTipo
    });
    try {
      AuditService.record('IMPORT_ATUALIZACAO_DIARIA', 'ImportStore', pacote.referencia_data,
        { partes: partes.map(function(p) { return p.tipo + ':' + p.status; }) }, '');
    } catch (e) { /* a auditoria não impede a atualização já gravada */ }

    return {
      status: completo ? 'sucesso' : 'parcial',
      mensagem: 'Atualização de ' + dataBr_(pacote.referencia_data) + ': ' + importadas.length + ' de ' + partes.length +
        ' análise(s) importada(s)' + (completo ? '.' : '. Veja quais ficaram de fora e rode a atualização de novo.'),
      referencia_data: pacote.referencia_data,
      partes: partes,
      timestamp: recebidoEm
    };
  }

  function situacaoDe_(defasagem) {
    return defasagem > LIMITE_EM_DIA_DIAS ? 'desatualizado' : 'em_dia';
  }

  /**
   * Estado dos dados analíticos para as telas: de que dia são e se estão em dia, no geral e por análise.
   * Sem nenhuma atualização importada, as telas mostram demonstração ou o que foi colado à mão.
   * @param {string} [hoje] AAAA-MM-DD, para testes
   */
  function getStatus(hoje) {
    var agora = hoje || hojeIso_();
    var resumo = lerResumo_();
    if (!resumo || !diaValido_(resumo.referencia_data)) {
      return {
        situacao: 'sem_atualizacao',
        mensagem: 'Nenhuma atualização diária importada: as telas analíticas mostram dados de demonstração ou importados à mão. ' +
          'Rode "python notebook.py diario" e importe o pacote gerado.',
        por_tipo: {}
      };
    }
    var porTipo = {};
    var pior = 0;
    var sintetico = false;
    Object.keys(resumo.por_tipo || {}).forEach(function(tipo) {
      var info = resumo.por_tipo[tipo];
      if (!info || !diaValido_(info.referencia_data)) return;
      var dias = Math.max(0, diasEntre_(info.referencia_data, agora));
      porTipo[tipo] = { rotulo: ROTULOS[tipo] || tipo, referencia_data: info.referencia_data, defasagem_dias: dias, situacao: situacaoDe_(dias), sintetico: info.sintetico === true };
      pior = Math.max(pior, dias);
      if (info.sintetico === true) sintetico = true;
    });
    var defasagem = Math.max(0, diasEntre_(resumo.referencia_data, agora));
    var situacao = situacaoDe_(Math.max(defasagem, pior));
    var atrasadas = Object.keys(porTipo).filter(function(t) { return porTipo[t].situacao === 'desatualizado'; }).map(function(t) { return porTipo[t].rotulo; });
    var mensagem = 'Dados analíticos de ' + dataBr_(resumo.referencia_data) + (situacao === 'em_dia' ? ' (em dia).' : ': desatualizados há ' + Math.max(defasagem, pior) + ' dia(s).');
    if (atrasadas.length && situacao !== 'em_dia') mensagem += ' Atrasadas: ' + atrasadas.join(', ') + '.';
    if (situacao !== 'em_dia') mensagem += ' Rode "python notebook.py diario" e importe a atualização.';
    if (sintetico) mensagem += ' Inclui dado sintético de demonstração: não usar para decisão real.';
    return {
      situacao: situacao,
      referencia_data: resumo.referencia_data,
      defasagem_dias: defasagem,
      recebido_em: resumo.recebido_em,
      gerador: resumo.gerador || '',
      sintetico: sintetico,
      partes: resumo.partes || [],
      por_tipo: porTipo,
      mensagem: mensagem
    };
  }

  return { importarPacote: importarPacote, getStatus: getStatus, TIPOS: TIPOS, VERSAO: VERSAO, LIMITE_EM_DIA_DIAS: LIMITE_EM_DIA_DIAS };
})();

function componentContract_AtualizacaoService() {
  return {
    file: 'AtualizacaoService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'ScriptProperties/CacheService via ImportStoreService (só o resumo da atualização)'
  };
}
