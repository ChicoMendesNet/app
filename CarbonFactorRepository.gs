/**
 * @file CarbonFactorRepository.gs
 * @description Repository CRUD de CarbonFactors (fatores de carbono versionados com fonte).
 * @responsibilities CRUD de CarbonFactors via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data CarbonFactors (aba readonly, escrita apenas por CarbonService).
 * @security Readonly via RPC; só CarbonService escreve. Fator vigente exige fonte_id e decision_id.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var CarbonFactorRepository = createRepository_('CARBON_FACTORS', 'CarbonFactor');

function componentContract_CarbonFactorRepository() {
  return {
    file: 'CarbonFactorRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
