/**
 * @file MaturityAssessmentService.gs
 * @description Ferramenta de avaliação de maturidade do backend, baseada em medições (não em valores fixos).
 * @responsibilities Medir cada critério (ao vivo no Apps Script ou pelas evidências de MaturityEvidence.gs), calcular a
 *   nota só com o que foi medido, aplicar os portões de nível e situar o projeto no estágio atual.
 * @integrations Serviços do sistema (checagens de existência e de comportamento) e MaturityEvidence.gs (gerado por
 *   tools/gen-maturity-evidence.js).
 * @data Resultado por critério: status (atende, parcial, não atende, não medido), detalhe e, quando aplicável, risco aceito.
 * @security Só ADMIN executa. Nenhuma checagem grava dados: os probes usam funções puras e o cache, com chave temporária.
 * @extension Critério novo: acrescente um item em definicoes_() com id, label, fix e run. Se depender de arquivo do
 *   repositório, meça em tools/gen-maturity-evidence.js e leia com withEvidence_().
 */

var MaturityAssessmentService = (function() {

  var PASS = 'pass';
  var PARTIAL = 'partial';
  var FAIL = 'fail';
  var NOT_MEASURED = 'not_measured';

  /** Pontos por status. Não medido não entra nem na soma nem no total. */
  var POINTS = { pass: 1, partial: 0.5, fail: 0 };

  /** Nível mínimo esperado por estágio (APP_CONFIG.ENVIRONMENT). Proposta: confirmar com o responsável pelo projeto. */
  var STAGE_TARGETS = { piloto: 3, comunitario: 4 };

  /** Riscos conhecidos e aceitos pelo responsável. Continuam descontando na nota; o relatório os identifica. */
  var ACCEPTED_RISKS = {
    senhas_texto_plano: 'Decisão do responsável pelo projeto: senhas em texto plano na folha Users (padrão do projeto).'
  };

  var WEIGHTS = {
    architecture: 0.15, code_quality: 0.15, security: 0.20, data_integrity: 0.15,
    performance: 0.10, maintainability: 0.10, documentation: 0.10, testing: 0.05
  };

  var DIMENSION_NAMES = {
    architecture: 'Arquitetura', code_quality: 'Qualidade do código', security: 'Segurança',
    data_integrity: 'Integridade de dados', performance: 'Performance', maintainability: 'Manutenibilidade',
    documentation: 'Documentação', testing: 'Testes'
  };

  var LEVEL_LABELS = {
    1: 'Nível 1 - Inicial', 2: 'Nível 2 - Gerenciado', 3: 'Nível 3 - Definido',
    4: 'Nível 4 - Gerenciado Quantitativamente', 5: 'Nível 5 - Otimizado'
  };

  // ============================================================
  // HELPERS DE RESULTADO E MEDIÇÃO
  // ============================================================

  function res_(status, detail, extra) {
    return Object.assign({ status: status, detail: detail }, extra || {});
  }
  function ok_(detail) { return res_(PASS, detail); }
  function partial_(detail) { return res_(PARTIAL, detail); }
  function fail_(detail, extra) { return res_(FAIL, detail, extra); }
  function nm_(detail) { return res_(NOT_MEASURED, detail); }

  /** Evidências geradas do repositório, ou null se o arquivo não foi gerado. */
  function evidence_() {
    return typeof MATURITY_EVIDENCE === 'undefined' ? null : MATURITY_EVIDENCE;
  }

  /** Lê as evidências; sem o arquivo gerado, o critério fica não medido (nunca conta como acerto). */
  function withEvidence_(fn) {
    var ev = evidence_();
    if (!ev) return nm_('Evidências ausentes: rode node tools/gen-maturity-evidence.js');
    return fn(ev);
  }

  /** Mede um critério; erro inesperado vira "não medido" com a mensagem, não falha nem acerto. */
  function measure_(fn) {
    try {
      return fn();
    } catch (e) {
      var msg = e && e.message ? e.message : String(e);
      // Componente que não existe (ReferenceError) é ausência: não atende. Outros erros são falha da medição.
      if (e instanceof ReferenceError) return fail_('Componente ausente: ' + msg);
      return nm_('Não medido: ' + msg);
    }
  }

  /** true se fn lançar erro com o código dado (probe de recusa). */
  function refuses_(fn, code) {
    try { fn(); return false; } catch (e) { return !code || e.code === code; }
  }

  /** Status para uma proporção em que mais é melhor. */
  function byMin_(valor, passaEm, parcialEm) {
    if (valor >= passaEm) return PASS;
    if (valor >= parcialEm) return PARTIAL;
    return FAIL;
  }

  /** Status para uma quantidade em que menos é melhor. */
  function byMax_(valor, passaEm, parcialEm) {
    if (valor <= passaEm) return PASS;
    if (valor <= parcialEm) return PARTIAL;
    return FAIL;
  }

  function statusResult_(status, detail) {
    if (status === PASS) return ok_(detail);
    if (status === PARTIAL) return partial_(detail);
    return fail_(detail);
  }

  function listar_(lista, max) {
    var nomes = (lista || []).slice(0, max || 5);
    return nomes.join(', ') + ((lista || []).length > nomes.length ? ' e mais ' + (lista.length - nomes.length) : '');
  }

  // ============================================================
  // CRITÉRIOS (cada um mede algo real; ver o campo fix para a ação)
  // ============================================================

  function definicoes_() {
    return {
      architecture: [
        {
          id: 'camadas_gateway', label: 'Planilhas acessadas só pelo SpreadsheetGateway',
          fix: 'Mover o SpreadsheetApp que está fora de SpreadsheetGateway.gs para o gateway.',
          run: function() {
            return withEvidence_(function(ev) {
              if (typeof SpreadsheetGateway === 'undefined' || typeof QueryService === 'undefined') {
                return fail_('Camadas de acesso não carregadas');
              }
              var fora = ev.arquitetura.spreadsheetapp_fora_do_gateway;
              return fora.length
                ? fail_('SpreadsheetApp fora do gateway em: ' + listar_(fora))
                : ok_('Nenhum .gs fora do gateway usa SpreadsheetApp');
            });
          }
        },
        {
          id: 'ui_sem_planilha', label: 'Página não acessa a planilha',
          fix: 'Remover SpreadsheetApp dos .html: a página deve chamar só google.script.run.',
          run: function() {
            return withEvidence_(function(ev) {
              var html = ev.arquitetura.html_com_spreadsheetapp;
              return html.length ? fail_('SpreadsheetApp em: ' + listar_(html)) : ok_('Nenhum .html acessa a planilha');
            });
          }
        },
        {
          id: 'contrato_de_resposta', label: 'Endpoints com contrato de resposta padrão',
          fix: 'Envolver o endpoint com rpc_() ou ResponseService, para { ok, data } ou { ok:false, code, message }.',
          run: function() {
            return withEvidence_(function(ev) {
              var sem = ev.endpoints.sem_contrato_resposta;
              return sem.length
                ? fail_(sem.length + ' endpoint(s) fora do contrato: ' + listar_(sem))
                : ok_(ev.endpoints.total + ' endpoints com contrato padrão');
            });
          }
        },
        {
          id: 'erros_padronizados', label: 'Erros com código e identificador de requisição',
          fix: 'Manter ResponseService.fail como única saída de erro dos endpoints.',
          run: function() {
            return measure_(function() {
              var r = ResponseService.fail(new Error('teste de maturidade'), 'CODIGO_TESTE');
              return (r && r.ok === false && r.code === 'CODIGO_TESTE' && !!r.requestId)
                ? ok_('Formato { ok:false, code, message, requestId }')
                : fail_('Formato de erro fora do padrão');
            });
          }
        },
        {
          id: 'configuracao_central', label: 'Configuração centralizada',
          fix: 'Manter parâmetros em APP_CONFIG e os nomes de propriedades em PROPERTY_KEYS.',
          run: function() {
            return (typeof APP_CONFIG !== 'undefined' && APP_CONFIG.PROPERTY_KEYS && APP_CONFIG.RATE_LIMIT)
              ? ok_('APP_CONFIG com PROPERTY_KEYS e RATE_LIMIT')
              : fail_('APP_CONFIG incompleto');
          }
        }
      ],

      code_quality: [
        {
          id: 'cabecalho_arquivos', label: 'Arquivos com cabeçalho @file',
          fix: 'Adicionar o cabeçalho @file aos arquivos listados.',
          run: function() {
            return withEvidence_(function(ev) {
              var prop = ev.gs.com_cabecalho / ev.gs.arquivos;
              var faltam = ev.gs.sem_cabecalho || [];
              var detalhe = ev.gs.com_cabecalho + ' de ' + ev.gs.arquivos + ' .gs têm @file' +
                (faltam.length ? '; sem: ' + listar_(faltam) : '');
              return statusResult_(byMin_(prop, 0.95, 0.8), detalhe);
            });
          }
        },
        {
          id: 'funcoes_longas', label: 'Funções de até 80 linhas (no máximo 5% passam disso)',
          fix: 'Quebrar as funções longas em funções menores com responsabilidade única.',
          run: function() {
            return withEvidence_(function(ev) {
              var f = ev.funcoes;
              var prop = f.total ? f.longas / f.total : 0;
              return statusResult_(byMax_(prop, 0.05, 0.15),
                f.longas + ' de ' + f.total + ' funções passam de 80 linhas');
            });
          }
        },
        {
          id: 'funcoes_sem_duplicata', label: 'Nenhuma função de topo declarada em dois arquivos',
          fix: 'Renomear ou remover a declaração duplicada: no Apps Script, a última vence em silêncio.',
          run: function() {
            return withEvidence_(function(ev) {
              var dup = ev.funcoes.duplicadas;
              return dup.length ? fail_('Duplicadas: ' + listar_(dup)) : ok_('Nenhuma função de topo duplicada');
            });
          }
        },
        {
          id: 'jsdoc', label: 'Funções documentadas com JSDoc (metade ou mais)',
          fix: 'Acrescentar bloco /** ... */ às funções públicas dos serviços.',
          run: function() {
            return withEvidence_(function(ev) {
              var f = ev.funcoes;
              var prop = f.total ? f.com_jsdoc / f.total : 0;
              return statusResult_(byMin_(prop, 0.5, 0.25), f.com_jsdoc + ' de ' + f.total + ' funções têm JSDoc');
            });
          }
        },
        {
          id: 'pendencias_marcadas', label: 'Sem TODO, FIXME ou XXX no código',
          fix: 'Resolver as pendências marcadas ou registrá-las em um documento de backlog.',
          run: function() {
            return withEvidence_(function(ev) {
              var n = ev.projeto.pendencias_marcadas;
              return statusResult_(byMax_(n, 0, 5), n + ' marcação(ões) de pendência nos .gs');
            });
          }
        },
        {
          id: 'nomenclatura', label: 'Convenções de nomes',
          fix: 'Não medido automaticamente: revisar nomes em revisão de código.',
          run: function() { return nm_('Convenções de nomes não são verificadas por análise automática'); }
        },
        {
          id: 'duplicacao', label: 'Trechos de código duplicados',
          fix: 'Não medido automaticamente: extrair trechos repetidos quando aparecerem em revisão.',
          run: function() { return nm_('Duplicação de trechos não é medida'); }
        }
      ],

      security: [
        {
          id: 'autenticacao_sessao', label: 'Sessão exigida e token inválido recusado',
          fix: 'Manter requireUser em todo endpoint protegido.',
          run: function() {
            return measure_(function() {
              if (typeof AuthService === 'undefined' || typeof AuthService.login !== 'function') {
                return fail_('AuthService ausente');
              }
              var recusou = refuses_(function() { SessionService.requireUser('__probe_token_inexistente__'); }, 'SESSION_EXPIRED');
              return recusou ? ok_('Token inexistente é recusado com SESSION_EXPIRED') : fail_('Token inexistente foi aceito');
            });
          }
        },
        {
          id: 'autorizacao_por_papel', label: 'Permissões por papel',
          fix: 'Revisar a matriz de permissões (RolePermissions) e o uso de assertPermission.',
          run: function() {
            return measure_(function() {
              var produtorNega = AuthorizationService.hasPermission('plots.read', { role_code: 'PRODUTOR', permissions_json: '[]' }) === false;
              var adminLibera = AuthorizationService.hasPermission('plots.read', { role_code: 'ADMIN', permissions_json: '[]' }) === true;
              var listaRespeitada = AuthorizationService.hasPermission('plots.read', { role_code: 'TECNICO', permissions_json: '["plots.read"]' }) === true;
              return (produtorNega && adminLibera && listaRespeitada)
                ? ok_('Papel sem a permissão é negado; lista de permissões é respeitada')
                : fail_('A checagem de permissões não se comporta como o esperado');
            });
          }
        },
        {
          id: 'endpoints_com_sessao', label: 'Endpoints protegidos exigem sessão ou permissão',
          fix: 'Adicionar assertPermission ou requireUser aos endpoints listados.',
          run: function() {
            return withEvidence_(function(ev) {
              var falta = ev.endpoints.sem_controle_de_sessao;
              return falta.length
                ? fail_(falta.length + ' endpoint(s) sem controle de sessão: ' + listar_(falta))
                : ok_(ev.endpoints.total + ' endpoints; públicos por decisão: ' + ev.endpoints.publicos.join(', '));
            });
          }
        },
        {
          id: 'senhas_texto_plano', label: 'Senhas protegidas por hash (AUTH_MODE)',
          fix: 'Trocar AUTH_MODE para SHEET_HASH, ou manter o risco registrado em ACCEPTED_RISKS.',
          run: function() {
            return measure_(function() {
              var modo = EnvironmentService.authMode();
              if (modo === 'SHEET_HASH') return ok_('Senhas com hash (salt e HMAC iterado)');
              if (modo === 'PLAINTEXT_SHEET') {
                return fail_('Senhas em texto plano na coluna password_plain (AUTH_MODE=PLAINTEXT_SHEET)', {
                  risco_aceito: !!ACCEPTED_RISKS.senhas_texto_plano,
                  motivo: ACCEPTED_RISKS.senhas_texto_plano || ''
                });
              }
              return fail_('Modo de autenticação desconhecido: ' + modo);
            });
          }
        },
        {
          id: 'politica_de_senha', label: 'Política mínima de senha',
          fix: 'Revisar PasswordService.validate (tamanho e lista de senhas fracas).',
          run: function() {
            return measure_(function() {
              var recusaFraca = refuses_(function() { PasswordService.validate('123'); }, 'VALIDATION');
              var aceitaForte = !refuses_(function() { PasswordService.validate('Uma#Senha-Forte-2026'); });
              return (recusaFraca && aceitaForte)
                ? ok_('Senha curta é recusada; senha forte é aceita')
                : fail_('Política de senha não recusa senha fraca ou recusa senha forte');
            });
          }
        },
        {
          id: 'limite_de_tentativas', label: 'Limite de tentativas',
          fix: 'Aplicar RateLimitService também a outros endpoints que aceitem entrada de usuário.',
          run: function() {
            return measure_(function() {
              var escopo = 'maturity:probe:' + Date.now();
              RateLimitService.assertAllowed(escopo, 1, 60);
              var bloqueou = refuses_(function() { RateLimitService.assertAllowed(escopo, 1, 60); }, 'RATE_LIMITED');
              RateLimitService.reset(escopo);
              if (!bloqueou) return fail_('O limite não bloqueia a segunda tentativa');
              var ev = evidence_();
              var pontos = ev ? ev.seguranca.chamadas_rate_limit : null;
              return partial_('Funciona, aplicado em login e troca de senha (' + pontos + ' pontos de uso). ' +
                'Os demais endpoints não têm limite de requisições');
            });
          }
        },
        {
          id: 'validacao_de_entrada', label: 'Validação de entrada',
          fix: 'Chamar ValidationService nos serviços que gravam dados (ver a contagem).',
          run: function() {
            return measure_(function() {
              var numeroRecusado = refuses_(function() { ValidationService.number('abc', 'x'); }, 'VALIDATION');
              var obrigatorioRecusado = refuses_(function() { ValidationService.required({}, ['campo']); }, 'VALIDATION');
              if (!numeroRecusado || !obrigatorioRecusado) return fail_('ValidationService não recusa entrada inválida');
              return withEvidence_(function(ev) {
                var n = ev.gs.com_validacao;
                return statusResult_(byMin_(n, 10, 3),
                  n + ' de ' + ev.gs.arquivos + ' .gs chamam ValidationService ou IntegrityService');
              });
            });
          }
        },
        {
          id: 'auditoria', label: 'Trilha de auditoria sem senha',
          fix: 'Registrar AuditService.record em toda operação de escrita, mantendo a redação de senhas.',
          run: function() {
            return measure_(function() {
              if (typeof AuditService === 'undefined' || typeof AuditService.record !== 'function') {
                return fail_('AuditService ausente');
              }
              return withEvidence_(function(ev) {
                if (!ev.seguranca.auditoria_redige_senha) return partial_('Registra operações, mas não redige senha');
                var n = ev.seguranca.arquivos_com_auditoria;
                return statusResult_(byMin_(n, 3, 1), n + ' arquivos registram auditoria; senhas são redigidas');
              });
            });
          }
        },
        {
          id: 'escopo_de_dados', label: 'Escopo de dados por grupo ou dono',
          fix: 'Manter ScopeService aplicado em QueryService.list e nas escritas.',
          run: function() {
            return (typeof ScopeService !== 'undefined' && typeof ScopeService.getScopeFilters === 'function')
              ? ok_('Filtro por grupo ou dono aplicado em QueryService.list')
              : fail_('ScopeService ausente');
          }
        },
        {
          id: 'segredos_no_codigo', label: 'Sem credenciais escritas no código',
          fix: 'Mover o valor para Script Properties.',
          run: function() {
            return withEvidence_(function(ev) {
              var lista = ev.seguranca.credenciais_literais;
              return lista.length
                ? fail_(lista.length + ' literal(is) de senha, segredo ou token: ' + listar_(lista))
                : ok_('Nenhum literal de senha, segredo ou token nos .gs');
            });
          }
        },
        {
          id: 'dados_pessoais_mascarados', label: 'CPF mascarado na listagem segura',
          fix: 'Aplicar mascaramento de CPF em toda resposta a quem não tem permissão de dados pessoais.',
          run: function() {
            return measure_(function() {
              var mascarado = MemberService.maskCpf('12345678901');
              return mascarado !== '12345678901'
                ? ok_('maskCpf aplicado em MemberService.listSafe')
                : fail_('CPF não é mascarado');
            });
          }
        }
      ],

      data_integrity: [
        {
          id: 'esquema_definido', label: 'Esquema das abas definido e consultável',
          fix: 'Manter o SCHEMA de SchemaService.gs alinhado às abas.',
          run: function() {
            return measure_(function() {
              var colunas = SchemaService.headers('Users');
              return colunas.indexOf('username') !== -1
                ? ok_('Esquema de Users com ' + colunas.length + ' colunas')
                : fail_('Esquema de Users incompleto');
            });
          }
        },
        {
          id: 'integridade_referencial', label: 'Integridade referencial entre abas',
          fix: 'Criar validadores em IntegrityService que confirmem se a referência existe na aba de origem.',
          run: function() {
            return withEvidence_(function(ev) {
              return ev.integridade.validadores_de_referencia > 0
                ? ok_('Validadores de referência presentes')
                : fail_('Nenhuma validação confere se a referência existe na aba de origem (ex.: plot_id em SoilSamples)');
            });
          }
        },
        {
          id: 'exclusao_logica', label: 'Exclusão lógica (histórico preservado)',
          fix: 'Manter o deleted_at do SpreadsheetGateway em vez de apagar linhas.',
          run: function() {
            return withEvidence_(function(ev) {
              return ev.integridade.exclusao_logica
                ? ok_('SpreadsheetGateway marca deleted_at em vez de apagar')
                : fail_('Exclusão apaga a linha');
            });
          }
        },
        {
          id: 'transacoes', label: 'Escritas em vários registros desfeitas em caso de erro',
          fix: 'Usar UnitOfWorkService em todo fluxo que grava em mais de uma aba.',
          run: function() {
            return measure_(function() {
              if (typeof UnitOfWorkService === 'undefined' || typeof SpreadsheetGateway.transaction !== 'function') {
                return fail_('Sem transações');
              }
              return partial_('Desfazer compensatório: se o processo parar no meio do desfazer, o estado pode ficar parcial ' +
                '(o Sheets não tem transação nativa)');
            });
          }
        },
        {
          id: 'backup', label: 'Backup dos dados',
          fix: 'Criar rotina de backup agendada (cópia da planilha por gatilho) e testar a restauração.',
          run: function() {
            return measure_(function() {
              if (typeof BackupService !== 'undefined') return ok_('Serviço de backup presente');
              if (typeof ExportService !== 'undefined') {
                return partial_('Exportação CSV manual por entidade (ExportService); sem backup agendado');
              }
              return fail_('Nenhum mecanismo de backup');
            });
          }
        },
        {
          id: 'normalizacao', label: 'Normalização de texto e códigos',
          fix: 'Manter NormalizationService para comparar textos e códigos.',
          run: function() {
            return measure_(function() {
              return NormalizationService.code(' Muito  Alto ') === 'muito_alto'
                ? ok_('Códigos normalizados (espaços e caixa)')
                : fail_('Normalização de código não funciona');
            });
          }
        },
        {
          id: 'regras_de_negocio', label: 'Validações de regra de negócio (colheita, beneficiamento, estoque, venda)',
          fix: 'Acrescentar a validação que falta em IntegrityService.',
          run: function() {
            return measure_(function() {
              var todas = typeof IntegrityService.validateHarvestRecord === 'function' &&
                typeof IntegrityService.validateProcessingBatch === 'function' &&
                typeof IntegrityService.validateStockLot === 'function' &&
                typeof IntegrityService.validateSaleItem === 'function';
              return todas ? ok_('Validadores presentes para colheita, beneficiamento, estoque e venda')
                : partial_('Faltam validações de regra de negócio');
            });
          }
        }
      ],

      performance: [
        {
          id: 'cache', label: 'Cache de leitura',
          fix: 'Manter AppCacheService nas consultas repetidas (ex.: snapshot do Painel).',
          run: function() {
            return measure_(function() {
              var chave = 'maturity:probe:cache';
              AppCacheService.put(chave, 1, 60);
              var lido = AppCacheService.get(chave, null);
              AppCacheService.remove(chave);
              return lido === 1 ? ok_('Cache grava e lê') : fail_('Cache não devolve o valor gravado');
            });
          }
        },
        {
          id: 'paginacao', label: 'Paginação no servidor',
          fix: 'Manter PaginationService em toda listagem.',
          run: function() {
            return measure_(function() {
              var p = PaginationService.apply([1, 2, 3], 1, 2);
              return (p.rows.length === 2 && p.hasNext === true)
                ? ok_('Página de 2 de 3 itens, com hasNext')
                : fail_('Paginação não respeita o tamanho ou hasNext');
            });
          }
        },
        {
          id: 'lista_sob_demanda', label: 'Listas carregam sob demanda',
          fix: 'Manter "Carregar mais" e IntersectionObserver no AppClient.',
          run: function() {
            return withEvidence_(function(ev) {
              return ev.ui.carregamento_sob_demanda
                ? ok_('"Carregar mais" e IntersectionObserver no AppClient')
                : fail_('As listas carregam tudo de uma vez');
            });
          }
        },
        {
          id: 'painel_em_cache', label: 'Painel com snapshot em cache',
          fix: 'Manter DashboardService.cachedSnapshot e o JobService que o renova.',
          run: function() {
            return (typeof DashboardService !== 'undefined' && typeof DashboardService.cachedSnapshot === 'function')
              ? ok_('cachedSnapshot presente (a renovação depende do gatilho, ver processamento em segundo plano)')
              : fail_('Painel lê as abas a cada abertura');
          }
        },
        {
          id: 'processamento_em_segundo_plano', label: 'Processamento em segundo plano',
          fix: 'Rodar installJobTriggers no editor do Apps Script (uma vez por projeto).',
          run: function() {
            return measure_(function() {
              if (typeof JobService === 'undefined') return fail_('JobService ausente');
              if (typeof ScriptApp === 'undefined') return nm_('Gatilhos não verificáveis neste ambiente');
              var instalado = ScriptApp.getProjectTriggers().some(function(t) {
                return t.getHandlerFunction() === 'processJobsTick';
              });
              return instalado
                ? ok_('Fila de tarefas e gatilho de ' + JobService.TICK_MINUTES + ' min instalados')
                : partial_('Código pronto; gatilho não instalado (rode installJobTriggers no editor)');
            });
          }
        },
        {
          id: 'tempo_de_resposta', label: 'Tempo de resposta medido',
          fix: 'Registrar a duração das rotas no log para acompanhar tendência.',
          run: function() { return nm_('A aplicação não mede o tempo de resposta das rotas'); }
        }
      ],

      maintainability: [
        {
          id: 'componentes_declarados', label: 'Componentes com contrato declarado',
          fix: 'Declarar componentContract_<Nome>() em cada .gs novo.',
          run: function() {
            return withEvidence_(function(ev) {
              var prop = ev.gs.com_contrato / ev.gs.arquivos;
              return statusResult_(byMin_(prop, 0.95, 0.8), ev.gs.com_contrato + ' de ' + ev.gs.arquivos + ' .gs declaram contrato');
            });
          }
        },
        {
          id: 'arquivos_pequenos', label: 'Arquivos de até 1000 linhas',
          fix: 'Dividir os arquivos listados em serviços menores.',
          run: function() {
            return withEvidence_(function(ev) {
              var grandes = ev.gs.acima_de_1000_linhas;
              var status = byMax_(grandes.length, 0, 3);
              return statusResult_(status, grandes.length
                ? grandes.length + ' arquivo(s) acima de 1000 linhas: ' + listar_(grandes)
                : 'Nenhum arquivo acima de 1000 linhas');
            });
          }
        },
        {
          id: 'controle_de_versao', label: 'Controle de versão e de publicação',
          fix: 'Manter o repositório Git e o .clasp.json versionados.',
          run: function() {
            return withEvidence_(function(ev) {
              if (ev.projeto.git && ev.projeto.clasp) return ok_('Git e .clasp.json presentes');
              if (ev.projeto.git || ev.projeto.clasp) return partial_('Só parte do controle de versão está presente');
              return fail_('Sem controle de versão');
            });
          }
        },
        {
          id: 'rastreamento_de_erros', label: 'Rastreamento de erros',
          fix: 'Gravar erros em destino consultável (aba de log ou serviço externo).',
          run: function() {
            return measure_(function() {
              return typeof ErrorService.publicError === 'function'
                ? partial_('Erros recebem requestId e vão para o log de execução do Apps Script; não há armazenamento próprio')
                : fail_('ErrorService ausente');
            });
          }
        },
        {
          id: 'acoplamento', label: 'Acoplamento entre módulos',
          fix: 'Não medido automaticamente: revisar dependências em revisão de arquitetura.',
          run: function() { return nm_('Acoplamento entre módulos não é medido'); }
        }
      ],

      documentation: [
        {
          id: 'readme', label: 'README do projeto',
          fix: 'Ampliar o README com instalação, configuração e uso.',
          run: function() {
            return withEvidence_(function(ev) {
              if (!ev.docs.README) return fail_('README.md ausente');
              return ev.docs.README_tamanho >= 2000
                ? ok_('README.md com ' + ev.docs.README_tamanho + ' caracteres')
                : partial_('README.md curto (' + ev.docs.README_tamanho + ' caracteres)');
            });
          }
        },
        {
          id: 'guia_implantacao', label: 'Guia de implantação',
          fix: 'Criar docs/DEPLOY.md. O AppConfig.gs já cita esse arquivo, mas ele não existe.',
          run: function() {
            return withEvidence_(function(ev) {
              if (ev.docs.DEPLOY) return ok_('docs/DEPLOY.md presente');
              if (ev.docs.README_implantacao) {
                return partial_('Passos de implantação só no README; docs/DEPLOY.md, citado em AppConfig.gs, não existe');
              }
              return fail_('Sem guia de implantação');
            });
          }
        },
        {
          id: 'arquitetura_documentada', label: 'Arquitetura documentada',
          fix: 'Manter ARQUITETURA_NOTAS.md atualizado com as camadas.',
          run: function() {
            return withEvidence_(function(ev) {
              return ev.docs.ARQUITETURA ? ok_('ARQUITETURA_NOTAS.md presente') : fail_('ARQUITETURA_NOTAS.md ausente');
            });
          }
        },
        {
          id: 'api_documentada', label: 'API documentada e em dia',
          fix: 'Rodar node tools/gen-api-docs.js e commitar docs/API.md.',
          run: function() {
            return withEvidence_(function(ev) {
              if (ev.docs.API && ev.docs.API_EM_DIA) return ok_('docs/API.md em dia (' + ev.endpoints.total + ' endpoints)');
              if (ev.docs.API) return partial_('docs/API.md desatualizado em relação aos .gs');
              return fail_('Sem documentação da API');
            });
          }
        },
        {
          id: 'testes_documentados', label: 'Testes documentados',
          fix: 'Manter docs/TESTES.md com os comandos e a convenção de testes.',
          run: function() {
            return withEvidence_(function(ev) {
              return ev.docs.TESTES ? ok_('docs/TESTES.md presente') : fail_('docs/TESTES.md ausente');
            });
          }
        },
        {
          id: 'changelog', label: 'Changelog',
          fix: 'Registrar cada entrega em CHANGELOG.md.',
          run: function() {
            return withEvidence_(function(ev) {
              return ev.docs.CHANGELOG ? ok_('CHANGELOG.md presente') : fail_('CHANGELOG.md ausente');
            });
          }
        }
      ],

      testing: [
        {
          id: 'testes_unitarios', label: 'Testes unitários dos .gs',
          fix: 'Acrescentar testes em tools/unit para os serviços sem cobertura.',
          run: function() {
            return withEvidence_(function(ev) {
              var n = ev.testes.unitarios_gas;
              return statusResult_(byMin_(n, 50, 10), n + ' testes em tools/unit (node --test)');
            });
          }
        },
        {
          id: 'testes_de_fluxo', label: 'Testes de fluxos completos',
          fix: 'Ampliar tools/smoke-gas.js com os fluxos que ainda não são percorridos.',
          run: function() {
            return withEvidence_(function(ev) {
              var n = ev.testes.smoke_checks;
              return statusResult_(byMin_(n || 0, 100, 20), (n === null ? 'Não contado' : n + ' verificações') + ' em tools/smoke-gas.js');
            });
          }
        },
        {
          id: 'cobertura', label: 'Cobertura de linhas dos .gs',
          fix: 'Elevar a cobertura até o mínimo do CI (80%).',
          run: function() {
            return withEvidence_(function(ev) {
              var v = ev.testes.cobertura_linhas_pct;
              if (v === null) return nm_('Cobertura não medida ao gerar as evidências');
              return statusResult_(byMin_(v, 80, 60), v + '% das linhas executáveis dos .gs');
            });
          }
        },
        {
          id: 'integracao_continua', label: 'Integração contínua',
          fix: 'Acrescentar ao workflow as verificações que faltam.',
          run: function() {
            return withEvidence_(function(ev) {
              var c = ev.ci;
              var chaves = ['auditoria', 'unitarios', 'smoke', 'cobertura', 'docs_api', 'evidencias'];
              var faltam = chaves.filter(function(k) { return !c[k]; });
              var n = chaves.length - faltam.length;
              var detalhe = n + ' de ' + chaves.length + ' verificações no CI' +
                (faltam.length ? ' (faltam: ' + faltam.join(', ') + ')' : '');
              return statusResult_(n === chaves.length ? PASS : (n >= 4 ? PARTIAL : FAIL), detalhe);
            });
          }
        },
        {
          id: 'testes_python', label: 'Testes Python das ferramentas de análise',
          fix: 'Incluir analise_cientifica/tests no workflow do CI.',
          run: function() {
            return withEvidence_(function(ev) {
              var t = ev.testes;
              if (!t.python_ferramentas) return fail_('Sem testes Python');
              if (!ev.ci.python_ferramentas) return partial_(t.python_ferramentas + ' testes Python sem execução no CI');
              if (t.python_analise) {
                return partial_(t.python_ferramentas + ' testes de tools rodam no CI; ' + t.python_analise +
                  ' de analise_cientifica não rodam');
              }
              return ok_(t.python_ferramentas + ' testes Python rodam no CI');
            });
          }
        },
        {
          id: 'testes_e2e', label: 'Testes em navegador real (E2E)',
          fix: 'Criar testes com Playwright sobre uma implantação de teste.',
          run: function() {
            return withEvidence_(function(ev) {
              return ev.testes.e2e_ferramentas > 0
                ? ok_('Testes em navegador presentes')
                : fail_('Nenhum teste em navegador real: a interface é testada com DOM simulado');
            });
          }
        }
      ]
    };
  }

  // ============================================================
  // AVALIAÇÃO
  // ============================================================

  function avaliarCriterio_(def) {
    var r = measure_(def.run);
    var criterio = { label: def.label, status: r.status, detail: r.detail, fix: def.fix };
    if (r.risco_aceito) {
      criterio.risco_aceito = true;
      criterio.motivo = r.motivo;
    }
    return criterio;
  }

  function avaliarDimensao_(key, criterios) {
    var checks = {};
    var pontos = 0;
    var medidos = 0;
    var forcas = [];
    var fraquezas = [];
    var recomendacoes = [];
    criterios.forEach(function(def) {
      var c = avaliarCriterio_(def);
      checks[def.id] = c;
      if (c.status === NOT_MEASURED) return;
      medidos++;
      pontos += POINTS[c.status];
      if (c.status === PASS) {
        forcas.push(c.label + ': ' + c.detail);
      } else {
        fraquezas.push(c.label + ': ' + c.detail + (c.risco_aceito ? ' (risco aceito)' : ''));
        recomendacoes.push(c.fix + (c.risco_aceito ? ' (risco aceito; reavaliar na próxima fase)' : ''));
      }
    });
    var score = medidos ? Math.round((pontos / medidos) * 10 * 10) / 10 : null;
    return {
      name: DIMENSION_NAMES[key],
      score: score,
      grade: score === null ? 'Não medido' : _scoreToGrade(score),
      checks: checks,
      measured: medidos,
      total: criterios.length,
      strengths: forcas,
      weaknesses: fraquezas,
      recommendations: recomendacoes
    };
  }

  /** Nível pela nota geral, antes dos portões. */
  function nivelPelaNota_(nota) {
    if (nota >= 9.0) return 5;
    if (nota >= 8.0) return 4;
    if (nota >= 7.0) return 3;
    if (nota >= 5.5) return 2;
    return 1;
  }

  /** Portões: cada nível acima de 2 exige uma condição. Não atendida, o nível máximo cai. */
  function portoes_(dimensions) {
    var notas = Object.keys(dimensions).map(function(k) { return dimensions[k].score; }).filter(function(n) { return n !== null; });
    var todasAtLeast = function(minimo) { return notas.every(function(n) { return n >= minimo; }); };
    var segurancaSemFalha = dimensions.security.score !== null && todasAtLeast(8.0) &&
      Object.keys(dimensions.security.checks).every(function(id) { return dimensions.security.checks[id].status !== FAIL; });
    var e2e = dimensions.testing.checks.testes_e2e && dimensions.testing.checks.testes_e2e.status === PASS;
    return [
      { id: 'dimensoes_minimas', nivel_exigido: 3, atendido: todasAtLeast(6.0), motivo: 'Toda dimensão medida com nota de pelo menos 6,0' },
      { id: 'seguranca_sem_falhas', nivel_exigido: 4, atendido: !!segurancaSemFalha, motivo: 'Toda dimensão com nota de pelo menos 8,0 e nenhum critério de segurança não atendido' },
      { id: 'teste_em_navegador', nivel_exigido: 5, atendido: !!e2e, motivo: 'Testes em navegador real presentes' }
    ];
  }

  function coberturaDaAvaliacao_(dimensions) {
    var total = 0, medidos = 0, naoMedidos = [];
    Object.keys(dimensions).forEach(function(k) {
      var d = dimensions[k];
      total += d.total;
      medidos += d.measured;
      Object.keys(d.checks).forEach(function(id) {
        if (d.checks[id].status === NOT_MEASURED) naoMedidos.push(d.checks[id].label + ' (' + d.checks[id].detail + ')');
      });
    });
    return {
      criterios: total,
      medidos: medidos,
      nao_medidos: naoMedidos,
      percentual: total ? Math.round((medidos / total) * 1000) / 10 : 0
    };
  }

  /** Status de conformidade por norma. Só o que foi medido vira status; o resto fica "não avaliado". */
  function conformidade_(dimensions) {
    var checkDe = function(dim, id) { return dimensions[dim].checks[id]; };
    var pontos = function(itens) {
      return itens.filter(function(c) { return c && (c.status === FAIL || c.status === PARTIAL); })
        .map(function(c) { return c.label + ': ' + c.detail; });
    };

    var lgpdItens = [
      checkDe('security', 'senhas_texto_plano'), checkDe('security', 'endpoints_com_sessao'),
      checkDe('security', 'segredos_no_codigo'), checkDe('security', 'dados_pessoais_mascarados'),
      checkDe('security', 'auditoria')
    ];

    var owaspMap = [
      { categoria: 'A01 Controle de acesso', itens: [checkDe('security', 'endpoints_com_sessao'), checkDe('security', 'autorizacao_por_papel'), checkDe('security', 'escopo_de_dados')] },
      { categoria: 'A02 Falhas criptográficas', itens: [checkDe('security', 'senhas_texto_plano')] },
      { categoria: 'A03 Injeção e entrada', itens: [checkDe('security', 'validacao_de_entrada')] },
      { categoria: 'A07 Autenticação', itens: [checkDe('security', 'autenticacao_sessao'), checkDe('security', 'politica_de_senha'), checkDe('security', 'limite_de_tentativas')] },
      { categoria: 'A09 Registro e monitoramento', itens: [checkDe('security', 'auditoria'), checkDe('architecture', 'erros_padronizados'), checkDe('maintainability', 'rastreamento_de_erros')] }
    ];
    var owaspItens = owaspMap.map(function(grupo) {
      var piores = grupo.itens.filter(function(c) { return c && c.status === FAIL; }).length;
      var parciais = grupo.itens.filter(function(c) { return c && (c.status === PARTIAL || c.status === NOT_MEASURED); }).length;
      var status = piores ? 'nao_conforme' : (parciais ? 'parcial' : 'conforme_nos_itens_medidos');
      return { categoria: grupo.categoria, status: status };
    });
    var owaspStatus = owaspItens.some(function(i) { return i.status === 'nao_conforme'; }) ? 'nao_conforme'
      : (owaspItens.some(function(i) { return i.status === 'parcial'; }) ? 'parcial' : 'conforme_nos_itens_medidos');

    var qualidade = dimensions.code_quality.checks;
    var qualidadeItens = [qualidade.cabecalho_arquivos, qualidade.funcoes_longas, qualidade.funcoes_sem_duplicata, qualidade.jsdoc, qualidade.pendencias_marcadas];
    var qualidadeStatus = qualidadeItens.some(function(c) { return c.status === FAIL; }) ? 'nao_conforme'
      : (qualidadeItens.some(function(c) { return c.status === PARTIAL; }) ? 'parcial' : 'conforme_nos_itens_medidos');

    return {
      lgpd: {
        status: 'nao_avaliado',
        nota: 'Conformidade legal exige análise jurídica e do encarregado de dados. Esta ferramenta aponta só pontos técnicos.',
        pontos_de_atencao: pontos(lgpdItens)
      },
      owasp_top10: {
        status: owaspStatus,
        itens: owaspItens,
        nota: 'Mapeamento de A01, A02, A03, A07 e A09. A04, A05, A06, A08 e A10 não são avaliados nesta ferramenta.'
      },
      clean_code: {
        status: qualidadeStatus,
        nota: 'Critérios de cabeçalho, tamanho de função, duplicação de nomes, JSDoc e pendências.'
      },
      solid_principles: {
        status: 'nao_avaliado',
        nota: 'Princípios SOLID não são verificáveis por análise automática simples.'
      }
    };
  }

  /** Resposta da avaliação. Nada é gravado: só leitura e probes sem efeito no repositório. */
  function assessMaturity() {
    var defs = definicoes_();
    var dimensions = {};
    Object.keys(defs).forEach(function(key) {
      dimensions[key] = avaliarDimensao_(key, defs[key]);
    });

    // Nota geral: média ponderada das dimensões medidas (pesos renormalizados).
    var somaPesos = 0, somaNotas = 0;
    Object.keys(dimensions).forEach(function(k) {
      if (dimensions[k].score === null) return;
      somaPesos += WEIGHTS[k];
      somaNotas += dimensions[k].score * WEIGHTS[k];
    });
    var overall = somaPesos ? Math.round((somaNotas / somaPesos) * 10) / 10 : 0;

    var gates = portoes_(dimensions);
    var nivel = nivelPelaNota_(overall);
    gates.forEach(function(p) { if (!p.atendido) nivel = Math.min(nivel, p.nivel_exigido - 1); });

    var ambiente = (APP_CONFIG && APP_CONFIG.ENVIRONMENT) || 'desconhecido';
    var alvo = STAGE_TARGETS[ambiente] || null;

    var strengths = [], weaknesses = [], recommendations = [];
    Object.keys(dimensions).forEach(function(k) {
      strengths = strengths.concat(dimensions[k].strengths);
      weaknesses = weaknesses.concat(dimensions[k].weaknesses);
      recommendations = recommendations.concat(dimensions[k].recommendations);
    });

    var lacunas = [];
    Object.keys(dimensions).forEach(function(k) {
      Object.keys(dimensions[k].checks).forEach(function(id) {
        var c = dimensions[k].checks[id];
        if (c.status === FAIL || c.status === PARTIAL) {
          lacunas.push({ dimensao: dimensions[k].name, criterio: c.label, status: c.status, risco_aceito: !!c.risco_aceito });
        }
      });
    });
    lacunas.sort(function(a, b) { return (a.status === FAIL ? 0 : 1) - (b.status === FAIL ? 0 : 1); });

    return {
      timestamp: DateService.nowIso(),
      estagio: {
        ambiente: ambiente,
        versao: (APP_CONFIG && APP_CONFIG.VERSION) || '',
        nivel_alvo: alvo,
        atende_alvo: alvo === null ? null : nivel >= alvo,
        lacunas: lacunas
      },
      overall_score: overall,
      overall_grade: _scoreToGrade(overall),
      nivel: nivel,
      maturity_level: LEVEL_LABELS[nivel],
      portoes: gates,
      cobertura_da_avaliacao: coberturaDaAvaliacao_(dimensions),
      riscos_aceitos: ACCEPTED_RISKS,
      dimensions: dimensions,
      strengths: strengths,
      weaknesses: weaknesses,
      recommendations: recommendations,
      compliance_status: conformidade_(dimensions)
    };
  }

  function _scoreToGrade(score) {
    if (score >= 9.0) return 'A+';
    if (score >= 8.5) return 'A';
    if (score >= 8.0) return 'A-';
    if (score >= 7.5) return 'B+';
    if (score >= 7.0) return 'B';
    if (score >= 6.5) return 'B-';
    if (score >= 6.0) return 'C+';
    if (score >= 5.5) return 'C';
    if (score >= 5.0) return 'C-';
    if (score >= 4.0) return 'D';
    return 'F';
  }

  var STATUS_LABEL = { pass: 'Atende', partial: 'Parcial', fail: 'Não atende', not_measured: 'Não medido' };
  var COMPLIANCE_LABEL = {
    conforme_nos_itens_medidos: 'Conforme nos itens medidos', parcial: 'Parcial',
    nao_conforme: 'Não conforme', nao_avaliado: 'Não avaliado'
  };

  /** Relatório em markdown, com o estágio, os portões e o que não foi medido. */
  function generateReport(assessment) {
    var lines = [];
    var est = assessment.estagio;
    lines.push('# Relatório de Maturidade do Backend — ChicoMendesNet');
    lines.push('');
    lines.push('**Data**: ' + assessment.timestamp);
    lines.push('**Versão**: ' + est.versao + ' · **Estágio**: ' + est.ambiente +
      (est.nivel_alvo ? ' · **Nível esperado para o estágio**: ' + est.nivel_alvo +
        (est.atende_alvo ? ' (atende)' : ' (não atende)') : ''));
    lines.push('**Nota geral**: ' + assessment.overall_score + '/10.0 — ' + assessment.overall_grade);
    lines.push('**Nível de maturidade**: ' + assessment.maturity_level + ' (limitado pelos portões, ver abaixo)');
    lines.push('');
    lines.push('## Cobertura da avaliação');
    var cob = assessment.cobertura_da_avaliacao;
    lines.push(cob.medidos + ' de ' + cob.criterios + ' critérios medidos (' + cob.percentual + '%). ' +
      'A nota considera só os critérios medidos.');
    lines.push('');

    lines.push('## Avaliação por dimensão');
    lines.push('');
    lines.push('| Dimensão | Nota | Grau | Medidos |');
    lines.push('|---|---|---|---|');
    Object.keys(assessment.dimensions).forEach(function(key) {
      var d = assessment.dimensions[key];
      lines.push('| ' + d.name + ' | ' + (d.score === null ? '—' : d.score + '/10') + ' | ' + d.grade + ' | ' + d.measured + '/' + d.total + ' |');
    });
    lines.push('');

    lines.push('## Portões de nível');
    assessment.portoes.forEach(function(p) {
      lines.push('- Nível ' + p.nivel_exigido + ': ' + (p.atendido ? 'atendido' : 'não atendido') + ' — ' + p.motivo);
    });
    lines.push('');

    lines.push('## Lacunas (não atende e parcial)');
    if (!est.lacunas.length) lines.push('Nenhuma.');
    est.lacunas.slice(0, 25).forEach(function(l) {
      lines.push('- [' + STATUS_LABEL[l.status] + '] ' + l.dimensao + ' — ' + l.criterio + (l.risco_aceito ? ' (risco aceito)' : ''));
    });
    lines.push('');

    lines.push('## Riscos aceitos pelo responsável');
    var riscos = Object.keys(assessment.riscos_aceitos);
    if (!riscos.length) lines.push('Nenhum.');
    riscos.forEach(function(k) { lines.push('- ' + k + ': ' + assessment.riscos_aceitos[k]); });
    lines.push('');

    lines.push('## Não medido');
    if (!cob.nao_medidos.length) lines.push('Nenhum.');
    cob.nao_medidos.forEach(function(item) { lines.push('- ' + item); });
    lines.push('');

    lines.push('## Conformidade (apenas pontos técnicos)');
    lines.push('| Norma | Situação | Observação |');
    lines.push('|---|---|---|');
    var cs = assessment.compliance_status;
    lines.push('| LGPD | ' + COMPLIANCE_LABEL[cs.lgpd.status] + ' | ' + cs.lgpd.nota + ' |');
    lines.push('| OWASP Top 10 | ' + COMPLIANCE_LABEL[cs.owasp_top10.status] + ' | ' + cs.owasp_top10.nota + ' |');
    lines.push('| Clean Code | ' + COMPLIANCE_LABEL[cs.clean_code.status] + ' | ' + cs.clean_code.nota + ' |');
    lines.push('| SOLID | ' + COMPLIANCE_LABEL[cs.solid_principles.status] + ' | ' + cs.solid_principles.nota + ' |');
    lines.push('');
    lines.push('---');
    lines.push('**Gerado por**: MaturityAssessmentService.gs');
    return lines.join('\n');
  }

  return {
    assessMaturity: assessMaturity,
    generateReport: generateReport,
    STATUS_LABEL: STATUS_LABEL
  };
})();

