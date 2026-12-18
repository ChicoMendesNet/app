/**
 * @file RateLimitService.gs
 * @description Limite de tentativas por chave (login por usuário e global).
 * @responsibilities Conta tentativas em janela de tempo e permite zerar a chave após sucesso.
 * @integrations AppCacheService, AuthService.
 * @data Chaves 'rate:<escopo>' no CacheService.
 * @security Contagem por chave; a checagem e o incremento ocorrem no mesmo ramo. Limite global impede spraying.
 *   Cache não é transacional: o limite é aproximado sob concorrência extrema.
 * @extension Adicionar alertas para administradores quando o limite global for atingido.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var RateLimitService = {
  assertAllowed: function(scope, limit, windowSeconds) {
    var key = 'rate:' + scope;
    var count = Number(AppCacheService.get(key, 0));
    if (count >= (limit || 10)) {
      var error = new Error('Muitas tentativas. Aguarde alguns minutos e tente novamente.');
      error.code = 'RATE_LIMITED';
      throw error;
    }
    AppCacheService.put(key, count + 1, windowSeconds || 60);
    return true;
  },

  reset: function(scope) {
    AppCacheService.remove('rate:' + scope);
  }
};

function componentContract_RateLimitService() {
  return {
    file: 'RateLimitService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
