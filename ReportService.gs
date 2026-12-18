/**
 * @file ReportService.gs
 * @description Modelos de relatórios de diagnóstico e decisão para consumo pela UI/exportação.
 * @responsibilities Monta relatórios de amostra e de talhão, checando permissão e escopo do registro e removendo
 *   colunas sensíveis e internas de tudo que sai para o cliente. Usado por apiSampleReport e apiPlotReport;
 *   assertFiltroNoEscopo também protege apiSoilReport.
 * @integrations SoilAssessmentService, SoilSampleRepository, PlotRepository, RecommendationRepository, SchemaService,
 *   ScopeService, AuthorizationService.
 * @data Report DTOs (somente colunas públicas do esquema, sem owner_user_id nem senhas).
 * @security Permissão por registro (soil_samples.read, plots.read) e escopo do usuário antes de montar o relatório.
 * @extension Templates Google Docs/Slides, se for pedido.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var ReportService = (function() {

  /** Colunas que não saem em relatório além das sensíveis do esquema: o dono é controle interno. */
  var INTERNAS = ['owner_user_id'];

  /** Só as colunas públicas da aba, sem as internas. Campos fora do esquema não passam. */
  function limpa_(aba, registro) {
    var permitidas = SchemaService.publicColumns(aba).filter(function(coluna) {
      return INTERNAS.indexOf(coluna) === -1;
    });
    var saida = {};
    permitidas.forEach(function(coluna) {
      if (registro && registro[coluna] !== undefined) saida[coluna] = registro[coluna];
    });
    return saida;
  }

  function limpaLista_(aba, lista) {
    return (lista || []).map(function(registro) { return limpa_(aba, registro); });
  }

  /** Relatório de uma amostra de solo: cabeçalho, camadas e análises, após checar o escopo da amostra. */
  function soilReport(sampleId) {
    AuthorizationService.assertPermission('soil_samples.read');
    var sessao = SessionService.requireUser();
    var amostra = SoilSampleRepository.getById(sampleId);
    ScopeService.assertScope('soil_samples', amostra, sessao);
    var bruto = SoilAssessmentService.aggregate(sampleId);
    // Unidades de cada coluna numérica (P2): a tela mostra a unidade no cabeçalho, sem adivinhar.
    var unidades = Object.assign({}, SchemaService.units('ChemicalAnalyses'), SchemaService.units('PhysicalAnalyses'), SchemaService.units('BiologicalAnalyses'));
    return {
      sample: limpa_('SoilSamples', bruto.sample),
      layers: limpaLista_('SoilLayers', bruto.layers),
      chemical: limpaLista_('ChemicalAnalyses', bruto.chemical),
      physical: limpaLista_('PhysicalAnalyses', bruto.physical),
      biological: limpaLista_('BiologicalAnalyses', bruto.biological),
      interpretation: bruto.interpretation,
      indice: SoilQualityIndexService.integratedIndex({ sample_id: sampleId }),
      unidades: unidades
    };
  }

  /** Recomendações de um talhão, só depois de checar que o talhão está no escopo do usuário. */
  function plotReport(plotId) {
    AuthorizationService.assertPermission('plots.read');
    var sessao = SessionService.requireUser();
    var talhao = PlotRepository.getById(plotId);
    ScopeService.assertScope('plots', talhao, sessao);
    return {
      plotId: plotId,
      recommendations: limpaLista_('Recommendations', RecommendationRepository.list({ plot_id: plotId })),
      generatedAt: DateService.nowIso()
    };
  }

  /**
   * Relatórios filtrados por amostra, talhão ou propriedade só saem se o registro do filtro estiver no escopo do
   * usuário (o PRODUTOR não monta relatório da propriedade de outro informando o id).
   */
  function assertFiltroNoEscopo(filters) {
    var f = filters || {};
    var sessao = SessionService.requireUser();
    if (f.sample_id) ScopeService.assertScope('soil_samples', SoilSampleRepository.getById(f.sample_id), sessao);
    if (f.plot_id) ScopeService.assertScope('plots', PlotRepository.getById(f.plot_id), sessao);
    if (f.property_id) ScopeService.assertScope('properties', PropertyRepository.getById(f.property_id), sessao);
  }

  return { soilReport: soilReport, plotReport: plotReport, assertFiltroNoEscopo: assertFiltroNoEscopo, limpa: limpa_ };
})();

function componentContract_ReportService() {
  return {
    file: 'ReportService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway (somente leitura)'
  };
}
