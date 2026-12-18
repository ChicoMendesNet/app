/**
 * @file EnvironmentalMonitoringService.gs
 * @description Monitoramento climático: temperatura, umidade, precipitação, luminosidade.
 * @responsibilities recordObservation(), timeSeriesAnalysis(), forecast(), anomalyDetection().
 * @integrations EnvironmentalMonitoringRepository, PropertyRepository.
 * @data Séries temporais de parâmetros climáticos.
 * @security Sem sensibilidade; dados de natureza pública.
 * @extension Integrar com estações meteorológicas IoT, APIs externas (INMET, OpenWeather).
 *
 * Dados climáticos essenciais para SAFs:
 * - Temperatura: crescimento, fenologia
 * - Umidade: estresse hídrico, doenças
 * - Precipitação: irrigação, ciclos agrícolas
 * - Luminosidade: fotossíntese em sotobosques
 */

var EnvironmentalMonitoringService = (function() {

  /**
   * Registra uma observação ambiental pontual.
   * @param {Object} payload - { property_id, plot_id, temperature_celsius, humidity_percent, precipitation_mm, light_lux, soil_moisture_percent, notes }
   * @returns {Object} Observação registrada
   */
  /** Unidade de cada parâmetro. O schema guarda uma linha por parâmetro (type, value, unit). */
  var PARAMETER_UNITS = {
    temperature_celsius: '°C',
    humidity_percent: '%',
    precipitation_mm: 'mm',
    light_lux: 'lux',
    soil_moisture_percent: '%',
    wind_speed_kmh: 'km/h'
  };

  /**
   * Registra uma observação ambiental: uma linha por parâmetro informado.
   * Parâmetro omitido não é gravado; zero é um valor válido.
   * @param {Object} payload - { property_id, plot_id?, mon_date?, method?, notes?, temperature_celsius?, humidity_percent?, precipitation_mm?, light_lux?, soil_moisture_percent?, wind_speed_kmh? }
   * @returns {Object} { property_id, plot_id, mon_date, parameters }
   */
  function recordObservation(payload) {
    if (!payload.property_id) {
      throw new Error('property_id obrigatório.');
    }
    var provided = Object.keys(PARAMETER_UNITS).filter(function(key) {
      return payload[key] !== undefined && payload[key] !== null && payload[key] !== '';
    });
    if (!provided.length) throw new Error('Informe ao menos um parâmetro ambiental.');
    provided.forEach(function(key) {
      if (!isFinite(Number(payload[key]))) throw new Error('Valor inválido para ' + key + '.');
    });

    var monDate = payload.mon_date || DateService.nowIso();
    var plotId = payload.plot_id || '';
    var observationId = IdService.create('env_obs');
    provided.forEach(function(key) {
      EnvironmentalMonitoringRepository.create({
        property_id: payload.property_id,
        plot_id: plotId,
        mon_date: monDate,
        type: key,
        value: Number(payload[key]),
        unit: PARAMETER_UNITS[key],
        method: payload.method || '',
        notes: payload.notes || '',
        observation_id: observationId
      });
    });
    return { observation_id: observationId, property_id: payload.property_id, plot_id: plotId, mon_date: monDate, parameters: provided };
  }

  /**
   * Análise de série temporal (últimas 30 dias): média, mín, máx, tendência.
   * @param {Object} filters - { property_id, plot_id, last_days }
   * @returns {Object} Estatísticas por parâmetro
   */
  function timeSeriesAnalysis(filters) {
    filters = filters || {};
    var dayWindow = filters.last_days || 30;
    var cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - dayWindow);

    var data = toObservations(EnvironmentalMonitoringRepository.list(SchemaService.columnFilters('EnvironmentalMonitoring', filters)));
    var recent = data.filter(function(d) {
      return new Date(d.timestamp) >= cutoffDate;
    });

    var stats = {
      observation_count: recent.length,
      period_days: dayWindow,
      temperature: analyzeParameter(recent, 'temperature_celsius'),
      humidity: analyzeParameter(recent, 'humidity_percent'),
      precipitation: analyzeParameter(recent, 'precipitation_mm'),
      light: analyzeParameter(recent, 'light_lux'),
      soil_moisture: analyzeParameter(recent, 'soil_moisture_percent'),
      analyzed_at: DateService.nowIso()
    };

    return stats;
  }

  /**
   * Previsão de persistência: média dos últimos 14 dias para os próximos 7 dias, sem ruído aleatório.
   * @param {Object} filters - { property_id }
   * @returns {Object} Previsões por dia
   */
  function forecast(filters) {
    var analysis = timeSeriesAnalysis({ ...filters, last_days: 14 });
    
    // Previsão ingênua: assume a tendência observada continua
    var forecast7days = [];
    for (var d = 1; d <= 7; d++) {
      var forecastDate = new Date();
      forecastDate.setDate(forecastDate.getDate() + d);
      
      var tempForecast = analysis.temperature && analysis.temperature.average 
        ? Number(analysis.temperature.average)
        : null;
      
      var humidityForecast = analysis.humidity && analysis.humidity.average
        ? Math.max(0, Math.min(100, Number(analysis.humidity.average))) // ±10% variação
        : null;

      forecast7days.push({
        date: forecastDate.toISOString().split('T')[0],
        temperature_celsius_predicted: tempForecast !== null ? tempForecast.toFixed(1) : null,
        humidity_percent_predicted: humidityForecast !== null ? humidityForecast.toFixed(0) : null,
        confidence: 'low' // Alta incerteza em previsão de curto prazo sem dados IoT
      });
    }

    return {
      method: 'persistence_mean',
      forecast_period_days: 7,
      confidence: 'low',
      forecasts: forecast7days,
      note: 'Para previsões precisas, integre dados de estações meteorológicas externas.',
      generated_at: DateService.nowIso()
    };
  }

  /**
   * Detecta anomalias: desvios > 2 std de média histórica.
   * @param {Object} filters - { property_id }
   * @returns {Array} Anomalias detectadas
   */
  function anomalyDetection(filters) {
    var analysis = timeSeriesAnalysis({ ...filters, last_days: 60 });
    var anomalies = [];

    // Anomalias por parâmetro
    if (analysis.temperature && analysis.temperature.stddev) {
      var tempMean = analysis.temperature.average;
      var tempStddev = analysis.temperature.stddev;
      
      if (analysis.temperature.latest) {
        var zScore = Math.abs((analysis.temperature.latest - tempMean) / tempStddev);
        if (zScore > 2) {
          anomalies.push({
            parameter: 'temperature_celsius',
            value: analysis.temperature.latest,
            expected_range: [tempMean - 2 * tempStddev, tempMean + 2 * tempStddev],
            z_score: zScore.toFixed(2),
            severity: zScore > 3 ? 'high' : 'medium'
          });
        }
      }
    }

    if (analysis.humidity && analysis.humidity.stddev) {
      var humMean = analysis.humidity.average;
      var humStddev = analysis.humidity.stddev;
      
      if (analysis.humidity.latest) {
        var zScore = Math.abs((analysis.humidity.latest - humMean) / humStddev);
        if (zScore > 2) {
          anomalies.push({
            parameter: 'humidity_percent',
            value: analysis.humidity.latest,
            expected_range: [humMean - 2 * humStddev, humMean + 2 * humStddev],
            z_score: zScore.toFixed(2),
            severity: zScore > 3 ? 'high' : 'medium'
          });
        }
      }
    }

    return {
      anomaly_count: anomalies.length,
      anomalies: anomalies,
      detection_method: 'z_score_2sigma',
      detected_at: DateService.nowIso()
    };
  }

  /**
   * Análise de parâmetro individual: média, mín, máx, stddev, último valor.
   * @private
   */
  function analyzeParameter(observations, paramName) {
    var values = observations
      .map(function(o) { return parseFloat(o[paramName]); })
      .filter(function(v) { return !isNaN(v); });

    if (values.length === 0) {
      return { count: 0, average: null, min: null, max: null, stddev: null, latest: null };
    }

    var sum = values.reduce(function(a, b) { return a + b; }, 0);
    var avg = sum / values.length;
    var min = Math.min.apply(null, values);
    var max = Math.max.apply(null, values);
    var variance = values.reduce(function(sum, v) { return sum + Math.pow(v - avg, 2); }, 0) / values.length;
    var stddev = Math.sqrt(variance);

    return {
      count: values.length,
      average: avg.toFixed(2),
      minimum: min.toFixed(2),
      maximum: max.toFixed(2),
      stddev: stddev.toFixed(2),
      latest: values[values.length - 1].toFixed(2)
    };
  }

  /** Converte linhas longas (um parâmetro por linha) em observações: uma por data e talhão, em ordem cronológica. */
  function toObservations(rows) {
    var byKey = {};
    (rows || []).forEach(function(row) {
      var key = row.observation_id || [row.property_id, row.plot_id, row.mon_date].join('|');
      if (!byKey[key]) {
        byKey[key] = { property_id: row.property_id, plot_id: row.plot_id, timestamp: row.mon_date };
      }
      if (PARAMETER_UNITS.hasOwnProperty(row.type)) byKey[key][row.type] = Number(row.value);
    });
    return Object.keys(byKey).map(function(key) { return byKey[key]; }).sort(function(a, b) {
      return new Date(a.timestamp) - new Date(b.timestamp);
    });
  }

  /** Observação mais recente para o filtro (usada pelo alerta de fogo). */
  function latestObservation(filters) {
    var observations = toObservations(EnvironmentalMonitoringRepository.list(SchemaService.columnFilters('EnvironmentalMonitoring', filters || {})));
    return observations.length ? observations[observations.length - 1] : null;
  }

  return {
    recordObservation: recordObservation,
    latestObservation: latestObservation,
    timeSeriesAnalysis: timeSeriesAnalysis,
    forecast: forecast,
    anomalyDetection: anomalyDetection
  };
})();

function componentContract_EnvironmentalMonitoringService() {
  return {
    file: 'EnvironmentalMonitoringService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via repositories'
  };
}
