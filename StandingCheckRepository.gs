/**
 * @file StandingCheckRepository.gs
 * @description Repository CRUD de StandingChecks (verificações de permanência de glebas).
 * @responsibilities CRUD de StandingChecks via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data StandingChecks (aba com escopo por grupo).
 * @security content_hash é serverManaged; deduplica verificações. Escopo por group.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var StandingCheckRepository = createRepository_('STANDING_CHECKS', 'StandingCheck');

function componentContract_StandingCheckRepository() {
  return {
    file: 'StandingCheckRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
