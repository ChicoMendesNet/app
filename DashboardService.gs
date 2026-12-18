/**
 * @file DashboardService.gs
 * @description Agregação das métricas para o painel principal.
 * @responsibilities Consolida propriedades, parcelas, avaliações, índices, eventos de fogo e recomendações.
 * @integrations Todos os repositories e FertilityIndexService.
 * @data KPIs e séries derivadas, sem uma nova fonte de verdade.
 * @security Filtra pelo escopo autorizado e não inclui credenciais.
 * @extension Adicionar materialized views e cache por usuário.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var DashboardService = {
  CACHE_KEY: 'DASHBOARD_SNAPSHOT',
  CACHE_TTL_SECONDS: 900,

  /** Filtros reais (sem a marca _fresh, que só pede para ignorar o cache). */
  cleanFilters_: function(filters) {
    var clean = Object.assign({}, filters || {});
    delete clean._fresh;
    return clean;
  },

  /** Remonta o snapshot sem filtros e o guarda no cache (chamado pelo JobService e por _fresh). */
  refreshCache: function() {
    var data = this.snapshot({});
    AppCacheService.put(this.CACHE_KEY, data, this.CACHE_TTL_SECONDS);
    return data;
  },

  /**
   * Snapshot para o Painel. Sem filtros, usa o cache (o Painel lê 8 abas); com filtros, ou com _fresh, calcula na hora.
   * O cache é remontado a cada 10 minutos pelo JobService, então o Painel abre rápido.
   */
  cachedSnapshot: function(filters) {
    var fresh = !!(filters && filters._fresh);
    var clean = this.cleanFilters_(filters);
    if (Object.keys(clean).length) return this.snapshot(clean);
    if (!fresh) {
      var cached = AppCacheService.get(this.CACHE_KEY, null);
      if (cached) return Object.assign({}, cached, { fromCache: true });
    }
    return this.refreshCache();
  },

  snapshot: function(filters) {
    var harvests = HarvestRecordRepository.list(filters);
    var safs = AgroforestryRepository.list(filters);
    
    // Top 5 culturas do mês
    var monthAgo = new Date();
    monthAgo.setMonth(monthAgo.getMonth() - 1);
    var recentHarvests = (harvests || []).filter(function(h) {
      return new Date(h.harvest_date) >= monthAgo;
    });
    
    var topCrops = {};
    recentHarvests.forEach(function(h) {
      topCrops[h.crop_id] = (topCrops[h.crop_id] || 0) + (Number(h.quantity) || 0);
    });

    // Indicadores SAF: contagem de SAFs por tipo
    var safsByType = {};
    safs.forEach(function(saf) {
      safsByType[saf.system_type] = (safsByType[saf.system_type] || 0) + 1;
    });

    return {
      properties: PropertyRepository.list(filters).length,
      plots: PlotRepository.list(filters).length,
      samples: SoilSampleRepository.list(filters).length,
      visualAssessments: VisualAssessmentRepository.list(filters).length,
      fireEvents: FireEventRepository.list(filters).length,
      recommendations: RecommendationRepository.list(filters).length,
      harvestRecords: harvests.length,
      safsCount: safs.length,
      topCropsMonth: topCrops,
      safsByType: safsByType,
      alerts: StockService.alerts().length,
      generatedAt: DateService.nowIso()
    };
  }
};

function componentContract_DashboardService() {
  return {
    file: 'DashboardService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
