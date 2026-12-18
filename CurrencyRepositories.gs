/**
 * @file CurrencyRepositories.gs
 * @description Repositórios das abas da moeda social HR (contas, livro-razão, catálogo, bônus, trocas, verificações, decisões).
 * @responsibilities Dar a cada aba da moeda um repositório com a mesma interface dos demais (list, getById, create, update, remove).
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, UnitOfWorkService, serviços Currency*.
 * @data CurrencyAccounts, CurrencyLedger, CurrencyCatalog, CurrencyBonusRules, CurrencyExchanges, CurrencyVerifications, CurrencyDecisions.
 * @security Estes repositórios NÃO estão no EntityRegistry: apiList/apiCreate/apiUpdate/apiDelete/apiExportCsv não os alcançam.
 *   Só os serviços Currency* escrevem neles (teste estrutural T13.10); cada aba tem os arquivos autorizados listados no teste.
 * @extension Para uma aba nova da moeda: SheetRegistry, SchemaService.SCHEMA e um repositório aqui.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var CurrencyAccountRepository = createRepository_('CURRENCY_ACCOUNTS', 'CurrencyAccount');
var CurrencyLedgerRepository = createRepository_('CURRENCY_LEDGER', 'CurrencyLedger');
var CurrencyCatalogRepository = createRepository_('CURRENCY_CATALOG', 'CurrencyCatalog');
var CurrencyBonusRuleRepository = createRepository_('CURRENCY_BONUS_RULES', 'CurrencyBonusRule');
var CurrencyExchangeRepository = createRepository_('CURRENCY_EXCHANGES', 'CurrencyExchange');
var CurrencyVerificationRepository = createRepository_('CURRENCY_VERIFICATIONS', 'CurrencyVerification');
var CurrencyDecisionRepository = createRepository_('CURRENCY_DECISIONS', 'CurrencyDecision');
/** Parâmetros MS_* da moeda ficam na aba Settings (CurrencyConfigService é quem os escreve, por decisão aplicada). */
var CurrencySettingRepository = createRepository_('SETTINGS', 'CurrencySetting');

function componentContract_CurrencyRepositories() {
  return {
    file: 'CurrencyRepositories.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
