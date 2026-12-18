/**
 * @file AppCacheService.gs
 * @description Cache de curta duração para sessões e leituras de catálogo.
 * @responsibilities Reduz leituras repetidas mantendo a planilha como fonte de verdade.
 * @integrations CacheService, SessionService, repositories.
 * @data Sessões, catálogos e snapshots não críticos.
 * @security Não coloca passwords no cache; TTL curto e token aleatório.
 * @extension Adicionar invalidação por versão de schema.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var AppCacheService = {
  put: function(key, value, ttl) { CacheService.getScriptCache().put(key, JsonService.stringify(value), ttl || 300); },
  get: function(key, fallback) { var value = CacheService.getScriptCache().get(key); return value ? JsonService.parse(value, fallback) : fallback; },
  remove: function(key) { CacheService.getScriptCache().remove(key); }
};

function componentContract_AppCacheService() {
  return {
    file: 'AppCacheService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
