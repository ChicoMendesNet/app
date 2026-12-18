/**
 * @file CarbonInventoryRepository.gs
 * @description Repository CRUD de CarbonInventories (inventários de carbono de glebas).
 * @responsibilities CRUD de CarbonInventories via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data CarbonInventories (aba com escopo por grupo).
 * @security content_hash é serverManaged; deduplica inventários. Escopo por group.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var CarbonInventoryRepository = createRepository_('CARBON_INVENTORIES', 'CarbonInventory');

function componentContract_CarbonInventoryRepository() {
  return {
    file: 'CarbonInventoryRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
