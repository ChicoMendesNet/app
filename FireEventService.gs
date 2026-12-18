/**
 * @file FireEventService.gs
 * @description Análise de risco de fogo: detecção, histórico, previsão de perigo.
 * @responsibilities recordEvent(), riskAnalysis(), historicalTrend(), alertLevel().
 * @integrations QueryService (gravação), PlotRepository (talhão e propriedade), FireEventRepository, EnvironmentalMonitoringRepository, PropertyRepository.
 * @data Eventos de fogo com data, coordenadas, severidade, combate.
 * @security Sem sensibilidade; dados regionais públicos.
 * @extension Integrar com serviços de previsão meteorológica externa.
 *
 * Referência: Índice de Perigo de Fogo (IDF) INPE, Sistema Nacional de Proteção da Mata Atlântica (SNPMA).
 */

var FireEventService = (function() {

  /**
   * Registra um evento de fogo com localização, data, severidade e ações de combate.
   * @param {Object} payload - { property_id, latitude, longitude, date_time, area_hectares, severity, cause, response_time_minutes, extinguished_date_time, notes }
   * @returns {Object} Evento registrado
   */
  function recordEvent(payload) {
    if (!payload.plot_id || !payload.event_date) {
      throw ValidationService.error('plot_id e event_date obrigatórios.');
    }
    // D-29: a gravação passa pelo QueryService.create (escopo, dono, auditoria e regrasDeEscrita, que fixa a propriedade).
    return QueryService.create('fire_events', {
      plot_id: payload.plot_id,
      property_id: payload.property_id || '',
      latitude: payload.latitude,
      longitude: payload.longitude,
      event_date: payload.event_date,
      event_type: payload.event_type || 'unspecified',
      area_ha: payload.area_ha || 0,
      severity: payload.severity || 'low', // low, medium, high, critical
      cause: payload.cause || 'unknown', // accidental, natural, intentional, unknown
      response_time_minutes: payload.response_time_minutes,
      duration_min: payload.extinguished_date_time
        ? Math.round((new Date(payload.extinguished_date_time) - new Date(payload.event_date)) / 60000)
        : '',
      controlled: payload.controlled,
      authorization_ref: payload.authorization_ref || '',
      authorization_checked_by: payload.authorization_checked_by || '',
      authorization_valid_until: payload.authorization_valid_until || '',
      notes: payload.notes || ''
    });
  }

  /**
   * Regra de escrita do evento de fogo (D-29, D-30). O QueryService.create/update a chama, então vale tanto para o
   * endpoint dedicado quanto para o CRUD genérico. Com talhão, a propriedade é a do talhão (outra é VALIDATION); sem
   * talhão, a propriedade informada precisa existir e estar no escopo de quem grava, porque riskAnalysis e alertLevel
   * filtram por ela.
   * @param {Object} data - campos já sanitizados a gravar (recebe property_id)
   * @param {Object} [antes] - registro atual, na alteração; null na criação
   * @param {Object} sessao - usuário da sessão
   */
  function regrasDeEscrita(data, antes, sessao) {
    var registro = Object.assign({}, antes || {}, data);
    if (!registro.event_date) throw ValidationService.error('event_date obrigatório.');
    if (registro.plot_id) {
      var talhao = PlotRepository.getById(registro.plot_id);
      if (!talhao) throw ValidationService.error('Talhão inexistente.');
      var propriedadeDoTalhao = String(talhao.property_id || '');
      if (registro.property_id && String(registro.property_id) !== propriedadeDoTalhao) {
        throw ValidationService.error('A propriedade informada não é a do talhão.');
      }
      data.property_id = propriedadeDoTalhao;
    } else if (registro.property_id) {
      var propriedade = PropertyRepository.getById(registro.property_id);
      if (!propriedade) throw ValidationService.error('Propriedade inexistente: ' + registro.property_id);
      ScopeService.assertScope('properties', propriedade, sessao);
    }

    // CP-03 L11: Validação de fogo controlado/autorizado
    if (registro.controlled === true || registro.controlled === 'true') {
      if (registro.authorization_ref && !registro.authorization_ref.trim()) {
        throw ValidationService.error('Fogo controlado com authorization_ref exige referência válida.');
      }
      // Se authorization_valid_until está preenchido mas vencido (> 3 anos ou data passada), aviso mas permite
      if (registro.authorization_valid_until) {
        var validUntil = new Date(registro.authorization_valid_until);
        var hoje = new Date();
        var tresAnosAtras = new Date();
        tresAnosAtras.setFullYear(hoje.getFullYear() - 3);
        
        if (validUntil < tresAnosAtras || validUntil < hoje) {
          Logger.log('AVISO: authorization_valid_until vencida ou > 3 anos: ' + registro.authorization_valid_until);
        }
      }
    }
  }

  /**
   * Análise de risco regional baseada em dados históricos e condições atuais.
   * @param {Object} filters - { property_id, last_days }
   * @returns {Object} { risk_score, trend, recent_events, recommendations }
   */
  function riskAnalysis(filters) {
    filters = filters || {};
    var dayWindow = filters.last_days || 30;
    var cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - dayWindow);

    var events = FireEventRepository.list(SchemaService.columnFilters('FireEvents', filters));
    var recentEvents = (events || []).filter(function(e) {
      return new Date(e.event_date) >= cutoffDate;
    });

    var eventCount = recentEvents.length;
    var totalArea = recentEvents.reduce(function(sum, e) { return sum + (parseFloat(e.area_ha) || 0); }, 0);
    var avgSeverity = recentEvents.length > 0
      ? recentEvents.reduce(function(sum, e) { 
          var sev = FireImpactService.severityLevel(e.severity) || 1; // escala única em FireImpactService
          return sum + sev;
        }, 0) / recentEvents.length
      : 0;

    // Risk score: 0-100
    var riskScore = Math.min(100, (eventCount * 10) + (totalArea * 2) + (avgSeverity * 15));

    var trend = 'stable';
    if (eventCount > 5) trend = 'increasing';
    if (eventCount === 0) trend = 'decreasing';

    return {
      risk_score: riskScore,
      risk_level: riskScore > 70 ? 'critical' : riskScore > 50 ? 'high' : riskScore > 25 ? 'medium' : 'low',
      trend: trend,
      recent_event_count: eventCount,
      affected_area_hectares: totalArea,
      average_severity: avgSeverity.toFixed(1),
      recommendations: recommendationsForRisk(riskScore),
      analysis_period_days: dayWindow,
      analyzed_at: DateService.nowIso()
    };
  }

  /**
   * Tendência histórica de eventos de fogo (últimos 12 meses).
   * @param {Object} filters - { property_id }
   * @returns {Array} Eventos por mês
   */
  function historicalTrend(filters) {
    var allEvents = FireEventRepository.list(SchemaService.columnFilters('FireEvents', filters || {}));
    var monthData = {};

    for (var m = 0; m < 12; m++) {
      var monthKey = (m + 1).toString().padStart(2, '0');
      monthData[monthKey] = { count: 0, area: 0, avg_severity: 0 };
    }

    (allEvents || []).forEach(function(e) {
      if (e.event_date) {
        var month = new Date(e.event_date).getMonth() + 1;
        var monthKey = month.toString().padStart(2, '0');
        if (monthData[monthKey]) {
          monthData[monthKey].count += 1;
          monthData[monthKey].area += parseFloat(e.area_ha) || 0;
          monthData[monthKey].severity = e.severity;
        }
      }
    });

    var result = [];
    for (var key in monthData) {
      result.push({ month: key, ...monthData[key] });
    }
    return result;
  }

  /**
   * Nível de alerta de fogo baseado em risco + condições climáticas atuais.
   * @param {Object} filters - { property_id }
   * @returns {Object} { alert_level, conditions, recommendations }
   */
  function alertLevel(filters) {
    var risk = riskAnalysis(filters);
    
    // Verifica condições climáticas (temperatura, umidade) se disponível
    var latestEnv = EnvironmentalMonitoringService.latestObservation(filters || {});

    var weatherFactor = 0;
    if (latestEnv) {
      var temp = parseFloat(latestEnv.temperature_celsius) || 0;
      var humidity = parseFloat(latestEnv.humidity_percent) || 100;
      
      // Fogo favorecido por: temp alta, umidade baixa
      if (temp > 30) weatherFactor += 20;
      if (humidity < 30) weatherFactor += 25;
    }

    var totalAlertScore = risk.risk_score + weatherFactor;
    var alertLevel = totalAlertScore > 80 ? 'critical' : totalAlertScore > 60 ? 'high' : totalAlertScore > 40 ? 'medium' : 'low';

    return {
      alert_level: alertLevel,
      fire_risk_score: risk.risk_score,
      weather_factor: weatherFactor,
      total_alert_score: totalAlertScore,
      conditions: {
        recent_fires: risk.recent_event_count > 0,
        high_temperature: latestEnv && parseFloat(latestEnv.temperature_celsius) > 30,
        low_humidity: latestEnv && parseFloat(latestEnv.humidity_percent) < 30
      },
      recommendations: alertLevel === 'critical' 
        ? ['Risco crítico de fogo. Proíba queimadas. Mantenha aceiros abertos.', 'Equipe de resposta rápida em standby.']
        : alertLevel === 'high'
        ? ['Risco alto. Intensifique monitoramento. Aceiros mantidos.', 'Avisos frequentes.']
        : alertLevel === 'medium'
        ? ['Risco moderado. Monitore condições climáticas.', 'Aceiros mantidos.']
        : ['Risco baixo. Atividades normais.'],
      assessed_at: DateService.nowIso()
    };
  }

  /**
   * Recomendações de mitigação baseadas no score de risco.
   * @param {number} riskScore - 0-100
   * @returns {Array} Recomendações textuais
   */
  function recommendationsForRisk(riskScore) {
    var recs = [];
    if (riskScore > 70) {
      recs.push('Risco crítico: Mobilize equipes de resposta.');
      recs.push('Verifique aceiros e caminhos de fuga.');
      recs.push('Considere evacuação temporária de zonas de risco.');
    } else if (riskScore > 50) {
      recs.push('Risco elevado: Intensifique vigilância.');
      recs.push('Mantenha equipamento de combate a fogo pronto.');
    } else if (riskScore > 25) {
      recs.push('Risco moderado: Monitore regularmente.');
      recs.push('Mantenha aceiros limpos e acessíveis.');
    } else {
      recs.push('Risco baixo: Continue vigilância de rotina.');
    }
    return recs;
  }

  return {
    recordEvent: recordEvent,
    regrasDeEscrita: regrasDeEscrita,
    riskAnalysis: riskAnalysis,
    historicalTrend: historicalTrend,
    alertLevel: alertLevel
  };
})();

function componentContract_FireEventService() {
  return {
    file: 'FireEventService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via repositories'
  };
}
