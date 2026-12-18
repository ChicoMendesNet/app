/**
 * @file ExternalAlertService.gs
 * @description Importação de alertas externos (DETER, PRODES, MapBiomas) do Cerrado em Pé (CP-03).
 * @responsibilities importarCSV com deduplicação, linkagem automática às glebas, criação de Tasks.
 * @integrations ExternalAlertRepository, NativeAreaRepository, TaskRepository, CerradoConfigService.
 * @data ExternalAlerts (readonly).
 * @security Somente ADMIN ou verificadores podem importar.
 * @extension CSV de novas fontes: adicionar source e alert_type.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var ExternalAlertService = (function() {

  function erro(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  var SOURCES = ['deter', 'prodes', 'mapbiomas_alerta', 'fire_monitor'];
  var ALERT_TYPES = ['desmatamento', 'degradacao', 'fogo', 'outro'];

  /**
   * Parse CSV simples (sem aspas ou escape). Retorna [{col1: val1, ...}].
   */
  function parseCSV(csvText) {
    var linhas = csvText.split('\n').map(function(l) { return l.trim(); }).filter(function(l) { return l.length > 0; });
    if (linhas.length === 0) return [];
    
    var cabecalho = linhas[0].split(',').map(function(c) { return c.trim(); });
    var registros = [];
    
    for (var i = 1; i < linhas.length; i++) {
      var valores = linhas[i].split(',').map(function(v) { return v.trim(); });
      var registro = {};
      for (var j = 0; j < cabecalho.length; j++) {
        registro[cabecalho[j]] = valores[j] || '';
      }
      registros.push(registro);
    }
    
    return registros;
  }

  /** Distância haversine em km. */
  function haversine(lat1, lon1, lat2, lon2) {
    var R = 6371.0088; // raio médio da Terra em km
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLon = (lon2 - lon1) * Math.PI / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  /**
   * Importar CSV de alertas externos.
   * ADMIN importa para qualquer grupo; técnico e verificador, só para as glebas do grupo que atendem (a linha de outro grupo é ignorada).
   * Linha incompleta, com valor fora da lista ou de gleba inexistente também é ignorada, e a resposta diz quantas e por quê.
   * @param {string} programId - ID do programa (não usado, mas mantido para compatibilidade)
   * @param {string} csvText - texto CSV
   * @param {Object} user - sessão de quem importa
   * @returns {Object} {importados, duplicados, tasks_criadas, ignoradas: [{linha, motivo}]}
   */
  function importarCSV(programId, csvText, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var registros = parseCSV(String(csvText || ''));
    var importados = 0;
    var duplicados = 0;
    var tasksCriadas = 0;
    var ignoradas = [];
    var ignora = function(indice, motivo) { ignoradas.push({ linha: indice + 2, motivo: motivo }); };
    var thresholdVisita = CerradoConfigService.get('ALERTA_THRESHOLD_VISITA_HA') || 0.5;

    for (var i = 0; i < registros.length; i++) {
      var linha = registros[i];
      
      // Validar colunas obrigatórias
      var faltando = ['area_id', 'alert_date', 'source', 'alert_type', 'affected_ha'].filter(function(c) { return !linha[c]; });
      if (faltando.length) { ignora(i, 'coluna(s) vazia(s): ' + faltando.join(', ')); continue; }
      if (isNaN(CurrencyUtil.ms(linha.alert_date))) { ignora(i, 'alert_date inválida'); continue; }
      if (!(Number(linha.affected_ha) >= 0)) { ignora(i, 'affected_ha inválido'); continue; }

      // Validar enums
      if (SOURCES.indexOf(linha.source) === -1) { ignora(i, 'source inválido: ' + linha.source); continue; }
      if (ALERT_TYPES.indexOf(linha.alert_type) === -1) { ignora(i, 'alert_type inválido: ' + linha.alert_type); continue; }

      // Buscar gleba e conferir o grupo de quem importa
      var area = NativeAreaRepository.getById(linha.area_id);
      if (!area) { ignora(i, 'gleba não encontrada: ' + linha.area_id); continue; }
      if (user.role_code !== 'ADMIN' && !CerradoAccessService.ehVerificadorDoGrupo(user, area.group_id)) {
        ignora(i, 'gleba de outro grupo: ' + linha.area_id);
        continue;
      }

      // Deduplicar por (area_id, alert_date, source, alert_type)
      var existentes = ExternalAlertRepository.list({
        area_id: linha.area_id,
        alert_date: linha.alert_date,
        source: linha.source,
        alert_type: linha.alert_type
      });

      if (existentes.length > 0) {
        duplicados++;
        continue;
      }

      // Criar alerta
      var alerta = {
        area_id: linha.area_id,
        group_id: area.group_id,
        alert_date: linha.alert_date,
        source: linha.source,
        alert_type: linha.alert_type,
        affected_ha: Number(linha.affected_ha),
        details_json: JSON.stringify(linha),
        imported_at: CurrencyUtil.iso(CerradoConfigService.agora()),
        imported_by: user.id,
        resolved: false,
        resolved_at: null
      };

      ExternalAlertRepository.create(alerta);
      importados++;

      // Se affected_ha > threshold, criar Task para verificação
      if (Number(linha.affected_ha) > thresholdVisita) {
        try {
          // ID único baseado em hash do alerta + timestamp para evitar colisão
          var hashBase = linha.area_id + '|' + linha.alert_date + '|' + linha.source + '|' + linha.alert_type;
          var taskId = 'task_alert_' + CurrencyUtil.sha256(hashBase).substring(0, 16);
          
          // Verificar se já existe task com esse ID
          var taskExistente = null;
          try {
            taskExistente = TaskRepository.getById(taskId);
          } catch (e) {
            // Task não existe, pode criar
          }
          
          if (!taskExistente) {
            TaskRepository.create({
              id: taskId,
              group_id: area.group_id,
              plot_id: area.plot_id || null,
              task_type: 'verificacao_cerrado',
              planned_date: CurrencyUtil.iso(CurrencyUtil.ms(linha.alert_date) + 15 * 86400000).split('T')[0],
              status: 'pendente',
              responsible: '',
              notes: 'Verificar permanência após alerta ' + linha.alert_type + ' de ' + linha.source + ' em ' + (area.name || area.id) + ' (' + linha.affected_ha + ' ha)'
            });
            tasksCriadas++;
          }
        } catch (e) {
          // Apenas log, não falha a importação
          Logger.log('AVISO: Não foi possível criar Task: ' + e.message);
        }
      }
    }

    return {
      importados: importados,
      duplicados: duplicados,
      tasks_criadas: tasksCriadas,
      ignoradas: ignoradas
    };
  }

  return {
    importarCSV: importarCSV
  };
})();

function componentContract_ExternalAlertService() {
  return {
    file: 'ExternalAlertService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
