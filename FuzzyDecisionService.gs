/**
 * @file FuzzyDecisionService.gs
 * @description Lógica fuzzy para decisões com imprecisão: conjuntos fuzzy, implicações, defuzzificação.
 * @responsibilities defineFuzzySet(), evaluateRules(), defuzzify(), fuzzyScore().
 * @integrations AhpDecisionService, RecommendationService.
 * @data Variáveis fuzzy (ex: "solo_fértil", "risco_fogo_alto") e regras (ex: IF solo_pobre AND clima_seco THEN necessária_irrigação).
 * @security Sem sensibilidade; recomendações derivadas de lógica transparente.
 * @extension Integrar com especialistas para ajuste de funções de pertinência.
 *
 * Lógica fuzzy captura imprecisão natural em julgamentos:
 * - "pH bom" não é exato 6.5, mas próximo (função triangular)
 * - "risco alto" depende de múltiplos fatores com pesos
 * - Saídas crisp (decisão binária) são derivadas por defuzzificação (centroide)
 */

var FuzzyDecisionService = (function() {

  function numberOr(value, fallback) {
    var n = parseFloat(value);
    return isNaN(n) ? fallback : n;
  }

  /**
   * Define um conjunto fuzzy triangular para uma variável.
   * @param {Object} params - { name, min, modal, max, description }
   * @returns {Object} Conjunto fuzzy definido
   */
  function defineFuzzySet(params) {
    if (!params.name || params.min === undefined || params.modal === undefined || params.max === undefined) {
      throw new Error('name, min, modal, max obrigatórios.');
    }

    return {
      name: params.name,
      type: 'triangular',
      min: params.min,
      modal: params.modal,
      max: params.max,
      description: params.description || '',
      membership_function: 'triangular'
    };
  }

  /**
   * Calcula grau de pertinência (membership) de um valor em um conjunto fuzzy triangular.
   * @param {number} value - Valor a avaliar
   * @param {Object} fuzzySet - Conjunto fuzzy { min, modal, max }
   * @returns {number} Grau de pertinência (0-1)
   */
  function membership(value, fuzzySet) {
    if (value <= fuzzySet.min || value >= fuzzySet.max) return 0;
    if (value === fuzzySet.modal) return 1;
    if (value < fuzzySet.modal) {
      return (value - fuzzySet.min) / (fuzzySet.modal - fuzzySet.min);
    } else {
      return (fuzzySet.max - value) / (fuzzySet.max - fuzzySet.modal);
    }
  }

  /**
   * Avalia regras fuzzy: IF (antecedentes) THEN (consequentes).
   * @param {Array} rules - Regras { antecedents: [{variable, fuzzySet, value}], consequent: {variable, output} }
   * @returns {Array} Graus de ativação das regras
   */
  function evaluateRules(rules) {
    var activations = [];

    rules.forEach(function(rule, idx) {
      // AND: mínimo dos graus de pertinência dos antecedentes
      var strength = 1;
      rule.antecedents.forEach(function(ant) {
        var mem = membership(ant.value, ant.fuzzySet);
        strength = Math.min(strength, mem);
      });

      activations.push({
        rule_index: idx,
        rule_description: rule.description || '',
        activation_strength: strength,
        consequent: rule.consequent
      });
    });

    return activations;
  }

  /**
   * Defuzzificação: converte saídas fuzzy em valor crisp (centroide).
   * @param {Array} activations - Ativações das regras
   * @param {Object} outputRange - { min, max } intervalo de saída
   * @returns {number} Valor crisp (0-1 ou conforme outputRange)
   */
  function defuzzify(activations, outputRange) {
    outputRange = outputRange || { min: 0, max: 1 };

    // Calcula centroide ponderado
    var numerator = 0;
    var denominator = 0;

    activations.forEach(function(act) {
      if (act.activation_strength > 0) {
        // 0 é uma saída válida ("sem ação"); só usa 0.5 quando a regra não informa o valor
        var consequentValue = typeof act.consequent.output_value === 'number' ? act.consequent.output_value : 0.5;
        numerator += act.activation_strength * consequentValue;
        denominator += act.activation_strength;
      }
    });

    if (denominator === 0) return outputRange.min;

    var crisp = numerator / denominator;
    // Mapeia para outputRange
    return outputRange.min + crisp * (outputRange.max - outputRange.min);
  }

  /**
   * Calcula escore fuzzy de recomendação (ex: "força da recomendação de calagem").
   * @param {Object} soilData - Dados de solo
   * @param {Object} climateData - Dados climáticos
   * @returns {Object} Escores fuzzy para cada ação recomendada
   */
  function fuzzyScore(soilData, climateData) {
    // Define conjuntos fuzzy para pH
    var phLow = defineFuzzySet({ name: 'pH_baixo', min: 4.5, modal: 5.5, max: 6.5, description: 'pH ácido' });
    var phNeutral = defineFuzzySet({ name: 'pH_neutro', min: 6.0, modal: 7.0, max: 8.0, description: 'pH adequado' });
    var phHigh = defineFuzzySet({ name: 'pH_alto', min: 7.5, modal: 8.5, max: 9.0, description: 'pH alcalino' });

    // Define conjuntos fuzzy para MOS (matéria orgânica em %)
    var mosLow = defineFuzzySet({ name: 'MOS_baixa', min: 0, modal: 1.5, max: 2.5 });
    var mosMedium = defineFuzzySet({ name: 'MOS_media', min: 2.0, modal: 3.5, max: 5.0 });
    var mosHigh = defineFuzzySet({ name: 'MOS_alta', min: 4.5, modal: 6.0, max: 8.0 });

    // Define conjuntos fuzzy para temperatura
    var tempLow = defineFuzzySet({ name: 'temp_fria', min: 10, modal: 15, max: 20 });
    var tempIdeal = defineFuzzySet({ name: 'temp_ideal', min: 18, modal: 25, max: 32 });
    var tempHigh = defineFuzzySet({ name: 'temp_quente', min: 30, modal: 35, max: 40 });

    // Só usa o valor padrão quando o dado não existe: 0 é um valor válido (ex.: matéria orgânica 0%)
    var ph = numberOr(soilData.pH, 6.5);
    var mos = numberOr(soilData.organic_matter_percent, 3);
    var temp = numberOr(climateData.temperature_celsius, 25);

    // Regras para "recomendar calagem"
    var limeRules = [
      {
        description: 'Se pH baixo ENTÃO calagem forte',
        antecedents: [{ fuzzySet: phLow, value: ph }],
        consequent: { output_value: 0.8 }
      },
      {
        description: 'Se pH baixo E MOS baixa ENTÃO calagem moderada',
        antecedents: [{ fuzzySet: phLow, value: ph }, { fuzzySet: mosLow, value: mos }],
        consequent: { output_value: 0.6 }
      },
      {
        description: 'Se pH neutro ENTÃO sem calagem',
        antecedents: [{ fuzzySet: phNeutral, value: ph }],
        consequent: { output_value: 0.1 }
      }
    ];

    var limeActivations = evaluateRules(limeRules);
    var limeScore = defuzzify(limeActivations, { min: 0, max: 1 });

    // Regras para "aumentar MOS"
    var mosRules = [
      {
        description: 'Se MOS baixa ENTÃO aumentar MOS forte',
        antecedents: [{ fuzzySet: mosLow, value: mos }],
        consequent: { output_value: 0.9 }
      },
      {
        description: 'Se MOS média ENTÃO manutenção',
        antecedents: [{ fuzzySet: mosMedium, value: mos }],
        consequent: { output_value: 0.3 }
      },
      {
        description: 'Se MOS alta ENTÃO sem ação',
        antecedents: [{ fuzzySet: mosHigh, value: mos }],
        consequent: { output_value: 0.0 }
      }
    ];

    var mosActivations = evaluateRules(mosRules);
    var mosScore = defuzzify(mosActivations, { min: 0, max: 1 });

    // Regras para "necessária irrigação"
    var irrigRules = [
      {
        description: 'Se temperatura alta ENTÃO irrigação forte',
        antecedents: [{ fuzzySet: tempHigh, value: temp }],
        consequent: { output_value: 0.85 }
      },
      {
        description: 'Se temperatura ideal ENTÃO irrigação moderada',
        antecedents: [{ fuzzySet: tempIdeal, value: temp }],
        consequent: { output_value: 0.2 }
      }
    ];

    var irrigActivations = evaluateRules(irrigRules);
    var irrigScore = defuzzify(irrigActivations, { min: 0, max: 1 });

    return {
      recommend_liming: { score: limeScore.toFixed(3), confidence: (Math.min(1, limeScore + 0.1)).toFixed(3) },
      recommend_mos_increase: { score: mosScore.toFixed(3), confidence: (Math.min(1, mosScore + 0.1)).toFixed(3) },
      recommend_irrigation: { score: irrigScore.toFixed(3), confidence: (Math.min(1, irrigScore + 0.1)).toFixed(3) },
      evaluated_at: DateService.nowIso()
    };
  }

  /**
   * Integra AHP (pesos de critérios) com Fuzzy (imprecisão nos valores).
   * @param {Object} payload - { hierarchy_id, soilData, climateData }
   * @returns {Object} Pontuação fuzzy-AHP integrada
   */
  function fuzzyAhpIntegration(payload) {
    var fuzzyScores = fuzzyScore(payload.soilData || {}, payload.climateData || {});
    var ahpRanking = AhpDecisionService.rankAlternatives({ hierarchy_id: payload.hierarchy_id });

    // Combina: AHP fornece ranking de alternativas, Fuzzy fornece força das recomendações
    var integrated = {
      hierarchy_id: payload.hierarchy_id,
      fuzzy_recommendation_scores: fuzzyScores,
      ahp_ranking: ahpRanking.ranking,
      top_choice: ahpRanking.top_choice,
      confidence_fuzzy_ahp: (0.5 + 0.5 * (fuzzyScores.recommend_mos_increase.score / 1)).toFixed(3),
      integrated_at: DateService.nowIso()
    };

    return integrated;
  }

  return {
    defineFuzzySet: defineFuzzySet,
    membership: membership,
    evaluateRules: evaluateRules,
    defuzzify: defuzzify,
    fuzzyScore: fuzzyScore,
    fuzzyAhpIntegration: fuzzyAhpIntegration
  };
})();

function componentContract_FuzzyDecisionService() {
  return {
    file: 'FuzzyDecisionService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Cálculos em memória; resultados opcionalmente persistidos'
  };
}
