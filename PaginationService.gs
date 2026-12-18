/**
 * @file PaginationService.gs
 * @description Paginação uniforme de listas provenientes da planilha.
 * @responsibilities Aplica page, pageSize, total e hasNext sem trazer mais dados do que o necessário na UI.
 * @integrations QueryService, SpreadsheetGateway, UI.
 * @data Registros e metadados de paginação.
 * @security Limita pageSize ao máximo configurado.
 * @extension Adicionar paginação por cursor para planilhas muito grandes.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var PaginationService = {
  apply: function(rows, page, pageSize) {
    var requested = Number(pageSize);
    var size = Math.min(requested > 0 ? Math.floor(requested) || 1 : APP_CONFIG.LIST_PAGE_SIZE, APP_CONFIG.MAX_PAGE_SIZE);
    var current = Math.max(Number(page) || 1, 1);
    var start = (current - 1) * size;
    return { rows: rows.slice(start, start + size), page: current, pageSize: size, total: rows.length, hasNext: start + size < rows.length };
  }
};

function componentContract_PaginationService() {
  return {
    file: 'PaginationService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
