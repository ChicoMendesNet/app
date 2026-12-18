/**
 * @file IdService.gs
 * @description Geração de identificadores e chaves técnicas portáveis.
 * @responsibilities Cria IDs únicos sem depender de linhas ou posições na planilha.
 * @integrations Utilities, SpreadsheetGateway, repositories.
 * @data IDs string e timestamps.
 * @security Não expõe tokens de sessão nem dados sensíveis.
 * @extension Adicionar UUID com prefixo por entidade se necessário.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var IdService = {
  create: function(prefix) {
    return (prefix || 'id') + '_' + Utilities.getUuid().replace(/-/g, '').slice(0, 24);
  }
};

function componentContract_IdService() {
  return {
    file: 'IdService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
