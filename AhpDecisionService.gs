/**
 * @file AhpDecisionService.gs
 * @description Processo Analítico Hierárquico (AHP) para apoio à decisão multicriterial.
 * @responsibilities createHierarchy(), collectJudgments(), calculateWeights(), rankAlternatives(), compareAlternatives().
 * @integrations DecisionScenarioRepository, DecisionCriteriaRepository, DecisionAlternativeRepository, DecisionJudgmentRepository, DecisionResultRepository.
 * @data Cenário (DecisionScenarios) agrupa critérios, alternativas, julgamentos pareados (escala 1-9) e resultados.
 * @security Sem sensibilidade; decisões comunitárias transparentes.
 * @extension Integrar com workshops participativos, captura de preferências coletivas.
 *
 * A hierarquia de decisão é um cenário: todas as abas são filtradas por scenario_id, o nome usado no schema e nas telas.
 * hierarchy_id é aceito como alias para compatibilidade com chamadas antigas (ex.: FuzzyDecisionService).
 *
 * AHP resolve decisões complexas com múltiplos critérios (ex: qual SAF implementar?)
 * Escala de comparação Saaty (1-9) e recíprocos (1/9 a 1):
 * - 1: Igual importância
 * - 3: Importância moderada
 * - 5: Importância grande
 * - 7: Importância muito grande
 * - 9: Importância extrema
 * Valor v entre alt1 e alt2 significa que alt1 é v vezes mais preferida que alt2.
 */

