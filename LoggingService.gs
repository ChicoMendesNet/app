/**
 * @file LoggingService.gs
 * @description Registro técnico e funcional de operações do sistema.
 * @responsibilities Registra eventos no Logger e opcionalmente em AppEvents/AuditLogs.
 * @integrations Logger, SpreadsheetGateway, AuditService.
 * @data Eventos técnicos, sem credenciais.
 * @security Redige campos sensíveis antes do registro.
 * @extension Adicionar níveis DEBUG/INFO/WARN/ERROR por ambiente.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var LoggingService = {
  info: function(message, context) { Logger.log('[INFO] ' + message + ' ' + JsonService.stringify(context || {})); },
  warn: function(message, context) { Logger.log('[WARN] ' + message + ' ' + JsonService.stringify(context || {})); },
  error: function(error, context) { Logger.log('[ERROR] ' + (error && error.stack || error) + ' ' + JsonService.stringify(context || {})); }
};

function componentContract_LoggingService() {
  return {
    file: 'LoggingService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
