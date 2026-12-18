/**
 * @file SheetRegistry.gs
 * @description Catálogo estável das planilhas que representam as tabelas do sistema.
 * @responsibilities Evita strings de planilhas espalhadas e permite que SchemaService crie a base de dados.
 * @integrations SchemaService, SpreadsheetGateway, todos os repositories.
 * @data Nomes lógicos (chaves UPPER_SNAKE) e nomes físicos das planilhas.
 * @security Só permite acesso a planilhas conhecidas pelo catálogo: BaseRepositoryFactory lança erro para chaves desconhecidas.
 * @extension Adicionar uma linha aqui E uma entrada correspondente em SchemaService.SCHEMA.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var SHEET_NAMES = {
  USERS: 'Users', ROLES: 'Roles', PERMISSIONS: 'Permissions', ROLE_PERMISSIONS: 'RolePermissions',
  GROUPS: 'Groups', USER_GROUPS: 'UserGroups', MEMBERS: 'Members', AUDIT_LOGS: 'AuditLogs',
  PROPERTIES: 'Properties', PLOTS: 'Plots', AGROFORESTRY_SYSTEMS: 'AgroforestrySystems',
  SPECIES: 'Species', CROPS: 'Crops', SOIL_SAMPLES: 'SoilSamples', SOIL_LAYERS: 'SoilLayers',
  CHEMICAL_ANALYSES: 'ChemicalAnalyses', PHYSICAL_ANALYSES: 'PhysicalAnalyses',
  BIOLOGICAL_ANALYSES: 'BiologicalAnalyses', VISUAL_INDICATORS: 'VisualIndicators',
  VISUAL_ASSESSMENTS: 'VisualAssessments', FIELD_OBSERVATIONS: 'FieldObservations',
  MANAGEMENT_PRACTICES: 'ManagementPractices', FIRE_EVENTS: 'FireEvents',
  ENVIRONMENTAL_MONITORING: 'EnvironmentalMonitoring', TASKS: 'Tasks',
  HARVEST_RECORDS: 'HarvestRecords', PROCESSING_UNITS: 'ProcessingUnits',
  PROCESSING_BATCHES: 'ProcessingBatches', PRODUCTS: 'Products', STORAGE_UNITS: 'StorageUnits',
  STOCK_LOTS: 'StockLots', STOCK_MOVEMENTS: 'StockMovements', CUSTOMERS: 'Customers',
  SALES_ORDERS: 'SalesOrders', SALE_ITEMS: 'SaleItems', QUALITY_CHECKS: 'QualityChecks',
  PRICE_REFERENCES: 'PriceReferences', FAUNA_SIGHTINGS: 'FaunaSightings', DECISION_SCENARIOS: 'DecisionScenarios',
  LITERATURE_SOURCES: 'LiteratureSources', REVIEW_SEARCHES: 'ReviewSearches',
  COMPARISONS: 'Comparisons', RECOMMENDATIONS: 'Recommendations',
  DECISION_CRITERIA: 'DecisionCriteria', DECISION_ALTERNATIVES: 'DecisionAlternatives',
  DECISION_JUDGMENTS: 'DecisionJudgments', DECISION_RESULTS: 'DecisionResults',
  SETTINGS: 'Settings', APP_EVENTS: 'AppEvents',
  // Moeda social HR (novo_modulo.md)
  CURRENCY_ACCOUNTS: 'CurrencyAccounts', CURRENCY_LEDGER: 'CurrencyLedger', CURRENCY_CATALOG: 'CurrencyCatalog',
  CURRENCY_BONUS_RULES: 'CurrencyBonusRules', CURRENCY_EXCHANGES: 'CurrencyExchanges',
  CURRENCY_VERIFICATIONS: 'CurrencyVerifications', CURRENCY_DECISIONS: 'CurrencyDecisions', WATER_CIRCUITS: 'WaterCircuits',
  // Módulo Cerrado em Pé (aprimorar.md)
  NATIVE_AREAS: 'NativeAreas', CARBON_FACTORS: 'CarbonFactors', CARBON_INVENTORIES: 'CarbonInventories',
  STANDING_CHECKS: 'StandingChecks', EXTERNAL_ALERTS: 'ExternalAlerts',
  REWARD_PROGRAMS: 'RewardPrograms', REWARD_RULES: 'RewardRules', REWARD_ENROLLMENTS: 'RewardEnrollments',
  REWARD_CLAIMS: 'RewardClaims', REWARD_LEDGER: 'RewardLedger'
};

var SHEET_NAME_LIST = Object.keys(SHEET_NAMES).map(function(key) { return SHEET_NAMES[key]; });

function componentContract_SheetRegistry() {
  return {
    file: 'SheetRegistry.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
