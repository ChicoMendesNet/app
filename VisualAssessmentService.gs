/**
 * @file VisualAssessmentService.gs
 * @description Casos de uso para avaliação visual participativa da qualidade do solo.
 * @responsibilities Recalcula o IQV e o IQV relativo de uma avaliação, checando permissão, escopo e existência antes.
 * @integrations VisualAssessmentFullService (fórmula única do IQV), VisualAssessmentRepository, AuthorizationService, ScopeService.
 * @data Avaliações visuais (visual_index e relative_index, de 0 a 100), indicadores e observações.
 * @security Exige visual_assessments.update e, para quem não é ADMIN, que a avaliação esteja no próprio escopo.
 * @extension Guias ilustrados, offline-first e anexos de fotografias.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var VisualAssessmentService = (function() {

  function naoEncontrada_() {
    var erro = new Error('Avaliação visual não encontrada.');
    erro.code = 'NOT_FOUND';
    return erro;
  }

  /**
   * Recalcula o IQV (média ponderada das notas 0 a 2, em 0 a 100) e o IQV relativo ao talhão de referência,
   * gravando os dois na avaliação. A fórmula fica só em VisualAssessmentFullService.calculateIQV.
   * @param {string} assessmentId
   * @returns {Object} { assessment_id, iqv, relative_iqv, classification, interpretation }
   */
  function calculate(assessmentId) {
    AuthorizationService.assertPermission('visual_assessments.update');
    var sessao = SessionService.requireUser();
    var avaliacao = VisualAssessmentRepository.getById(assessmentId);
    if (!avaliacao) throw naoEncontrada_();
    ScopeService.assertScope('visual_assessments', avaliacao, sessao);
    return VisualAssessmentFullService.calculateIQV(assessmentId);
  }

  return { calculate: calculate };
})();

function componentContract_VisualAssessmentService() {
  return {
    file: 'VisualAssessmentService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
