/**
 * @file IntegrityService.gs
 * @description Regras de integridade de domínio antes de gravar colheitas, beneficiamentos, lotes e vendas.
 * @responsibilities Valida obrigatórios, quantidades positivas, datas e unidades. Erros saem com code 'VALIDATION'.
 * @integrations HarvestService, ProcessingService, StockService, ValidationService.
 * @data Payloads de colheita, beneficiamento, lote e item de venda.
 * @security Não confia em tipos vindos do cliente: números são convertidos por ValidationService.
 * @extension Adicionar regras de rendimento máximo por processo com base em referências técnicas.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var IntegrityService = (function() {
  var HARVEST_UNITS = ['kg', 't', 'saca60', 'L', 'dúzia', 'unid'];

  function validateHarvestRecord(payload) {
    ValidationService.required(payload, ['plot_id', 'crop_id', 'member_id', 'harvest_date', 'quantity', 'unit']);
    ValidationService.number(payload.quantity, 'quantidade', { positive: true, required: true });
    var date = DateService.toIso(payload.harvest_date);
    if (!date) throw ValidationService.error('Data de colheita inválida.');
    if (new Date(date) > new Date()) throw ValidationService.error('Data de colheita não pode ser futura.');
    if (HARVEST_UNITS.indexOf(payload.unit) === -1) throw ValidationService.error('Unidade inválida.');
  }

  function validateProcessingBatch(payload) {
    ValidationService.required(payload, ['unit_id', 'output_product_id', 'output_qty', 'output_unit', 'process_type']);
    var output = ValidationService.number(payload.output_qty, 'quantidade de saída', { positive: true, required: true });
    if (payload.input_qty) {
      var input = ValidationService.number(payload.input_qty, 'quantidade de entrada', { positive: true });
      if (output / input > 2) Logger.log('[AVISO] Rendimento acima de 200% para ' + payload.process_type);
    }
  }

  function validateStockLot(payload) {
    ValidationService.required(payload, ['product_id', 'storage_unit_id', 'quantity']);
    ValidationService.number(payload.quantity, 'quantidade', { positive: true, required: true });
    if (payload.expiry_date) {
      var expiry = DateService.toIso(payload.expiry_date);
      if (!expiry || new Date(expiry) < new Date()) throw ValidationService.error('Data de validade já passou ou é inválida.');
    }
  }

  function validateSaleItem(payload) {
    ValidationService.required(payload, ['stock_lot_id', 'product_id', 'quantity']);
    ValidationService.number(payload.quantity, 'quantidade', { positive: true, required: true });
  }

  return {
    validateHarvestRecord: validateHarvestRecord,
    validateProcessingBatch: validateProcessingBatch,
    validateStockLot: validateStockLot,
    validateSaleItem: validateSaleItem
  };
})();

function componentContract_IntegrityService() {
  return { file: 'IntegrityService.gs', status: 'active', rootOnly: true, persistence: 'Google Sheets via SpreadsheetGateway' };
}
