/**
 * @file AhpFuzzyService.gs
 * @description Motor extensível de análise multicritério AHP e pontuação fuzzy.
 * @responsibilities Normaliza pesos, verifica consistência e agrega critérios químicos, físicos, ambientais e econômicos.
 * @integrations DecisionCriteriaRepository, DecisionJudgmentRepository, DecisionResultRepository, FertilityIndexService.
 * @data Matrizes pareadas 1–9, pesos, scores linguísticos e resultados.
 * @security Expõe pesos/consistência para revisão humana; não decide sozinho em contexto sensível.
 * @extension Suporta importação de matrizes Saaty calculadas externamente (Python/R).
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var AhpFuzzyService = {
  normalizeWeights: function(weights) {
    var total = Object.keys(weights || {}).reduce(function(sum, key) { return sum + Number(weights[key] || 0); }, 0) || 1;
    var normalized = {};
    Object.keys(weights || {}).forEach(function(key) { normalized[key] = Number((Number(weights[key] || 0) / total).toFixed(6)); });
    return normalized;
  },
  fuzzyValue: function(label) {
    var map = { muito_baixo: 0.1, baixo: 0.3, medio: 0.5, alto: 0.7, muito_alto: 0.9 };
    return map[NormalizationService.code(label)] === undefined ? Number(label || 0) : map[NormalizationService.code(label)];
  },
  weightedScore: function(values, weights) {
    var normalized = this.normalizeWeights(weights || {});
    return Object.keys(normalized).reduce(function(sum, key) { return sum + Number(values[key] || 0) * normalized[key]; }, 0);
  },

  /** Rótulo gravado em DecisionResults.method para cada método do notebook.py (ahp). */
  METHOD_LABELS: { ahp: 'AHP (Offline)', chang: 'AHP-Fuzzy Chang (Offline)', buckley: 'AHP-Fuzzy Buckley (Offline)' },

  /**
   * Maior RC entre a matriz de critérios e as das alternativas (o pior caso, como o AhpDecisionService grava).
   * Formato do notebook.py: consistencia = { criterios: {RC, ...}, <criterio>: {RC, ...} }.
   */
  maxConsistencyRatio_: function(consistencia) {
    var max = null;
    Object.keys(consistencia || {}).forEach(function(key) {
      var rc = consistencia[key] && Number(consistencia[key].RC);
      if (rc === rc && rc !== null && rc !== false && isFinite(rc)) max = max === null ? rc : Math.max(max, rc);
    });
    return max;
  },

  /** Pesos dos critérios como { nome: peso }: aceita weights/criterios_pesos (objeto) ou criterios.{nomes, pesos}. */
  weightsFromPayload_: function(payload) {
    var direct = payload.weights || payload.criterios_pesos;
    if (direct && typeof direct === 'object') return direct;
    var crit = payload.criterios;
    var weights = {};
    if (crit && Array.isArray(crit.nomes) && Array.isArray(crit.pesos)) {
      crit.nomes.forEach(function(nome, i) { weights[nome] = Number(Number(crit.pesos[i]).toFixed(6)); });
    }
    return weights;
  },

  /** Ranking como [{ name, score, position }]: aceita o formato antigo (name/score) e o do Python (alternativa/escore/posicao). */
  rankingFromPayload_: function(payload) {
    var list = payload.ranking || payload.scores || [];
    return list.map(function(item, i) {
      return {
        position: item.position !== undefined ? item.position : (item.posicao !== undefined ? item.posicao : i + 1),
        name: item.name !== undefined ? item.name : item.alternativa,
        score: item.score !== undefined ? item.score : item.escore,
        alternative_id: item.alternative_id
      };
    });
  },

  /** Limite de Saaty para a razão de consistência: acima disso o julgamento precisa de revisão humana (D-16). */
  LIMITE_RC: 0.10,

  /**
   * Razão de consistência de um resultado. Ausente (vazio, null) fica null: não calculada, nunca zero, porque zero
   * indicaria consistência perfeita. Texto não numérico ou negativo é VALIDATION (D-16).
   */
  consistenciaValida_: function(valor) {
    if (valor === undefined || valor === null || valor === '') return null;
    var n = typeof valor === 'number' ? valor : Number(String(valor).replace(',', '.'));
    if (!isFinite(n) || n < 0) {
      var erro = new Error('Razão de consistência inválida: ' + valor + '. Use um número maior ou igual a zero.');
      erro.code = 'VALIDATION';
      throw erro;
    }
    return n;
  },

  /** Confere o resultado e monta o que será gravado, sem gravar nada. Lança VALIDATION se algo estiver errado. */
  preparaUm_: function(payload) {
    var cr = payload.consistency_ratio !== undefined ? payload.consistency_ratio : payload.razao_consistencia;
    if (cr === undefined) cr = this.maxConsistencyRatio_(payload.consistencia);
    cr = this.consistenciaValida_(cr);
    var revisar = cr !== null && cr > this.LIMITE_RC;
    var provisoria = cr === null || revisar;
    var ranking = this.rankingFromPayload_(payload);
    var base = payload.recommendation || payload.recomendacao || (ranking[0] ? ranking[0].name : 'Priorização Comunitária');
    var avisos = (payload.avisos || []).slice();
    if (cr === null) avisos.push('Razão de consistência não calculada: revisar as matrizes antes de usar o ranking.');
    if (revisar) avisos.push('Razão de consistência ' + cr + ' acima de ' + this.LIMITE_RC + ': revisar os julgamentos pareados.');
    return {
      scenario_id: payload.scenario_id || 'saf_priorizacao_comunitaria',
      method: payload.method || this.METHOD_LABELS[payload.metodo] || 'AHP-Fuzzy (Offline)',
      weights: this.weightsFromPayload_(payload),
      ranking: ranking,
      consistency_ratio: cr,
      requer_revisao: revisar,
      provisoria: provisoria,
      recommendation: provisoria ? '[PROVISÓRIA] ' + base : base,
      avisos: avisos
    };
  },

  /**
   * Grava os resultados já preparados numa única escrita sob lock (SpreadsheetGateway.transaction + insertMany):
   * ou entram todos, ou nenhum. A origem e a proveniência vêm do servidor, nunca do cliente, e vão em cada linha.
   * A auditoria, se houver, é feita por quem chama, depois da transação (AuditService não roda dentro dela).
   */
  gravaLote_: function(preparados, origem, provTexto) {
    var linhas = preparados.map(function(prep) {
      return {
        scenario_id: prep.scenario_id,
        method: prep.method,
        weights_json: JsonService.stringify(prep.weights),
        scores_json: JsonService.stringify(prep.ranking),
        consistency_ratio: prep.consistency_ratio === null ? '' : prep.consistency_ratio,
        recommendation: prep.recommendation,
        origem_dados: origem,
        proveniencia_json: provTexto
      };
    });
    var criadas = SpreadsheetGateway.transaction(function(tx) {
      return tx.insertMany(SHEET_NAMES.DECISION_RESULTS, linhas);
    });
    var agora = DateService.nowIso();
    return preparados.map(function(prep, i) {
      return {
        status: 'sucesso',
        decision_result_id: criadas[i].id,
        scenario_id: prep.scenario_id,
        method: prep.method,
        recommendation: prep.recommendation,
        consistency_ratio: prep.consistency_ratio,
        requer_revisao: prep.requer_revisao,
        provisoria: prep.provisoria,
        origem_dados: origem,
        avisos: prep.avisos,
        timestamp: agora
      };
    });
  },

  /**
   * Importa resultados AHP/Fuzzy calculados offline.
   * Aceita um resultado ({scenario_id, weights, ranking, consistency_ratio, recommendation}) ou o arquivo
   * do notebook.py (ahp) ({ resultados: [...], proveniencia }). A proveniência é validada antes de tudo.
   */
  importResults: function(payload) {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Payload AHP inválido.');
    }
    // Proveniência antes de tudo: sem ela, nada é preparado nem gravado (D-17).
    var prov = ProvenanceService.validate(payload.proveniencia, 'ahp');
    var self = this;
    var sintetico = prov.sintetico;
    var origem = ProvenanceService.origemDados(prov);
    var provTexto = ProvenanceService.registro(prov);
    var lote = Array.isArray(payload.resultados);
    if (lote && !payload.resultados.length) throw new Error('Payload AHP sem resultados.');
    // Todos os itens são conferidos antes da primeira gravação: um item inválido não deixa outros gravados.
    var preparados = (lote ? payload.resultados : [payload]).map(function(result) {
      var item = lote ? Object.assign({}, result, { scenario_id: result.scenario_id || payload.scenario_id }) : result;
      return self.preparaUm_(item);
    });
    preparados.forEach(function(prep) {
      if (sintetico) prep.avisos.push('Resultado calculado com dado sintético de demonstração: não usar em decisão real.');
      if (prov.conflito_proveniencia) prep.avisos.push(ProvenanceService.AVISO_CONFLITO);
    });
    var itens = this.gravaLote_(preparados, origem, provTexto);
    if (lote) return Object.assign({}, itens[0], { importados: itens.length, resultados: itens, sintetico: sintetico });
    return Object.assign(itens[0], { sintetico: sintetico });
  },

  /**
   * Resultados gravados, do mais recente ao mais antigo, para a tela. A origem sai normalizada ('' → desconhecido),
   * junto do texto do alerta (decidido aqui, no servidor) e de um resumo da proveniência sem o JSON cru.
   * @param {Object} options { limit } (padrão 100, máximo 500)
   */
  listarResultados: function(filters, options) {
    var limite = Math.min(Math.max(parseInt((options && options.limit) || 100, 10) || 100, 1), 500);
    var criterios = SchemaService.columnFilters('DecisionResults', filters || {});
    var linhas = DecisionResultRepository.list(criterios).slice().sort(function(a, b) {
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
    var total = linhas.length;
    var rows = linhas.slice(0, limite).map(function(r) {
      var origem = ProvenanceService.normalizaOrigem(r.origem_dados);
      return {
        id: r.id,
        scenario_id: r.scenario_id,
        method: r.method,
        recommendation: r.recommendation,
        consistency_ratio: r.consistency_ratio === '' || r.consistency_ratio === undefined ? null : r.consistency_ratio,
        created_at: r.created_at,
        origem_dados: origem,
        alerta: ProvenanceService.alertaDaOrigem(origem),
        proveniencia: ProvenanceService.resumoDoRegistro(r.proveniencia_json)
      };
    });
    return { rows: rows, total: total, truncado: total > rows.length };
  }
};

function componentContract_AhpFuzzyService() {
  return {
    file: 'AhpFuzzyService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway + DecisionResultRepository'
  };
}
