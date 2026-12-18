/**
 * @file ExternalAlertRepository.gs
 * @description Repository CRUD de ExternalAlerts (alertas externos importados).
 * @responsibilities CRUD de ExternalAlerts via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data ExternalAlerts (aba com escopo por grupo, readonly).
 * @security Somente importação escreve, nunca o EntityRegistry. Escopo por group.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var ExternalAlertRepository = createRepository_('EXTERNAL_ALERTS', 'ExternalAlert');

function componentContract_ExternalAlertRepository() {
  return {
    file: 'ExternalAlertRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