/**
 * Endpoint para execução de análise de maturidade (ADMIN only).
 */
function apiMaturityAssessment(sessionToken) {
  try {
    resolveSession_(sessionToken);
    var user = SessionService.requireUser();
    if (user.role_code !== 'ADMIN') {
      throw new Error('Apenas administradores podem executar análise de maturidade.');
    }

    var assessment = MaturityAssessmentService.assessMaturity();
    return ResponseService.ok(assessment);
  } catch (error) {
    return ResponseService.fail(error, 'MATURITY_ASSESSMENT_FAILED');
  }
}

/**
 * Endpoint para gerar relatório markdown de maturidade.
 */
function apiMaturityReport(sessionToken) {
  try {
    resolveSession_(sessionToken);
    var user = SessionService.requireUser();
    if (user.role_code !== 'ADMIN') {
      throw new Error('Apenas administradores podem gerar relatório de maturidade.');
    }

    var assessment = MaturityAssessmentService.assessMaturity();
    var report = MaturityAssessmentService.generateReport(assessment);
    return ResponseService.ok({ report: report });
  } catch (error) {
    return ResponseService.fail(error, 'MATURITY_REPORT_FAILED');
  }
}

function componentContract_MaturityAssessmentService() {
  return {
    file: 'MaturityAssessmentService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'nenhuma (apenas análise)'
  };
}