var AhpDecisionService = (function() {

  /** Índice de consistência aleatório de Saaty, indexado pelo tamanho da matriz (n = índice + 1). */
  var RANDOM_INDEX = [0, 0, 0.58, 0.9, 1.12, 1.24, 1.32, 1.41, 1.45, 1.49];
  var CONSISTENCY_LIMIT = 0.1;

  function validationError(message) {
    var error = new Error(message);
    error.code = 'VALIDATION';
    return error;
  }

  function scenarioIdOf(filters) {
    var id = (filters && (filters.scenario_id || filters.hierarchy_id)) || '';
    if (!id) throw validationError('scenario_id obrigatório.');
    return id;
  }

  function round(value, digits) {
    var factor = Math.pow(10, digits);
    return Math.round(value * factor) / factor;
  }

  function idSet(records) {
    var set = {};
    records.forEach(function(record) { set[record.id] = true; });
    return set;
  }

  /**
   * Cria um cenário de decisão com seus critérios e alternativas.
   * @param {Object} payload - { goal, description?, criteria: [{name, description?, weight?}], alternatives: [{name, description?}] }
   *   weight é o peso global do critério (default_weight); sem ele, os critérios têm peso uniforme.
   * @returns {Object} { scenario_id, goal, criteria: [{id, name}], alternatives: [{id, name}] }
   */
  function createHierarchy(payload) {
    if (!payload.goal || !payload.criteria || !payload.alternatives) {
      throw validationError('Objetivo, critérios e alternativas obrigatórios.');
    }
    if (payload.criteria.length < 2 || payload.alternatives.length < 2) {
      throw validationError('Informe ao menos 2 critérios e 2 alternativas.');
    }

    // Cenário, critérios e alternativas entram juntos: se um falhar, nada fica gravado.
    return UnitOfWorkService.run(function(uow) {
      var scenario = uow.create(DecisionScenarioRepository, {
        goal: payload.goal,
        description: payload.description || '',
        status: 'draft'
      });
      var criteria = payload.criteria.map(function(crit, idx) {
        return uow.create(DecisionCriteriaRepository, {
          scenario_id: scenario.id,
          code: 'C' + (idx + 1),
          name: crit.name,
          description: crit.description || '',
          default_weight: crit.weight || (1 / payload.criteria.length),
          active: true
        });
      });
      var alternatives = payload.alternatives.map(function(alt) {
        return uow.create(DecisionAlternativeRepository, {
          scenario_id: scenario.id,
          name: alt.name,
          description: alt.description || '',
          status: 'active'
        });
      });

      return {
        scenario_id: scenario.id,
        goal: scenario.goal,
        criteria: criteria.map(function(c) { return { id: c.id, name: c.name }; }),
        alternatives: alternatives.map(function(a) { return { id: a.id, name: a.name }; })
      };
    });
  }

  /**
   * Registra julgamentos pareados entre alternativas, por critério. Valida tudo antes de gravar.
   * @param {Object} payload - { scenario_id, expert_id?, comparisons: [{criterion_id, alt1_id, alt2_id, value}] }
   * @returns {Object} { judgment_count, judgments }
   */
  function collectJudgments(payload) {
    var scenarioId = scenarioIdOf(payload);
    if (!payload.comparisons || !payload.comparisons.length) throw validationError('comparisons obrigatório.');

    var alternativeIds = idSet(DecisionAlternativeRepository.list({ scenario_id: scenarioId }));
    var criterionIds = idSet(DecisionCriteriaRepository.list({ scenario_id: scenarioId }));
    payload.comparisons.forEach(function(comp) {
      if (!comp.criterion_id || !comp.alt1_id || !comp.alt2_id) throw validationError('criterion_id, alt1_id e alt2_id obrigatórios.');
      if (!criterionIds[comp.criterion_id]) throw validationError('Critério não pertence ao cenário: ' + comp.criterion_id);
      if (!alternativeIds[comp.alt1_id] || !alternativeIds[comp.alt2_id]) throw validationError('Alternativa não pertence ao cenário.');
      if (comp.alt1_id === comp.alt2_id) throw validationError('Uma alternativa não pode ser comparada com ela mesma.');
      var value = Number(comp.value);
      if (!(value >= 1 / 9 && value <= 9)) throw validationError('Valor da escala deve estar entre 1/9 e 9.');
    });

    var judgments = payload.comparisons.map(function(comp) {
      return DecisionJudgmentRepository.create({
        scenario_id: scenarioId,
        criterion_id: comp.criterion_id,
        alternative_a: comp.alt1_id,
        alternative_b: comp.alt2_id,
        numeric_value: Number(comp.value),
        linguistic_value: '',
        expert_id: payload.expert_id || ''
      });
    });
    return { judgment_count: judgments.length, judgments: judgments };
  }

  /**
   * Matriz recíproca n×n a partir dos julgamentos. Pares sem julgamento ficam em `missing`.
   * Julgamentos ligando alternativas fora do cenário são ignorados.
   */
  function buildMatrix(altIds, judgments) {
    var n = altIds.length;
    var index = {};
    altIds.forEach(function(id, i) { index[id] = i; });

    var matrix = [];
    var filled = [];
    for (var i = 0; i < n; i++) {
      matrix.push([]);
      filled.push([]);
      for (var j = 0; j < n; j++) {
        matrix[i].push(i === j ? 1 : 0);
        filled[i].push(i === j);
      }
    }

    judgments.forEach(function(judgment) {
      var a = index[judgment.alternative_a];
      var b = index[judgment.alternative_b];
      var value = Number(judgment.numeric_value);
      if (a === undefined || b === undefined || a === b || !(value > 0)) return;
      matrix[a][b] = value;
      matrix[b][a] = 1 / value;
      filled[a][b] = true;
      filled[b][a] = true;
    });

    var missing = [];
    for (var r = 0; r < n; r++) {
      for (var c = r + 1; c < n; c++) {
        if (!filled[r][c]) missing.push([altIds[r], altIds[c]]);
      }
    }
    return { matrix: matrix, missing: missing };
  }

  /**
   * Autovetor principal por iteração de potência (vetor normalizado para soma 1) e λmax.
   * A matriz é recíproca e positiva, então a iteração converge para o autovetor de Perron.
   */
  function principalEigen(matrix) {
    var n = matrix.length;
    var w = [];
    for (var i = 0; i < n; i++) w.push(1 / n);

    for (var iter = 0; iter < 1000; iter++) {
      var next = [];
      var total = 0;
      for (var r = 0; r < n; r++) {
        var sum = 0;
        for (var c = 0; c < n; c++) sum += matrix[r][c] * w[c];
        next.push(sum);
        total += sum;
      }
      var delta = 0;
      for (var k = 0; k < n; k++) {
        next[k] = next[k] / total;
        delta = Math.max(delta, Math.abs(next[k] - w[k]));
      }
      w = next;
      if (delta < 1e-12) break;
    }

    var lambdaSum = 0;
    for (var rr = 0; rr < n; rr++) {
      var aw = 0;
      for (var cc = 0; cc < n; cc++) aw += matrix[rr][cc] * w[cc];
      lambdaSum += aw / w[rr];
    }
    return { weights: w, lambdaMax: lambdaSum / n };
  }

  /** Índice (CI) e razão (CR) de consistência de Saaty. Matrizes 2×2 são sempre consistentes. */
  function consistency(n, lambdaMax) {
    if (n <= 2) return { index: 0, ratio: 0 };
    var ci = (lambdaMax - n) / (n - 1);
    var ri = RANDOM_INDEX[n - 1] || RANDOM_INDEX[RANDOM_INDEX.length - 1];
    return { index: ci, ratio: ci / ri };
  }

  /**
   * Pesos locais das alternativas para um critério, pelo autovetor principal da matriz de comparação.
   * Matriz incompleta não gera pesos: retorna { error, missing_pairs } para não mascarar julgamentos faltantes.
   * @param {Object} filters - { scenario_id, criterion_id }
   */
  function calculateWeights(filters) {
    var scenarioId = scenarioIdOf(filters);
    if (!filters.criterion_id) throw validationError('criterion_id obrigatório.');

    var altIds = DecisionAlternativeRepository.list({ scenario_id: scenarioId }).map(function(a) { return a.id; });
    if (altIds.length < 2) throw validationError('O cenário precisa de ao menos 2 alternativas.');

    var judgments = DecisionJudgmentRepository.list({ scenario_id: scenarioId, criterion_id: filters.criterion_id });
    var built = buildMatrix(altIds, judgments);
    if (built.missing.length) {
      return {
        scenario_id: scenarioId,
        criterion_id: filters.criterion_id,
        error: 'Matriz de comparação incompleta.',
        missing_pairs: built.missing.length,
        calculated_at: DateService.nowIso()
      };
    }

    var eigen = principalEigen(built.matrix);
    var cons = consistency(altIds.length, eigen.lambdaMax);
    var weights = {};
    altIds.forEach(function(id, i) { weights[id] = round(eigen.weights[i], 6); });

    return {
      scenario_id: scenarioId,
      criterion_id: filters.criterion_id,
      weights: weights,
      lambda_max: round(eigen.lambdaMax, 4),
      consistency_index: round(cons.index, 4),
      consistency_ratio: round(cons.ratio, 4),
      consistency_acceptable: cons.ratio < CONSISTENCY_LIMIT,
      calculated_at: DateService.nowIso()
    };
  }

  /**
   * Ranking das alternativas: soma dos pesos locais ponderada pelos pesos globais dos critérios ativos
   * (normalizados para somar 1). Falha se algum critério não tiver matriz completa, para não gerar ranking parcial.
   * @param {Object} filters - { scenario_id }
   */
  function rankAlternatives(filters) {
    var scenarioId = scenarioIdOf(filters);
    var criteria = DecisionCriteriaRepository.list({ scenario_id: scenarioId }).filter(function(c) { return isTrue(c.active); });
    if (!criteria.length) {
      var missingCriteria = new Error('Cenário sem critérios ativos.');
      missingCriteria.code = 'NOT_FOUND';
      throw missingCriteria;
    }
    var alternatives = DecisionAlternativeRepository.list({ scenario_id: scenarioId });
    var totalWeight = criteria.reduce(function(acc, c) { return acc + (Number(c.default_weight) || 0); }, 0);
    if (!(totalWeight > 0)) throw validationError('Os pesos dos critérios devem ser positivos.');

    var scores = {};
    alternatives.forEach(function(alt) { scores[alt.id] = 0; });
    var criterionWeights = {};
    var maxRatio = 0;

    criteria.forEach(function(crit) {
      var local = calculateWeights({ scenario_id: scenarioId, criterion_id: crit.id });
      if (local.error) {
        throw validationError('Critério "' + crit.name + '": ' + local.error + ' Pares sem julgamento: ' + local.missing_pairs + '.');
      }
      var globalWeight = (Number(crit.default_weight) || 0) / totalWeight;
      criterionWeights[crit.id] = round(globalWeight, 6);
      maxRatio = Math.max(maxRatio, local.consistency_ratio);
      alternatives.forEach(function(alt) {
        scores[alt.id] += globalWeight * (local.weights[alt.id] || 0);
      });
    });

    var ranking = alternatives.map(function(alt) {
      return { alternative_id: alt.id, name: alt.name, score: round(scores[alt.id], 6) };
    }).sort(function(a, b) { return b.score - a.score; });

    return {
      ranking: ranking,
      top_choice: ranking[0],
      consistency_ratio: round(maxRatio, 4),
      consistency_acceptable: maxRatio < CONSISTENCY_LIMIT,
      _criterionWeights: criterionWeights,
      _scenarioId: scenarioId
    };
  }

  /**
   * Calcula o ranking AHP e grava o resultado.
   * @param {Object} filters - { scenario_id }
   */
  function saveRanking(filters) {
    var ranked = rankAlternatives(filters);
    
    var result = DecisionResultRepository.create({
      scenario_id: ranked._scenarioId,
      method: 'AHP',
      weights_json: JsonService.stringify(ranked._criterionWeights),
      scores_json: JsonService.stringify(ranked.ranking),
      consistency_ratio: ranked.consistency_ratio,
      recommendation: ranked.top_choice.name,
      origem_dados: 'calculo_interno',
      proveniencia_json: ''
    });

    return {
      ranking: ranked.ranking,
      top_choice: ranked.top_choice,
      consistency_ratio: ranked.consistency_ratio,
      consistency_acceptable: ranked.consistency_acceptable,
      decision_result_id: result.id
    };
  }

  /**
   * Relatório comparativo: pesos locais de cada critério ativo. Critério com matriz incompleta vem com `error`.
   * @param {Object} filters - { scenario_id }
   */
  function compareAlternatives(filters) {
    var scenarioId = scenarioIdOf(filters);
    var criteria = DecisionCriteriaRepository.list({ scenario_id: scenarioId }).filter(function(c) { return isTrue(c.active); });
    var alternatives = DecisionAlternativeRepository.list({ scenario_id: scenarioId });

    var matrix = {};
    criteria.forEach(function(crit) {
      var local = calculateWeights({ scenario_id: scenarioId, criterion_id: crit.id });
      matrix[crit.id] = local.error ? { error: local.error, missing_pairs: local.missing_pairs } : local.weights;
    });

    return {
      criteria: criteria.map(function(c) { return { id: c.id, name: c.name }; }),
      alternatives: alternatives.map(function(a) { return { id: a.id, name: a.name }; }),
      matrix: matrix
    };
  }

  return {
    createHierarchy: createHierarchy,
    collectJudgments: collectJudgments,
    calculateWeights: calculateWeights,
    rankAlternatives: rankAlternatives,
    saveRanking: saveRanking,
    compareAlternatives: compareAlternatives
  };
})();

function componentContract_AhpDecisionService() {
  return {
    file: 'AhpDecisionService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via repositories'
  };
}
