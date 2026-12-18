/**
 * @file RewardClaimRepository.gs
 * @description Repository CRUD de RewardClaims (apuração do direito de cada gleba por período).
 * @responsibilities CRUD de RewardClaims via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data RewardClaims (aba readonly, escrita apenas por RewardService). Dinheiro em centavos inteiros.
 * @security Readonly via RPC; só RewardService escreve. Quatro olhos: conferir, aprovar e pagar por pessoas diferentes.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var RewardClaimRepository = createRepository_('REWARD_CLAIMS', 'RewardClaim');

function componentContract_RewardClaimRepository() {
  return {
    file: 'RewardClaimRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
