/**
 * @file EnvironmentService.gs
 * @description Leitura validada das propriedades do script que funcionam como ambiente.
 * @responsibilities Obtém SPREADSHEETS_ID e parâmetros sem espalhar PropertiesService pelo código.
 * @integrations PropertiesService, AppConfig, SpreadsheetGateway.
 * @data Script Properties: SPREADSHEETS_ID, AUTH_MODE, SESSION_TTL_SECONDS, SESSION_MAX_SECONDS e SESSION_REVALIDATE_SECONDS.
 * @security Falha fechada quando SPREADSHEETS_ID não está configurado.
 * @extension Suportar diferentes ambientes com prefixos DEV/TEST/PROD.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var EnvironmentService = {
  get: function(key, fallback) {
    var value = PropertiesService.getScriptProperties().getProperty(key);
    return value === null || value === '' ? fallback : value;
  },
  require: function(key) {
    var value = this.get(key, null);
    if (value === null) throw new Error('Script Property obrigatória não configurada: ' + key);
    return value;
  },
  spreadsheetId: function() {
    return this.require(APP_CONFIG.PROPERTY_KEYS.SPREADSHEETS_ID);
  },
  authMode: function() {
    return this.get(APP_CONFIG.PROPERTY_KEYS.AUTH_MODE, APP_CONFIG.AUTH_MODE);
  },
  sessionTtl: function() {
    return Number(this.get(APP_CONFIG.PROPERTY_KEYS.SESSION_TTL_SECONDS, APP_CONFIG.SESSION_TTL_SECONDS));
  },
  /** Valor inválido (não numérico ou não positivo) volta ao padrão: sem isso, NaN desligaria a idade máxima. */
  sessionMaxSeconds: function() {
    var valor = Number(this.get(APP_CONFIG.PROPERTY_KEYS.SESSION_MAX_SECONDS, APP_CONFIG.SESSION_MAX_SECONDS));
    return valor > 0 ? valor : APP_CONFIG.SESSION_MAX_SECONDS;
  },
  sessionRevalidateSeconds: function() {
    var valor = Number(this.get(APP_CONFIG.PROPERTY_KEYS.SESSION_REVALIDATE_SECONDS, APP_CONFIG.SESSION_REVALIDATE_SECONDS));
    return valor > 0 ? valor : APP_CONFIG.SESSION_REVALIDATE_SECONDS;
  }
};

function componentContract_EnvironmentService() {
  return {
    file: 'EnvironmentService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
