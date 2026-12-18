/**
 * @file JsonService.gs
 * @description Serialização segura de campos compostos armazenados em células.
 * @responsibilities Lê e escreve JSON de micronutrientes, pesos, scores e payloads.
 * @integrations JSON, ValidationService, repositories.
 * @data Campos *_json e payloads de auditoria.
 * @security Trata JSON inválido como erro de validação, sem executar conteúdo.
 * @extension Adicionar limites de tamanho e compressão se necessário.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var JsonService = {
  parse: function(value, fallback) {
    if (value === null || value === undefined || value === '') return fallback === undefined ? {} : fallback;
    try { return JSON.parse(value); } catch (err) { throw new Error('JSON inválido: ' + err.message); }
  },
  stringify: function(value) { return JSON.stringify(value === undefined ? {} : value); }
};

function componentContract_JsonService() {
  return {
    file: 'JsonService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
