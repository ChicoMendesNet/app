/**
 * @file NormalizationService.gs
 * @description Normalização de texto, enumerações e estruturas de entrada.
 * @responsibilities Padroniza códigos de entidades, nomes de indicadores, estados e valores vazios.
 * @integrations ValidationService, QueryService, repositories.
 * @data Strings de entrada e enumeradores de domínio.
 * @security Remove espaços acidentais sem ocultar conteúdo ao usuário.
 * @extension Adicionar dicionário multilingue de domínios.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var NormalizationService = {
  text: function(value) { return value === null || value === undefined ? '' : String(value).trim(); },
  code: function(value) { return this.text(value).toLowerCase().replace(/\s+/g, '_'); },
  blankToNull: function(value) { return this.text(value) === '' ? null : value; }
};

function componentContract_NormalizationService() {
  return {
    file: 'NormalizationService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
