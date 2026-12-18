/**
 * @file ReportGeneratorService.gs
 * @description Gerador de relatórios estruturados: diagnóstico, produção, decisão.
 * @responsibilities generateProductionReport(), generateSoilReport(), generateComplianceReport(), generateTraceabilityReport(), executiveDashboard().
 * @integrations Todos os repositórios de dados.
 * @data Relatórios em texto estruturado, CSV, JSON.
 * @security Filtra por escopo do usuário; não expõe credenciais.
 * @extension Integrar com templates PDF, envio por email.
 *
 * Relatórios comunitários transparentes:
 * - Produção: volume, valor, mercado
 * - Solo: fertilidade, recomendações
 * - Compliance: rastreabilidade, normas
 * - Decisão: AHP, recomendações priorizadas
 */

var ReportGeneratorService = (function() {

  /**
   * Preço de referência mais recente (PriceReferences, em kg) dos produtos da espécie da cultura.
   * Retorna null quando não há preço cadastrado: a receita não é estimada com valor fictício.
   */
  function latestPricePerKg(cropId) {
    var crop = CropRepository.getById(cropId);
    if (!crop) return null;
    var prices = [];
    ProductRepository.list({ species_id: crop.species_id }).forEach(function(product) {
      PriceReferenceRepository.list({ product_id: product.id }).forEach(function(price) {
        if (Number(price.price_brl) > 0 && String(price.unit || 'kg').toLowerCase() === 'kg') prices.push(price);
      });
    });
    if (!prices.length) return null;
    prices.sort(function(a, b) {
      var da = String(a.ref_date); var db = String(b.ref_date);
      return da < db ? 1 : da > db ? -1 : 0;
    });
    return Number(prices[0].price_brl);
  }

  /**
   * Relatório de produção: volumes, culturas, receita estimada.
   * @param {Object} filters - { property_id, start_date, end_date }
   * @returns {Object} Relatório estruturado
   */
  function generateProductionReport(filters) {
    filters = filters || {};
    var startDate = filters.start_date ? new Date(filters.start_date) : new Date(new Date().setFullYear(new Date().getFullYear() - 1));
    var endDate = filters.end_date ? new Date(filters.end_date) : new Date();

    var harvests = HarvestRecordRepository.list(SchemaService.columnFilters('HarvestRecords', filters));
    var relevant = (harvests || []).filter(function(h) {
      var hDate = new Date(h.harvest_date);
      return hDate >= startDate && hDate <= endDate;
    });

    // Consolidação por cultura
    var byCrop = {};
    relevant.forEach(function(h) {
      var cropId = h.crop_id || 'unknown';
      if (!byCrop[cropId]) {
        byCrop[cropId] = { crop_id: cropId, total_quantity: 0, harvests_count: 0, plots: {}, members: {} };
      }
      byCrop[cropId].total_quantity += parseFloat(h.quantity) || 0;
      byCrop[cropId].harvests_count += 1;
      byCrop[cropId].plots[h.plot_id] = true;
      byCrop[cropId].members[h.member_id] = true;
    });

    // Tenta obter preços (se ProductRepository existe com preços)
    var cropData = [];
    for (var cid in byCrop) {
      var crop = byCrop[cid];
      var pricePerUnit = latestPricePerKg(cid);
      var estimatedRevenue = pricePerUnit === null ? null : crop.total_quantity * pricePerUnit;

      cropData.push({
        crop_id: crop.crop_id,
        total_quantity_kg: crop.total_quantity.toFixed(2),
        harvest_count: crop.harvests_count,
        plot_count: Object.keys(crop.plots).length,
        member_count: Object.keys(crop.members).length,
        price_per_kg_brl: pricePerUnit,
        estimated_revenue_brl: estimatedRevenue === null ? null : estimatedRevenue.toFixed(2),
        revenue_status: pricePerUnit === null ? 'sem_preco_referencia' : 'estimada'
      });
    }

    var totalQuantity = cropData.reduce(function(sum, c) { return sum + parseFloat(c.total_quantity_kg); }, 0);
    var totalRevenue = cropData.reduce(function(sum, c) { return sum + (c.estimated_revenue_brl === null ? 0 : parseFloat(c.estimated_revenue_brl)); }, 0);
    var culturesWithoutPrice = cropData.filter(function(c) { return c.estimated_revenue_brl === null; }).length;

    return {
      report_type: 'production',
      period: {
        start_date: startDate.toISOString().split('T')[0],
        end_date: endDate.toISOString().split('T')[0],
        months: Math.round((endDate - startDate) / (1000 * 60 * 60 * 24 * 30))
      },
      summary: {
        total_harvests: relevant.length,
        total_quantity_kg: totalQuantity.toFixed(2),
        total_crops: cropData.length,
        estimated_total_revenue_brl: totalRevenue.toFixed(2),
        cultures_without_price: culturesWithoutPrice,
        average_harvest_size_kg: (totalQuantity / relevant.length).toFixed(2)
      },
      by_crop: cropData,
      generated_at: DateService.nowIso()
    };
  }

  /**
   * Relatório de solo: saúde consolidada, IQS, recomendações.
   * @param {Object} filters - { property_id }
   * @returns {Object} Relatório de solo
   */
  function generateSoilReport(filters) {
    // Escopo por amostra, talhão ou propriedade (a propriedade passa pelos talhães dela).
    var escopo = SoilQualityIndexService.escopoDe(filters);
    var samples = escopo.amostras.slice().sort(function(x, y) {
      return String(x.sample_date || '').localeCompare(String(y.sample_date || ''));
    });
    var assessments = escopo.plotIds.length
      ? VisualAssessmentRepository.list({ plot_id: { in: escopo.plotIds } })
      : [];
    assessments = assessments.slice().sort(function(x, y) {
      return String(x.assessment_date || '').localeCompare(String(y.assessment_date || ''));
    });
    var qualityIndex = SoilQualityIndexService.integratedIndex(filters);

    var sampleData = samples.slice(-5).map(function(s) {
      return {
        sample_id: s.id,
        plot_id: s.plot_id,
        sample_date: s.sample_date,
        horizon: s.horizon,
        depth_from_cm: s.depth_from_cm,
        depth_to_cm: s.depth_to_cm,
        notes: s.notes
      };
    });

    var assessmentData = assessments.slice(-3).map(function(a) {
      return {
        assessment_id: a.id,
        plot_id: a.plot_id,
        assessment_date: a.assessment_date,
        visual_index: a.visual_index,
        relative_index: a.relative_index,
        observer: a.observer
      };
    });

    return {
      report_type: 'soil_health',
      property_id: filters && filters.property_id,
      quality_index: qualityIndex,
      sample_count: samples.length,
      recent_samples: sampleData,
      assessment_count: assessments.length,
      recent_assessments: assessmentData,
      recommendations: RecommendationService.generateRecommendations(filters).soil_recommendations,
      generated_at: DateService.nowIso()
    };
  }

  /**
   * Relatório de rastreabilidade: lote → origem até vendas.
   * @param {Object} filters - { stock_lot_id }
   * @returns {Object} Traço completo de produto
   */
  function generateTraceabilityReport(filters) {
    if (!filters || !filters.stock_lot_id) {
      throw new Error('stock_lot_id obrigatório.');
    }

    var trace = TraceService.trace(filters.stock_lot_id);
    var lot = StockLotRepository.getById(filters.stock_lot_id);

    // Coleta informações de venda
    var sales = SaleItemRepository.list({ stock_lot_id: filters.stock_lot_id });
    var saleData = (sales || []).map(function(s) {
      return {
        sale_item_id: s.id,
        quantity_sold_kg: s.quantity,
        customer_id: s.customer_id,
        sale_date: s.created_at
      };
    });

    return {
      report_type: 'traceability',
      stock_lot_id: filters.stock_lot_id,
      product_name: trace.product ? trace.product.name : 'Unknown',
      entry_date: lot ? lot.entry_date : null,
      trace_path: {
        product: trace.product,
        processing_batch: trace.processingBatch,
        harvest_records: trace.harvestRecords,
        plots: trace.plots,
        properties: trace.properties,
        producers: trace.members
      },
      sales: saleData,
      total_quantity_sold_kg: saleData.reduce(function(sum, s) { return sum + parseFloat(s.quantity_sold_kg); }, 0).toFixed(2),
      generated_at: DateService.nowIso()
    };
  }

  /**
   * Relatório de conformidade: auditoria, integridade de dados, rastreamento de mudanças.
   * @param {Object} filters - { property_id, last_days }
   * @returns {Object} Relatório de compliance
   */
  function generateComplianceReport(filters) {
    filters = filters || {};
    var dayWindow = filters.last_days || 90;
    var cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - dayWindow);

    var auditLogs = AuditLogRepository.list(filters);
    var relevant = (auditLogs || []).filter(function(log) {
      return new Date(log.created_at) >= cutoffDate;
    });

    // Agrupa por tipo de operação
    var byOperation = {};
    relevant.forEach(function(log) {
      var op = log.operation || 'unknown';
      byOperation[op] = (byOperation[op] || 0) + 1;
    });

    // Detecta anomalias (ex: muitas deleções)
    var anomalies = [];
    if ((byOperation['DELETE'] || 0) > 10) {
      anomalies.push({
        type: 'high_deletion_rate',
        count: byOperation['DELETE'],
        severity: 'warning'
      });
    }

    // Estatísticas de usuários ativos
    var activeUsers = {};
    relevant.forEach(function(log) {
      if (log.user_id) {
        activeUsers[log.user_id] = (activeUsers[log.user_id] || 0) + 1;
      }
    });

    return {
      report_type: 'compliance',
      audit_period_days: dayWindow,
      total_operations: relevant.length,
      operations_by_type: byOperation,
      active_users: Object.keys(activeUsers).length,
      anomalies: anomalies,
      integrity_status: anomalies.length === 0 ? 'healthy' : 'warning',
      generated_at: DateService.nowIso()
    };
  }


  /**
   * Dashboard agregado para visualização executiva.
   * @param {Object} filters - { property_id, last_days }
   * @returns {Object} KPIs consolidados
   */
  function executiveDashboard(filters) {
    var production = generateProductionReport(filters);
    var soil = generateSoilReport(filters);
    var compliance = generateComplianceReport(filters);
    var recommendations = RecommendationService.generateRecommendations(filters);

    return {
      executive_summary: {
        total_production_kg: production.summary.total_quantity_kg,
        estimated_revenue_brl: production.summary.estimated_total_revenue_brl,
        soil_quality_index: soil.quality_index ? soil.quality_index.integrated_index : null,
        compliance_status: compliance.integrity_status,
        priority_recommendations: RecommendationService.prioritizeIssues(recommendations).slice(0, 5)
      },
      production_summary: production.summary,
      soil_summary: { quality_index: soil.quality_index, recommendation_count: soil.recommendations.length },
      compliance_summary: { total_operations: compliance.total_operations, anomaly_count: compliance.anomalies.length },
      generated_at: DateService.nowIso()
    };
  }

  return {
    generateProductionReport: generateProductionReport,
    generateSoilReport: generateSoilReport,
    generateTraceabilityReport: generateTraceabilityReport,
    generateComplianceReport: generateComplianceReport,
    executiveDashboard: executiveDashboard
  };
})();

function componentContract_ReportGeneratorService() {
  return {
    file: 'ReportGeneratorService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Relatórios em memória; persistidos via export'
  };
}
