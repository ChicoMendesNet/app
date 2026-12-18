/**
 * @file RewardRuleRepository.gs
 * @description Repository CRUD de RewardRules (regras de valor versionadas por programa).
 * @responsibilities CRUD de RewardRules via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data RewardRules (aba readonly, escrita apenas por RewardService).
 * @security Readonly via RPC; só RewardService escreve. Regra vigente exige decision_id.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var RewardRuleRepository = createRepository_('REWARD_RULES', 'RewardRule');

function componentContract_RewardRuleRepository() {
  return {
    file: 'RewardRuleRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
