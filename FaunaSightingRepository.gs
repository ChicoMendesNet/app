/**
 * @file FaunaSightingRepository.gs
 * @description CRUD de avistamentos de fauna (aba FaunaSightings).
 * @responsibilities Armazena registros de fauna separados dos indicadores visuais de solo (FieldObservations).
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, AnimalEcologyService.
 * @data FaunaSightings.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var FaunaSightingRepository = createRepository_('FAUNA_SIGHTINGS', 'Fauna sighting');

function componentContract_FaunaSightingRepository() {
  return {
    file: 'FaunaSightingRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
