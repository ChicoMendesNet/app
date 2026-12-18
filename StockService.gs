/**
 * @file StockService.gs
 * @description Gestão de estoque: alertas, PEPS, movimentações.
 */

var StockService = (function() {

  function alerts() {
    var allLots = StockLotRepository.list({});
    var alertList = [];
    var now = new Date();
    var twoWeeksFromNow = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    allLots.forEach(function(lot) {
      var product = ProductRepository.getById(lot.product_id);
      
      // 1. Lotes vencendo em 15 dias
      if (lot.expiry_date) {
        var expiryDate = new Date(lot.expiry_date);
        if (expiryDate <= twoWeeksFromNow && expiryDate > now) {
          alertList.push({
            type: 'expiring_soon',
            severity: 'warning',
            lotId: lot.id,
            product: product ? product.name : 'N/A',
            daysLeft: Math.floor((expiryDate - now) / (24 * 60 * 60 * 1000)),
            message: product ? product.name + ' vence em ' + Math.floor((expiryDate - now) / (24 * 60 * 60 * 1000)) + ' dias' : 'Lote vence em breve'
          });
        }
      }

      // 2. Lotes vencidos
      if (lot.expiry_date && new Date(lot.expiry_date) < now && lot.status !== 'descartado') {
        alertList.push({
          type: 'expired',
          severity: 'critical',
          lotId: lot.id,
          product: product ? product.name : 'N/A',
          message: product ? product.name + ' vencido desde ' + DateService.format(lot.expiry_date) : 'Lote vencido'
        });
      }

      // 3. Lotes com qualidade em atenção ou reprovado
      if (lot.quality_status === 'atenção' || lot.quality_status === 'reprovado') {
        alertList.push({
          type: 'quality_issue',
          severity: lot.quality_status === 'reprovado' ? 'critical' : 'warning',
          lotId: lot.id,
          product: product ? product.name : 'N/A',
          status: lot.quality_status,
          message: product ? product.name + ' com qualidade ' + lot.quality_status : 'Problema de qualidade'
        });
      }

      // 4. Produtos abaixo do estoque mínimo
      if (product && product.min_stock) {
        var minStock = parseInt(product.min_stock) || 0;
        if (minStock > 0 && parseInt(lot.quantity) < minStock) {
          alertList.push({
            type: 'low_stock',
            severity: 'info',
            lotId: lot.id,
            product: product.name,
            current: lot.quantity,
            minimum: minStock,
            message: product.name + ' abaixo do mínimo (' + lot.quantity + '/' + minStock + ')'
          });
        }
      }
    });

    return alertList;
  }

  function stockError(message, code) {
    var error = new Error(message);
    error.code = code;
    return error;
  }

  /** Valida e grava o movimento e o novo saldo do lote na mesma unidade de trabalho. */
  function applyMovement(uow, input) {
    var quantity = Number(input.quantity);
    if (!(quantity > 0)) throw stockError('Quantidade deve ser maior que zero.', 'VALIDATION');
    if (input.direction !== 'entrada' && input.direction !== 'saída') {
      throw stockError('Direção inválida: use "entrada" ou "saída".', 'VALIDATION');
    }
    var lot = uow.getById(StockLotRepository, input.stock_lot_id);
    if (!lot) throw stockError('Lote não encontrado.', 'NOT_FOUND');

    var current = Number(lot.quantity) || 0;
    var newQty = input.direction === 'entrada' ? current + quantity : current - quantity;
    if (newQty < 0) throw stockError('Quantidade insuficiente no lote.', 'VALIDATION');

    var movement = uow.create(StockMovementRepository, {
      id: IdService.create('stkm'),
      stock_lot_id: input.stock_lot_id,
      movement_date: DateService.nowIso(),
      direction: input.direction,
      quantity: quantity,
      reason: input.reason || '',
      ref_id: input.ref_id || '',
      member_id: input.member_id || '',
      notes: input.notes || '',
      created_at: DateService.nowIso()
    });
    uow.update(StockLotRepository, input.stock_lot_id, { quantity: newQty });
    return movement;
  }

  /**
   * Registra uma movimentação e atualiza o saldo do lote, tudo ou nada.
   * Formas: recordMovement({ stock_lot_id, direction, quantity, reason, ref_id, member_id, notes }[, uow])
   *      ou recordMovement(stockLotId, direction, quantity, reason, refId, memberId, notes[, uow]).
   * Com uow, participa da transação de quem chamou (ex.: beneficiamento).
   */
  function recordMovement() {
    var args = Array.prototype.slice.call(arguments);
    var input, uow;
    if (args[0] && typeof args[0] === 'object') {
      input = args[0];
      uow = args[1];
    } else {
      input = { stock_lot_id: args[0], direction: args[1], quantity: args[2], reason: args[3], ref_id: args[4], member_id: args[5], notes: args[6] };
      uow = args[7];
    }
    if (uow) return applyMovement(uow, input);
    return UnitOfWorkService.run(function(tx) { return applyMovement(tx, input); });
  }

  /** lossReport(startDate, endDate) ou lossReport({ start, end }). Sem datas, considera todo o histórico. */
  function lossReport(startDate, endDate) {
    if (startDate && typeof startDate === 'object') {
      endDate = startDate.end || startDate.end_date;
      startDate = startDate.start || startDate.start_date;
    }
    var from = startDate ? new Date(startDate) : new Date(0);
    var to = endDate ? new Date(endDate) : new Date(8640000000000000);
    var movements = StockMovementRepository.list({});
    var report = { period: { start: startDate, end: endDate }, items: [] };

    var lossMovements = (movements || []).filter(function(m) {
      var mDate = new Date(m.movement_date);
      return (m.reason === 'perda' || m.reason === 'descarte') 
          && mDate >= from && mDate <= to;
    });

    lossMovements.forEach(function(m) {
      var lot = StockLotRepository.getById(m.stock_lot_id);
      var product = lot ? ProductRepository.getById(lot.product_id) : null;
      
      report.items.push({
        product: product ? product.name : 'N/A',
        quantity: m.quantity,
        unit: lot ? lot.unit : 'kg',
        reason: m.reason,
        date: m.movement_date,
        estimatedValue: product && product.base_price_brl ? Number(m.quantity) * parseFloat(product.base_price_brl) : 0
      });
    });

    var totalQty = report.items.reduce(function(sum, item) { return sum + Number(item.quantity); }, 0);
    var totalValue = report.items.reduce(function(sum, item) { return sum + (item.estimatedValue || 0); }, 0);
    report.total = { quantity: totalQty, estimatedValue: totalValue };

    return report;
  }

  return { alerts: alerts, recordMovement: recordMovement, lossReport: lossReport };
})();

function componentContract_StockService() {
  return { file: 'StockService.gs', status: 'active', rootOnly: true, persistence: 'none' };
}
