/**
 * @file BaseRepositoryFactory.gs
 * @description Fábrica de repositories CRUD com fonte de dados exclusivamente em Sheets.
 * @responsibilities Gera list, getById, create, update e remove com a mesma política.
 * @integrations SpreadsheetGateway, SheetRegistry.
 * @data Qualquer tabela declarada em SheetRegistry e SchemaService.
 * @security Não aceita chaves fora do SHEET_NAMES; a chave é resolvida no momento da chamada, não na carga.
 * @extension Adicionar hooks before/after por entidade.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
function resolveRepositorySheetName_(sheetKey) {
  if (typeof SHEET_NAMES === 'undefined' || !Object.prototype.hasOwnProperty.call(SHEET_NAMES, sheetKey)) {
    throw new Error('Chave de planilha desconhecida: ' + sheetKey);
  }
  return SHEET_NAMES[sheetKey];
}

function createRepository_(sheetKey, label) {
  return {
    label: label,
    sheetKey: sheetKey,
    list: function(filters) { return SpreadsheetGateway.list(resolveRepositorySheetName_(sheetKey), filters || {}); },
    getById: function(id) { return SpreadsheetGateway.getById(resolveRepositorySheetName_(sheetKey), id); },
    create: function(payload) { return SpreadsheetGateway.insert(resolveRepositorySheetName_(sheetKey), payload || {}); },
    update: function(id, payload) { return SpreadsheetGateway.update(resolveRepositorySheetName_(sheetKey), id, payload || {}); },
    remove: function(id) { return SpreadsheetGateway.remove(resolveRepositorySheetName_(sheetKey), id); }
  };
}

var BaseRepositoryFactory = { createRepository: createRepository_, resolveSheetName: resolveRepositorySheetName_ };

function componentContract_BaseRepositoryFactory() {
  return {
    file: 'BaseRepositoryFactory.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
