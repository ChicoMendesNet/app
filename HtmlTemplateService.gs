/**
 * @file HtmlTemplateService.gs
 * @description Renderização de templates HTML e includes de componentes na raiz.
 * @responsibilities Serve Index e inclui parciais HTML sem criar subpastas. Toda parcial é avaliada como template (exceto as listadas em STATIC_PARTIALS_).
 * @integrations HtmlService, AppsScriptEntryPoints, todos os .html.
 * @data Contexto de template e fragmentos HTML.
 * @security Escaping padrão do HtmlService; dados entram só por contexto controlado. Moldura sem ALLOWALL.
 * @extension Adicionar CSP e nonce se forem usados scripts inline.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var HtmlTemplateService = {
  render: function(templateName, model) {
    var template = HtmlService.createTemplateFromFile(templateName);
    Object.keys(model || {}).forEach(function(key) { template[key] = model[key]; });
    return template.evaluate()
      .setTitle(APP_CONFIG.NAME)
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
  }
};

/** Parciais sem nenhum scriptlet e muito grandes: lidas direto, sem compilar como template. */
var STATIC_PARTIALS_ = { BrandLogoBase64: true };

/**
 * Inclui uma parcial. Toda parcial é avaliada como template, então scriptlets (<?!= ... ?>) aninhados funcionam.
 * Não dá para decidir "estática ou não" olhando o getContent() de createHtmlOutputFromFile: a checagem por '<?'
 * falhava e o AppShell saía cru na tela (os include_ aparecendo como texto). Por isso só a lista STATIC_PARTIALS_
 * pula a avaliação, e erros de avaliação sobem em vez de cair para o texto bruto.
 * Chamada pelos templates como include_('Nome').
 */
function include_(filename) {
  if (STATIC_PARTIALS_[filename]) return HtmlService.createHtmlOutputFromFile(filename).getContent();
  return HtmlService.createTemplateFromFile(filename).evaluate().getContent();
}

function componentContract_HtmlTemplateService() {
  return {
    file: 'HtmlTemplateService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
