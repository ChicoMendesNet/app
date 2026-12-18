/**
 * @file TraceService.gs
 * @description Rastreabilidade: venda → lote → beneficiamento → colheita(s) → talhão → propriedade → produtor.
 * @security Usado em rótulos, etiquetas e relatórios; nunca expõe dados pessoais sem consentimento.
 */

var TraceService = (function() {

  function trace(stockLotId) {
    var lot = StockLotRepository.getById(stockLotId);
    if (!lot) throw new Error('Lote não encontrado.');

    var result = {
      stockLotId: stockLotId,
      product: null,
      processingBatch: null,
      harvestRecords: [],
      plots: [],
      properties: [],
      members: [],
      saleItems: []
    };

    // 1. Produto
    result.product = ProductRepository.getById(lot.product_id);

    // 2. Lote de beneficiamento (se houver)
    if (lot.processing_batch_id) {
      result.processingBatch = ProcessingBatchRepository.getById(lot.processing_batch_id);
      
      // 3. Colheitas que alimentaram o beneficiamento
      if (result.processingBatch && result.processingBatch.input_harvest_ids) {
        var harvestIds = JsonService.parse(result.processingBatch.input_harvest_ids, []);
        harvestIds.forEach(function(hId) {
          var harvest = HarvestRecordRepository.getById(hId);
          if (harvest) result.harvestRecords.push(harvest);
        });
      }
    } else if (lot.harvest_id) {
      // Ou colheita direta se não foi beneficiado
      var harvest = HarvestRecordRepository.getById(lot.harvest_id);
      if (harvest) result.harvestRecords.push(harvest);
    }

    // 4. Talhões e Propriedades de origem
    result.harvestRecords.forEach(function(harvest) {
      var plot = PlotRepository.getById(harvest.plot_id);
      if (plot) {
        result.plots.push(plot);
        var property = PropertyRepository.getById(plot.property_id);
        if (property) result.properties.push(property);
      }
      var member = MemberRepository.getById(harvest.member_id);
      if (member) result.members.push(member);
    });

    // 5. Vendas que usaram este lote
    var saleItems = SaleItemRepository.list({ stock_lot_id: stockLotId });
    result.saleItems = saleItems || [];

    return result;
  }

  function traceLabel(stockLotId) {
    var traceData = trace(stockLotId);
    var plotNames = traceData.plots.map(function(p) { return p.name || p.id; }).join(', ');
    var memberNames = traceData.members.map(function(m) { return m.full_name || m.nickname; }).join(', ');
    var label = 'Produto: ' + (traceData.product ? traceData.product.name : 'N/A') + '\n'
              + 'Talhões: ' + plotNames + '\n'
              + 'Produtores: ' + memberNames + '\n'
              + 'Lote: ' + stockLotId + '\n'
              + 'Data: ' + DateService.format(traceData.product ? traceData.product.updated_at : new Date().toISOString());
    return label;
  }

  return { trace: trace, traceLabel: traceLabel };
})();

function componentContract_TraceService() {
  return { file: 'TraceService.gs', status: 'active', rootOnly: true, persistence: 'none' };
}
