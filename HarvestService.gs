/**
 * @file HarvestService.gs
 * @description Registro de colheitas e resumo por grupo.
 * @responsibilities Valida e grava colheitas; resume quantidades por cultura para um grupo e período.
 * @integrations IntegrityService, ValidationService, QueryService (gravação), PlotRepository, MemberRepository, HarvestRecordRepository.
 * @data HarvestRecords, Members.
 * @security O resumo só inclui colheitas de membros do grupo informado.
 * @extension Adicionar resumo por propriedade e por talhão.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var HarvestService = (function() {

  /**
   * Regra de escrita da colheita (D-29, D-30). O QueryService.create/update a chama, então vale tanto para o endpoint
   * dedicado quanto para o CRUD genérico. Confere o registro resultante (anterior + campos novos): integridade, talhão
   * existente e membro do mesmo grupo do talhão. O grupo gravado é sempre o do talhão (o cliente não escolhe).
   * @param {Object} data - campos já sanitizados a gravar (recebe group_id e a data normalizada)
   * @param {Object} [antes] - registro atual, na alteração; null na criação
   */
  function regrasDeEscrita(data, antes) {
    var registro = Object.assign({}, antes || {}, data);
    IntegrityService.validateHarvestRecord(registro);
    var talhao = PlotRepository.getById(registro.plot_id);
    if (!talhao) throw ValidationService.error('Talhão inexistente.');
    var membro = MemberRepository.getById(registro.member_id);
    var grupo = String(talhao.group_id || '');
    if (!grupo || !membro || String(membro.group_id || '') !== grupo) {
      throw ValidationService.error('Membro e talhão precisam ser do mesmo grupo.');
    }
    if (registro.moisture_pct) ValidationService.percent(registro.moisture_pct);
    data.group_id = grupo;
    if (data.harvest_date !== undefined) data.harvest_date = DateService.toIso(data.harvest_date);
  }

  /**
   * Colheita pelo endpoint dedicado: monta o registro com os padrões e grava pelo QueryService.create, que aplica
   * escopo, dono, autoria, conversão de números (pt-BR, uma única vez), a regra de escrita acima e auditoria.
   */
  function createHarvest(payload) {
    return QueryService.create('harvest_records', {
      plot_id: payload.plot_id,
      crop_id: payload.crop_id,
      member_id: payload.member_id,
      harvest_date: payload.harvest_date,
      quantity: payload.quantity,
      unit: payload.unit,
      quality_grade: payload.quality_grade || 'B',
      moisture_pct: payload.moisture_pct || '',
      destination: payload.destination || 'estoque',
      notes: payload.notes || ''
    });
  }

  /**
   * @param {Object} params - { group_id (obrigatório), start_date, end_date }
   * @returns {Object} { group_id, period, by_crop: { [crop_id]: { quantity, count, grades } }, total_records }
   */
  function summaryByGroup(params) {
    var p = params || {};
    if (!p.group_id) throw ValidationService.error('group_id obrigatório.');
    var start = p.start_date ? new Date(DateService.toIso(p.start_date)) : new Date(0);
    var end = p.end_date ? new Date(DateService.toIso(p.end_date)) : new Date();

    var memberIds = MemberRepository.list({ group_id: p.group_id }).map(function(m) { return String(m.id); });
    var harvests = HarvestRecordRepository.list({ member_id: { in: memberIds } }).filter(function(h) {
      var when = new Date(h.harvest_date);
      return when >= start && when <= end;
    });

    var byCrop = {};
    harvests.forEach(function(h) {
      var entry = byCrop[h.crop_id] || (byCrop[h.crop_id] = { quantity: 0, count: 0, grades: { A: 0, B: 0, C: 0, rejeito: 0 } });
      entry.quantity += Number(h.quantity) || 0;
      entry.count += 1;
      var grade = h.quality_grade || 'B';
      entry.grades[grade] = (entry.grades[grade] || 0) + 1;
    });

    return {
      group_id: p.group_id,
      period: { start_date: start.toISOString(), end_date: end.toISOString() },
      by_crop: byCrop,
      total_records: harvests.length
    };
  }

  return { createHarvest: createHarvest, regrasDeEscrita: regrasDeEscrita, summaryByGroup: summaryByGroup };
})();

function componentContract_HarvestService() {
  return { file: 'HarvestService.gs', status: 'active', rootOnly: true, persistence: 'Google Sheets via SpreadsheetGateway' };
}
