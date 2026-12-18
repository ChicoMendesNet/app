/**
 * @file ProcessingService.gs
 * @description Serviço de domínio para beneficiamento: lotes, rendimentos, rastreabilidade.
 */

var ProcessingService = (function() {

  function createBatch(payload) {
    IntegrityService.validateProcessingBatch(payload);
    
    var batch = {
      id: IdService.create('pbch'),
      unit_id: payload.unit_id,
      process_type: payload.process_type,
      input_desc: payload.input_desc || '',
      input_harvest_ids: JsonService.stringify(payload.input_harvest_ids || []),
      input_qty: payload.input_qty,
      input_unit: payload.input_unit,
      output_product_id: payload.output_product_id,
      output_qty: payload.output_qty,
      output_unit: payload.output_unit,
      yield_pct: payload.output_qty && payload.input_qty ? (payload.output_qty / payload.input_qty * 100).toFixed(1) : 0,
      process_date: payload.process_date || DateService.nowIso(),
      operator_member_id: payload.operator_member_id || '',
      quality_notes: payload.quality_notes || '',
      created_at: DateService.nowIso(),
      updated_at: DateService.nowIso()
    };

    // Lote de beneficiamento, lote de estoque e movimento de entrada: todos ou nenhum.
    return UnitOfWorkService.run(function(uow) {
      var result = uow.create(ProcessingBatchRepository, batch);

      // O lote de estoque nasce vazio; o movimento de entrada é quem lança a quantidade
      // (antes o saldo nascia com a quantidade e o movimento somava de novo, dobrando o estoque).
      var stockLot = {
        id: IdService.create('stk'),
        product_id: payload.output_product_id,
        storage_unit_id: payload.storage_unit_id || '',
        processing_batch_id: result.id,
        harvest_id: '',
        quantity: 0,
        unit: payload.output_unit,
        entry_date: DateService.nowIso(),
        expiry_date: calculateExpiry(payload.output_product_id),
        status: 'disponível',
        quality_status: 'ok',
        notes: 'Lote de beneficiamento: ' + payload.process_type,
        created_at: DateService.nowIso(),
        updated_at: DateService.nowIso()
      };
      uow.create(StockLotRepository, stockLot);
      StockService.recordMovement({
        stock_lot_id: stockLot.id,
        direction: 'entrada',
        quantity: payload.output_qty,
        reason: 'beneficiamento',
        ref_id: result.id,
        member_id: payload.operator_member_id,
        notes: 'Saída de beneficiamento: ' + payload.process_type
      }, uow);

      return result;
    });
  }

  function calculateExpiry(productId) {
    var product = ProductRepository.getById(productId);
    if (!product || !product.shelf_life_days) return DateService.nowIso();
    var expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() + parseInt(product.shelf_life_days));
    return expiryDate.toISOString();
  }

  return { createBatch: createBatch };
})();

function componentContract_ProcessingService() {
  return { file: 'ProcessingService.gs', status: 'active', rootOnly: true, persistence: 'none' };
}
