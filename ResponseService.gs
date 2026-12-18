/**
 * @file ResponseService.gs
 * @description Contrato de resposta uniforme para a camada client-side.
 * @responsibilities Padroniza sucesso, erros e metadados.
 * @integrations ErrorService, RequestService, AppsScriptEntryPoints.
 * @data Respostas JSON serializáveis.
 * @security Não expõe detalhes internos por defeito.
 * @extension Adicionar paginação e links HATEOAS se necessário.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var ResponseService = {
  ok: function(data, meta) { return { ok: true, data: data, meta: meta || {} }; },
  fail: function(error, code) { return ErrorService.publicError(error, code); }
};

function componentContract_ResponseService() {
  return {
    file: 'ResponseService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
