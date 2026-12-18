/**
 * @file RecommendationService.gs
 * @description Gerador de recomendações baseado em dados: solo, clima, fauna, produção.
 * @responsibilities generateRecommendations(), prioritizeIssues().
 * @integrations SoilQualityIndexService, EnvironmentalMonitoringService, AnimalEcologyService, FireEventService.
 * @data Recomendações em 5 pilares: fertilidade, manejo, diversidade, risco fogo, produção.
 * @security Sem sensibilidade; recomendações derivadas publicamente.
 * @extension Integrar com especialistas para refinamento de regras.
 *
 * Lógica de recomendação segue diagnóstico:
 * - pH baixo → calagem recomendada
 * - MOS baixa → aumento de matéria orgânica
 * - Pouca diversidade → aumento de SAF
 * - Risco fogo alto → práticas de mitigação
 * - Produção baixa → investigação de gargalos
 */

var RecommendationService = (function() {

  /**
   * Gera recomendações consolidadas para uma propriedade.
   * @param {Object} filters - { property_id }
   * @returns {Object} { soil_recommendations, climate_recommendations, ecology_recommendations, production_recommendations, fire_recommendations }
   */
  function generateRecommendations(filters) {
    filters = filters || {};

    var recs = {
      property_id: filters.property_id,
      soil_recommendations: generateSoilRecommendations(filters),
      climate_recommendations: generateClimateRecommendations(filters),
      ecology_recommendations: generateEcologyRecommendations(filters),
      production_recommendations: generateProductionRecommendations(filters),
      fire_recommendations: generateFireRecommendations(filters),
      generated_at: DateService.nowIso()
    };

    CATEGORIAS.forEach(function(categoria) {
      recs[categoria] = recs[categoria].map(function(rec) { return comBlocos_(rec, categoria); });
    });

    return recs;
  }

  var CATEGORIAS = ['soil_recommendations', 'climate_recommendations', 'ecology_recommendations', 'production_recommendations', 'fire_recommendations'];

  var FONTE_SOLO = 'Mediana das análises do escopo (IQS integrado)';

  /** O que pode mudar a decisão, por categoria (bloco 3): condição e o efeito que ela tem sobre a recomendação. */
  var PODE_MUDAR = {
    soil_recommendations: [
      { condicao: 'Umidade do solo e profundidade de incorporação do corretivo', efeito: 'Altera o efeito esperado do corretivo e o melhor momento de aplicar.' },
      { condicao: 'Variação da análise entre pontos do talhão', efeito: 'Pode exigir nova amostragem ou manejo por zona.' }
    ],
    climate_recommendations: [{ condicao: 'Previsão de chuva e temperatura das próximas semanas', efeito: 'Antecipa ou adia a irrigação e o sombreamento.' }],
    ecology_recommendations: [{ condicao: 'Mudança de uso da terra no entorno', efeito: 'Altera o nível de ameaça à fauna.' }],
    production_recommendations: [{ condicao: 'Época de plantio e clima do ano', efeito: 'Explica parte da variação de produtividade: nem toda queda indica problema de manejo.' }],
    fire_recommendations: [{ condicao: 'Umidade, vento e declividade no dia do manejo', efeito: 'Muda a segurança e a escolha da técnica.' }]
  };

  /**
   * Explicação em 4 blocos (contrato em RecommendationContract). O gatilho e os valores vêm da própria recomendação
   * (rec.evidencias, com número e unidade separados); o sustento é "proposta operacional" quando não há fonte
   * verificada, e o prazo de acompanhamento nunca é apresentado como constante científica. Os campos auxiliares
   * (evidencias, sustento, pode_mudar) são consumidos aqui e não saem na resposta.
   */
  function comBlocos_(rec, categoria) {
    var gatilho = rec.issue || rec.action || categoria;
    var porQue = Array.isArray(rec.evidencias) && rec.evidencias.length
      ? rec.evidencias
      : [RecommendationContract.evidencia('Gatilho da regra', gatilho, null, 'informado', 'Regra do projeto')];
    var sustento = Array.isArray(rec.sustento) && rec.sustento.length
      ? rec.sustento
      : [RecommendationContract.sustento('Regra de manejo do projeto para este gatilho; ainda sem fonte científica registrada. Validar em campo.', 'proposta_operacional', null)];
    var saida = Object.assign({}, rec);
    delete saida.evidencias;
    delete saida.sustento;
    delete saida.pode_mudar;
    saida.blocos = {
      por_que: porQue,
      o_que_sustenta: sustento,
      o_que_pode_mudar: rec.pode_mudar || PODE_MUDAR[categoria] || [RecommendationContract.condicao('Confirmação em visita de campo', 'Pode alterar ou cancelar a ação antes de executá-la.')],
      como_acompanhar: [RecommendationContract.acompanhar('Reavaliar: ' + gatilho, rec.metodo_acompanhar || 'Nova observação ou análise no mesmo ponto de coleta', rec.timeline_days || 90,
        'Resultado fora do esperado na reavaliação', 'proposta_operacional', null)]
    };
    delete saida.metodo_acompanhar;
    return saida;
  }

  /**
   * P5.4.1: Recomendações de fertilidade e manejo de solo
   */
  function generateSoilRecommendations(filters) {
    var analysis = SoilQualityIndexService.integratedIndex(filters);
    var recs = [];

    // Sem análise no escopo não há diagnóstico: a recomendação diz isso, e não sugere "solo baixo" (T4.10).
    if (analysis && analysis.classification === 'sem_dados') {
      recs.push({
        issue: 'Sem diagnóstico de solo',
        severity: 'none',
        evidencias: [RecommendationContract.ausente('Análise química do escopo', FONTE_SOLO)],
        action: 'Registre amostras e análises químicas do talhão para gerar recomendações de solo.'
      });
      return recs;
    }

    if (analysis && analysis.chemical_indicators) {
      var chem = analysis.chemical_indicators;

      // Zero medido é medida (MO = 0, K = 0): só null é ausência. Por isso nada de checagem por "truthy".
      var ph = SoilReferenceService.numero(chem.pH);
      var mo = SoilReferenceService.numero(chem.organic_matter_percent);
      var potassio = SoilReferenceService.numero(chem.potassium_exchangeable_ppm);

      // pH
      if (ph !== null && ph < 5.0) {
        recs.push({
          issue: 'pH ácido detectado',
          severity: 'high',
          evidencias: [RecommendationContract.evidencia('pH', ph, 'adimensional', 'medido', FONTE_SOLO)],
          current_value: chem.pH,
          action: 'Aumente pH com calagem (calcário: 2-4 ton/ha)',
          timeline_days: 90,
          cost_level: 'medium'
        });
      } else if (ph !== null && ph > 7.5) {
        recs.push({
          issue: 'pH alcalino',
          severity: 'medium',
          evidencias: [RecommendationContract.evidencia('pH', ph, 'adimensional', 'medido', FONTE_SOLO)],
          current_value: chem.pH,
          action: 'Monitore e adicione matéria orgânica para abaixar pH',
          timeline_days: 180
        });
      }

      // Matéria Orgânica
      if (mo !== null && mo < 2.5) {
        recs.push({
          issue: 'Matéria orgânica baixa',
          severity: 'high',
          evidencias: [RecommendationContract.evidencia('Matéria orgânica', mo, '%', 'medido', FONTE_SOLO)],
          current_value: chem.organic_matter_percent + '%',
          action: 'Aumente MOS com compostagem, adubação verde, cobertura permanente',
          timeline_days: 180,
          cost_level: 'low'
        });
      }

      // Fósforo: a classe depende da argila (D-08). Sem argila não há diagnóstico de P, e a recomendação diz isso.
      if (chem.phosphorus_class === 'sem_referencia_textural') {
        recs.push({
          issue: 'Fósforo sem referência textural',
          severity: 'none',
          evidencias: [RecommendationContract.evidencia('Fósforo disponível', SoilReferenceService.numero(chem.phosphorus_available_ppm), 'mg/dm³', 'medido', FONTE_SOLO), RecommendationContract.ausente('Argila', FONTE_SOLO)],
          current_value: chem.phosphorus_available_ppm + ' mg/dm³',
          action: 'Registre a análise física (argila) da amostra para interpretar o fósforo.',
          timeline_days: 30
        });
      } else if (chem.phosphorus_class === 'sem_referencia_extrator') {
        recs.push({
          issue: 'Fósforo sem tabela de referência para o extrator',
          severity: 'none',
          evidencias: [RecommendationContract.evidencia('Fósforo disponível', SoilReferenceService.numero(chem.phosphorus_available_ppm), 'mg/dm³', 'medido', FONTE_SOLO), RecommendationContract.evidencia('Extrator', chem.phosphorus_extrator || null, null, chem.phosphorus_extrator ? 'informado' : 'ausente', FONTE_SOLO)],
          current_value: chem.phosphorus_available_ppm + ' mg/dm³',
          action: 'Informe se o fósforo foi extraído por Mehlich-1 ou por resina; só esses dois extratores têm tabela de interpretação.',
          timeline_days: 30
        });
      } else if (chem.phosphorus_class === 'muito baixo' || chem.phosphorus_class === 'baixo') {
        // Só uma referência validada na fonte sustenta a recomendação de fosfatagem; sem isso ela é apenas um aviso.
        var pProvisorio = chem.phosphorus_ref_status !== 'validada';
        recs.push({
          issue: (pProvisorio ? 'Referência de P provisória: fósforo disponível ' : 'Fósforo disponível ') + chem.phosphorus_class + ' para a classe textural',
          severity: pProvisorio ? 'low' : 'medium',
          evidencias: [
            RecommendationContract.evidencia('Fósforo disponível', SoilReferenceService.numero(chem.phosphorus_available_ppm), 'mg/dm³', 'medido', FONTE_SOLO),
            RecommendationContract.evidencia('Argila', SoilReferenceService.numero(chem.clay_pct), '%', 'medido', FONTE_SOLO),
            RecommendationContract.evidencia('Extrator', chem.phosphorus_extrator || null, null, chem.phosphorus_extrator ? 'informado' : 'ausente', FONTE_SOLO)
          ],
          sustento: [pProvisorio
            ? RecommendationContract.sustento('A faixa de referência de fósforo usada ainda não está validada na fonte: a ação é só um aviso.', 'proposta_operacional', null)
            : RecommendationContract.sustento('Classe de P por teor de argila e extrator, na camada de 0 a 20 cm, da Tabela 1 da Circular Técnica 33 da Embrapa Cerrados (culturas anuais no Cerrado). Não vale para outros extratores nem para outras regiões.', 'orientacao_tecnica', 'EMBRAPA_CT33_2016')],
          pode_mudar: [
            RecommendationContract.condicao('Extrator e profundidade da amostra diferentes de Mehlich-1 e 0 a 20 cm', 'A classe de P muda ou deixa de ter referência.'),
            RecommendationContract.condicao('Teor de argila medido em outra camada ou ponto', 'Muda a linha da tabela e, com ela, a classe de P.')
          ],
          current_value: chem.phosphorus_available_ppm + ' mg/dm³ (argila ' + chem.clay_pct + '%)',
          action: pProvisorio
            ? 'Confirme a faixa de referência de fósforo na fonte antes de aplicar fosfato; a tabela usada ainda não foi validada.'
            : 'Aplique fosfato natural ou composto com osso',
          timeline_days: 60,
          cost_level: 'medium'
        });
      }

      // Potássio
      if (potassio !== null && potassio < 40) {
        recs.push({
          issue: 'Potássio baixo',
          severity: 'medium',
          evidencias: [RecommendationContract.evidencia('Potássio trocável', potassio, 'mg/dm³', 'medido', FONTE_SOLO)],
          current_value: chem.potassium_exchangeable_ppm + ' ppm',
          action: 'Aplique potássio (cinza de madeira, feldspato, biofertilizante)',
          timeline_days: 60,
          cost_level: 'low'
        });
      }

      // Alumínio tóxico: pela saturação por alumínio (m%), não por mg/dm³ (D-10). Limite de referência: m% > 30.
      if (chem.aluminum_saturation_percent !== null && chem.aluminum_saturation_percent !== undefined && chem.aluminum_saturation_percent > 30) {
        recs.push({
          issue: 'Alumínio tóxico elevado (m% acima de 30)',
          severity: 'high',
          evidencias: [
            RecommendationContract.evidencia('Saturação por alumínio (m%)', chem.aluminum_saturation_percent, '%', 'medido', FONTE_SOLO),
            RecommendationContract.evidencia('Alumínio trocável', SoilReferenceService.numero(chem.aluminum_exchangeable_ppm), 'mg/dm³', 'medido', FONTE_SOLO)
          ],
          current_value: 'm% ' + chem.aluminum_saturation_percent + ' (Al ' + chem.aluminum_exchangeable_ppm + ' mg/dm³)',
          action: 'Calcário imediato + matéria orgânica',
          timeline_days: 30,
          cost_level: 'medium'
        });
      }
    }

    // Se não há alertas
    if (recs.length === 0 && analysis && analysis.integrated_index) {
      var idx = parseFloat(analysis.integrated_index);
      if (idx > 70) {
        recs.push({
          issue: 'Saúde do solo excelente',
          severity: 'none',
          evidencias: [RecommendationContract.evidencia('Índice integrado do solo', idx, 'pontos (0 a 100)', 'medido', FONTE_SOLO)],
          action: 'Mantenha práticas de rotação e cobertura'
        });
      } else if (idx > 50) {
        recs.push({
          issue: 'Saúde do solo adequada',
          severity: 'none',
          evidencias: [RecommendationContract.evidencia('Índice integrado do solo', idx, 'pontos (0 a 100)', 'medido', FONTE_SOLO)],
          action: 'Continue monitoramento e manejo atual'
        });
      }
    }

    return recs;
  }

  /**
   * P5.4.2: Recomendações climáticas
   */
  function generateClimateRecommendations(filters) {
    var analysis = EnvironmentalMonitoringService.timeSeriesAnalysis(filters);
    var anomalies = EnvironmentalMonitoringService.anomalyDetection(filters);
    var recs = [];

    if (anomalies.anomaly_count > 0) {
      anomalies.anomalies.forEach(function(anom) {
        if (anom.parameter === 'temperature_celsius' && parseFloat(anom.value) > 35) {
          recs.push({
            issue: 'Temperatura excessiva',
            severity: 'high',
            evidencias: [RecommendationContract.evidencia('Temperatura', parseFloat(anom.value), '°C', 'medido', 'Monitoramento ambiental')],
            current_value: anom.value + '°C',
            action: 'Aumente sombreamento com árvores. Irrigue em períodos críticos.',
            timeline_days: 30
          });
        } else if (anom.parameter === 'humidity_percent' && parseFloat(anom.value) < 20) {
          recs.push({
            issue: 'Umidade muito baixa (seca)',
            severity: 'high',
            evidencias: [RecommendationContract.evidencia('Umidade relativa', parseFloat(anom.value), '%', 'medido', 'Monitoramento ambiental')],
            current_value: anom.value + '%',
            action: 'Irrigue, mulche, aumente cobertura vegetal',
            timeline_days: 7
          });
        } else if (anom.parameter === 'humidity_percent' && parseFloat(anom.value) > 90) {
          recs.push({
            issue: 'Umidade excessiva',
            severity: 'medium',
            evidencias: [RecommendationContract.evidencia('Umidade relativa', parseFloat(anom.value), '%', 'medido', 'Monitoramento ambiental')],
            current_value: anom.value + '%',
            action: 'Melhore drenagem, aumente aceiros'
          });
        }
      });
    }

    if (recs.length === 0) {
      recs.push({
        issue: 'Clima dentro dos limites normais',
        severity: 'none',
        evidencias: [RecommendationContract.evidencia('Anomalias detectadas', Number(anomalies.anomaly_count) || 0, 'ocorrências', 'medido', 'Monitoramento ambiental')],
        action: 'Continue monitoramento regular'
      });
    }

    return recs;
  }

  /**
   * P5.4.3: Recomendações de biodiversidade
   */
  function generateEcologyRecommendations(filters) {
    var threat = AnimalEcologyService.threatAssessment(filters);
    return threat.recommendations.map(function(rec) {
      return {
        action: rec,
        severity: threat.overall_assessment === 'healthy' ? 'none' : 'medium',
        evidencias: [RecommendationContract.evidencia('Avaliação geral de ameaças à fauna', threat.overall_assessment || null, null, threat.overall_assessment ? 'medido' : 'ausente', 'AnimalEcologyService')]
      };
    });
  }

  /**
   * P5.4.4: Recomendações de produção
   */
  function generateProductionRecommendations(filters) {
    var harvests = HarvestRecordRepository.list(filters || {});
    var recs = [];

    if (!harvests || harvests.length === 0) {
      recs.push({
        issue: 'Sem registros de colheita',
        severity: 'medium',
        evidencias: [RecommendationContract.evidencia('Registros de colheita', 0, 'registros', 'medido', 'HarvestRecords')],
        action: 'Registre colheitas para análise de produtividade'
      });
    } else {
      // Análise por cultivo
      var cropYields = {};
      harvests.forEach(function(h) {
        var cid = h.crop_id || 'unknown';
        cropYields[cid] = cropYields[cid] || [];
        cropYields[cid].push(parseInt(h.quantity) || 0);
      });

      for (var cid in cropYields) {
        var yields = cropYields[cid];
        var avgYield = yields.reduce(function(a, b) { return a + b; }, 0) / yields.length;
        
        if (avgYield < 100) {
          recs.push({
            issue: 'Produtividade baixa: ' + cid,
            severity: 'medium',
            evidencias: [RecommendationContract.evidencia('Produtividade média (quantidade registrada)', Number(avgYield.toFixed(0)), null, 'medido', 'HarvestRecords')],
            average_yield: avgYield.toFixed(0),
            action: 'Investigue: fertilidade, irrigação, pragas, época de colheita'
          });
        }
      }
    }

    return recs;
  }

  /**
   * P5.4.5: Recomendações de risco de fogo
   */
  function generateFireRecommendations(filters) {
    var alert = FireEventService.alertLevel(filters);
    var recs = alert.recommendations.map(function(r) {
      return {
        action: r,
        severity: alert.alert_level,
        evidencias: [RecommendationContract.evidencia('Nível de alerta de fogo', alert.alert_level || null, null, alert.alert_level ? 'medido' : 'ausente', 'FireEventService')]
      };
    });
    return recs;
  }

  /**
   * Prioriza problemas por severidade e impacto.
   * @param {Object} allRecs - Recomendações consolidadas
   * @returns {Array} Recomendações ordenadas por prioridade
   */
  function prioritizeIssues(allRecs) {
    // Pesos de severidade: proposta operacional do projeto, sem fonte científica; servem só para ordenar a lista.
    var priority = { critical: 4, high: 3, medium: 2, low: 1, none: 0 };
    var flat = [];

    ['soil_recommendations', 'climate_recommendations', 'ecology_recommendations', 'production_recommendations', 'fire_recommendations'].forEach(function(key) {
      if (allRecs[key]) {
        allRecs[key].forEach(function(rec) {
          flat.push({
            category: key.replace('_recommendations', ''),
            priority: priority[rec.severity] || 0,
            ...rec
          });
        });
      }
    });

    flat.sort(function(a, b) { return b.priority - a.priority; });
    return flat;
  }

  return {
    generateRecommendations: generateRecommendations,
    prioritizeIssues: prioritizeIssues
  };
})();

function componentContract_RecommendationService() {
  return {
    file: 'RecommendationService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway (somente leitura)'
  };
}
