/**
 * @file ExportService.gs
 * @description Exportação controlada de dados e relatórios para CSV/JSON.
 * @responsibilities Converte conjuntos autorizados em artefactos exportáveis sem acessar a planilha na UI.
 * @integrations QueryService, AuthorizationService, Utilities, ReportService.
 * @data Linhas de entidades autorizadas e metadados do export.
 * @security Verifica permissão e redige campos sensíveis, incluindo password_plain.
 * @extension Adicionar PDF/Docs e filtros por propriedade.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var ExportService = {
  /** Células que começam com = + - @ viram fórmula no Excel/Sheets; o apóstrofo mantém o texto como texto. */
  csvCell_: function(value) {
    var text = String(value === undefined || value === null ? '' : value);
    if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+([.,]\d+)?$/.test(text)) text = "'" + text;
    return '"' + text.replace(/"/g, '""') + '"';
  },

  /** Todas as linhas da entidade (a listagem é paginada), respeitando permissão e escopo do QueryService. */
  allRows_: function(entity, filters) {
    var rows = [];
    var page = 1;
    var result;
    do {
      result = QueryService.list(entity, filters || {}, { page: page, pageSize: APP_CONFIG.MAX_PAGE_SIZE });
      rows = rows.concat(Array.isArray(result) ? result : result.rows);
      page++;
    } while (result && !Array.isArray(result) && result.hasNext);
    return rows;
  },

  /** CSV como texto, para a página baixar: { filename, content, rows }. */
  csvText: function(entity, filters) {
    var blob = this.toCsv(entity, filters);
    var conteudo = blob.getDataAsString ? blob.getDataAsString() : String(blob.content || '');
    var linhas = conteudo ? conteudo.split('\n').length - 1 : 0;
    return { filename: entity + '.csv', content: conteudo, rows: linhas };
  },

  toCsv: function(entity, filters) {
    AuthorizationService.assertPermission(entity + '.read');
    var rows = this.allRows_(entity, filters).map(function(row) {
      var copy = Object.assign({}, row);
      delete copy.password_plain;
      return copy;
    });
    if (!rows.length) return Utilities.newBlob('', 'text/csv', entity + '.csv');
    var self = this;
    var headers = Object.keys(rows[0]).filter(function(key) { return key !== '_rowNumber'; });
    var csv = [headers.join(',')].concat(rows.map(function(row) {
      return headers.map(function(header) { return self.csvCell_(row[header]); }).join(',');
    })).join('\n');
    return Utilities.newBlob(csv, 'text/csv', entity + '.csv');
  }
};

function componentContract_ExportService() {
  return {
    file: 'ExportService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
