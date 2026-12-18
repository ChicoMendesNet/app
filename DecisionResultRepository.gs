/**
 * @file DecisionResultRepository.gs
 * @description Repository CRUD dos resultados calculados por AHP/Fuzzy e análise multicritério.
 * @responsibilities Lista, consulta, cria, atualiza e remove resultados de cenários.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, ScenarioService, ReportService.
 * @data DecisionResults: pesos, scores, consistência e recomendação.
 * @security Registra o resultado para auditoria; não substitui validação humana ou técnica.
 * @extension Adicionar versão do algoritmo, análise de sensibilidade e aprovação.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var DecisionResultRepository = createRepository_('DECISION_RESULTS', 'Decision result');

function componentContract_DecisionResultRepository() {
  return {
    file: 'DecisionResultRepository.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
