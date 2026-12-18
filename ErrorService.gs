/**
 * @file ErrorService.gs
 * @description Normalização de erros para a camada RPC e interface.
 * @responsibilities Converte exceções em respostas previsíveis, com código e request id.
 * @integrations ResponseService, LoggingService, IdService, AppsScriptEntryPoints.
 * @data Código, mensagem pública e request id.
 * @security Erros de programação (TypeError, ReferenceError, etc.) viram mensagem genérica; o stack vai só para o log.
 *   Demais erros usam a mensagem em pt-BR escrita para o usuário.
 * @extension Adicionar catálogo de códigos traduzidos.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var ErrorService = {
  publicError: function(error, fallbackCode) {
    var err = error || {};
    var requestId = IdService.create('req');
    LoggingService.error(err, { requestId: requestId, code: fallbackCode || '' });

    var programmingErrors = ['TypeError', 'ReferenceError', 'SyntaxError', 'RangeError'];
    if (programmingErrors.indexOf(err.name) !== -1) {
      return { ok: false, code: fallbackCode || 'INTERNAL_ERROR', message: 'Erro interno. Informe o código ao suporte.', requestId: requestId };
    }
    return {
      ok: false,
      code: err.code || fallbackCode || 'APP_ERROR',
      message: err.message || 'Erro inesperado.',
      requestId: requestId
    };
  }
};

function componentContract_ErrorService() {
  return {
    file: 'ErrorService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
