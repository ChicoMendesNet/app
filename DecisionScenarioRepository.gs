/**
 * @file DecisionScenarioRepository.gs
 * @description CRUD dos cenários de decisão AHP/Fuzzy (aba DecisionScenarios).
 * @responsibilities Agrupa critérios, alternativas, julgamentos e resultados de uma mesma decisão.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, AhpDecisionService.
 * @data DecisionScenarios.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var DecisionScenarioRepository = createRepository_('DECISION_SCENARIOS', 'Decision scenario');

function componentContract_DecisionScenarioRepository() {
  return {
    file: 'DecisionScenarioRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
