/**
 * @file IqsSmafService.gs
 * @description IQS-SMAF: índice de qualidade do solo de referência científica (química, funções SMAF), calculado offline.
 * @responsibilities Valida e guarda o JSON de analise_cientifica/src/iqs_smaf.py e o entrega ao Painel.
 * @integrations ImportStoreService, DateService, NcaSemService (importação pela mesma tela), apiIqsSmaf.
 * @data Resumo, médias por talhão e IQS por análise (escala 0 a 1).
 * @security Importação e leitura exigem sessão e permissão dashboard.read (agregado sem escopo por grupo).
 * @extension Se o IQS operacional ganhar o domínio SMAF, trocar o valor fixo dos domínios físico e biológico.
 *
 * O IQS-SMAF NÃO substitui o IQS operacional do SoilQualityIndexService (0 a 100, químico-visual hoje): são dois
 * índices com nomes e escalas distintos. O Painel mostra os dois separados.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var IqsSmafService = (function() {
  var CACHE_KEY = 'IQS_SMAF_CACHE';
  var MAX_AMOSTRAS = 400; // mantém o resumo dentro do limite de persistência

  function invalid(message) {
    var error = new Error(message);
    error.code = 'VALIDATION';
    return error;
  }

  function isPayload(payload) {
    return !!payload && typeof payload === 'object' && payload.tipo === 'IQS_SMAF';
  }

  /** IQS válido: nulo (análise sem dados suficientes) ou número de 0 a 1. */
  function validIqs(value) {
    return value === null || value === undefined || (typeof value === 'number' && isFinite(value) && value >= 0 && value <= 1);
  }

  function importResults(payload) {
    if (!isPayload(payload)) throw invalid('Payload não é um resultado IQS-SMAF (tipo IQS_SMAF).');
    if (!Array.isArray(payload.amostras)) throw invalid('Resultado IQS-SMAF sem a lista de amostras.');
    if (!payload.resumo || typeof payload.resumo !== 'object') throw invalid('Resultado IQS-SMAF sem resumo.');
    var fora = payload.amostras.filter(function(a) { return !a || !validIqs(a.iqs); });
    if (fora.length) throw invalid('IQS-SMAF deve estar entre 0 e 1 (' + fora.length + ' amostra(s) fora da escala; confira se não é o IQS de 0 a 100).');

    // Proveniência antes de gravar (D-17); o aviso de sintético vem junto com a validação (D-18).
    var provValida = ProvenanceService.validate(payload.proveniencia, 'iqs_smaf');
    var prov = Object.assign({}, payload.proveniencia || {});
    if (!prov.utc && prov.gerado_em_utc) prov.utc = prov.gerado_em_utc;

    var amostras = payload.amostras.slice(0, MAX_AMOSTRAS).map(function(a) {
      return {
        sample_id: String(a.sample_id || ''),
        plot_id: String(a.plot_id || ''),
        sample_date: String(a.sample_date || ''),
        iqs: a.iqs === undefined ? null : a.iqs,
        classe: String(a.classe || ''),
        n_indicadores: Number(a.n_indicadores || 0),
        limitantes: (Array.isArray(a.limitantes) ? a.limitantes : []).slice(0, 3).map(String)
      };
    });

    var summary = {
      status: 'calculado_offline',
      geradoEm: prov.utc || DateService.nowIso(),
      proveniencia: prov,
      metodo: String(payload.metodo || 'IQS-SMAF (química)'),
      escala: String(payload.escala || '0 a 1'),
      indicadores: Array.isArray(payload.indicadores) ? payload.indicadores : [],
      resumo: payload.resumo,
      porTalhao: Array.isArray(payload.por_talhao) ? payload.por_talhao : [],
      amostras: amostras,
      amostrasTotal: payload.amostras.length,
      amostrasTruncadas: payload.amostras.length > MAX_AMOSTRAS,
      avisos: Array.isArray(payload.avisos) ? payload.avisos : [],
      sintetico: provValida.sintetico
    };
    if (summary.sintetico) summary.avisos.push('Resultado calculado com dado sintético de demonstração: não usar em decisão real.');
    if (provValida.conflito_proveniencia) summary.avisos.push(ProvenanceService.AVISO_CONFLITO);
    var stored = ImportStoreService.put(CACHE_KEY, APP_CONFIG.PROPERTY_KEYS.IQS_SMAF_SUMMARY, summary);

    var mensagem = 'Resultados importados com sucesso: IQS-SMAF (' + payload.amostras.length + ' análises)';
    if (summary.amostrasTruncadas) mensagem += '. Atenção: só as primeiras ' + MAX_AMOSTRAS + ' análises foram guardadas; o resumo e as médias por talhão cobrem todas';
    if (!stored.persistente) mensagem += '. Atenção: IQS-SMAF ficou só no cache e some em até 6 horas';
    return {
      status: 'sucesso',
      mensagem: mensagem,
      importados: ['IQS-SMAF (' + payload.amostras.length + ' análises)'],
      naoPersistidos: stored.persistente ? [] : ['IQS-SMAF'],
      timestamp: DateService.nowIso()
    };
  }

  /** Resumo para o Painel. Sem importação, devolve status 'sem_dados' (não é erro). */
  function getSummary(filters) {
    var stored = ImportStoreService.get(CACHE_KEY, APP_CONFIG.PROPERTY_KEYS.IQS_SMAF_SUMMARY);
    var base = {
      nome: 'IQS-SMAF',
      natureza: 'Referência científica (química do solo, funções SMAF), escala 0 a 1',
      nota: 'Índice diferente do IQS operacional do sistema (0 a 100, químico-visual). Não compare os valores diretamente.'
    };
    if (!stored || !stored.resumo) {
      return Object.assign(base, {
        status: 'sem_dados',
        modo: 'sem_dados',
        mensagem: 'Nenhum resultado IQS-SMAF importado. Rode python src/iqs_smaf.py e cole o JSON na tela Análises NCA-SEM.'
      });
    }
    return Object.assign(base, stored, { modo: ProvenanceService.modoDeResumo(stored) });
  }

  function clear() {
    ImportStoreService.remove(CACHE_KEY, APP_CONFIG.PROPERTY_KEYS.IQS_SMAF_SUMMARY);
    return { status: 'sucesso', mensagem: 'IQS-SMAF importado removido.', timestamp: DateService.nowIso() };
  }

  return { isPayload: isPayload, importResults: importResults, getSummary: getSummary, clear: clear };
})();

function componentContract_IqsSmafService() {
  return {
    file: 'IqsSmafService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'ImportStoreService (cache + ScriptProperties)'
  };
}
