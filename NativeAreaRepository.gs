/**
 * @file NativeAreaRepository.gs
 * @description Repository CRUD de NativeAreas (glebas de vegetação nativa ou em restauração).
 * @responsibilities CRUD de NativeAreas via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data NativeAreas (aba com escopo por grupo).
 * @security O grupo vem da propriedade, não do cliente. geo_status e geo_issues_json são serverManaged.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var NativeAreaRepository = createRepository_('NATIVE_AREAS', 'NativeArea');

function componentContract_NativeAreaRepository() {
  return {
    file: 'NativeAreaRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
