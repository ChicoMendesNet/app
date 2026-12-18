/**
 * @file RewardProgramRepository.gs
 * @description Repository CRUD de RewardPrograms (programas de recompensa: financiador, orçamento e termos).
 * @responsibilities CRUD de RewardPrograms via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data RewardPrograms (aba readonly, escrita apenas por RewardService).
 * @security Readonly via RPC; só RewardService escreve. Programa só abre com termos completos (L06).
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var RewardProgramRepository = createRepository_('REWARD_PROGRAMS', 'RewardProgram');

function componentContract_RewardProgramRepository() {
  return {
    file: 'RewardProgramRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
