/**
 * @file SoilAssessmentService.gs
 * @description Orquestra amostras, camadas e análises laboratoriais.
 * @responsibilities Monta a avaliação integrada químico/físico/biológico por talhão/parcela e profundidade.
 * @integrations SoilSampleRepository, SoilLayerRepository, ChemicalAnalysisRepository, PhysicalAnalysisRepository, BiologicalAnalysisRepository.
 * @data SoilSamples, SoilLayers e três grupos de análises.
 * @security Confirma relações por ID e conserva unidades/métodos analíticos.
 * @extension Adicionar importação de resultados de laboratório por CSV validado.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var SoilAssessmentService = {
  aggregate: function(sampleId) {
    var sample = SoilSampleRepository.getById(sampleId);
    var layers = SoilLayerRepository.list({ sample_id: sampleId });
    var chemical = ChemicalAnalysisRepository.list({ sample_id: sampleId });
    var physical = PhysicalAnalysisRepository.list({ sample_id: sampleId });
    var biological = BiologicalAnalysisRepository.list({ sample_id: sampleId });

    var assessment = {
      sample: sample,
      layers: layers,
      chemical: chemical,
      physical: physical,
      biological: biological,
      interpretation: {}
    };

    // Interpretação química com faixas de referência
    if (chemical && chemical.length > 0) {
      var chem = chemical[0];
      // A classe de P depende da argila, do extrator e da profundidade: a argila vem da análise física da amostra.
      var argila = (physical || []).map(function(f) { return f.clay_pct; }).find(function(v) { return v !== '' && v !== null && v !== undefined; });
      assessment.interpretation.chemical = SoilReferenceService.interpretChemical(chem, {
        argila_pct: argila,
        profundidade_de_cm: sample && sample.depth_from_cm,
        profundidade_ate_cm: sample && sample.depth_to_cm
      });
    }

    // Parecer textual consolidado
    var issues = [];
    if (assessment.interpretation.chemical && assessment.interpretation.chemical.issues) {
      issues = issues.concat(assessment.interpretation.chemical.issues);
    }

    var quimica = assessment.interpretation.chemical;
    if (quimica && quimica.contexto === null) {
      // Sem contexto de uso não há parecer único: o texto pede o contexto (ver SoilReferenceService.interpretChemical).
      assessment.interpretation.summary = quimica.summary;
    } else {
      assessment.interpretation.summary = issues.length === 0
        ? 'Solo em condições adequadas para produção. Manter práticas de conservação (cobertura, matéria orgânica).'
        : 'Ações prioritárias recomendadas: ' + issues.join('; ') + '. Consulte técnico de ATER para planejamento.';
    }

    return assessment;
  }
};

function componentContract_SoilAssessmentService() {
  return {
    file: 'SoilAssessmentService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
