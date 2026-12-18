/**
 * @file RewardLedgerRepository.gs
 * @description Repository CRUD de RewardLedger (livro de pagamentos em R$, encadeado por hash).
 * @responsibilities CRUD de RewardLedger via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data RewardLedger (aba readonly, escrita apenas por RewardLedgerService). Livro só cresce: correção é estorno.
 * @security Readonly via RPC. Sem nome, CPF, chave PIX ou banco: o beneficiário é um id opaco.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var RewardLedgerRepository = createRepository_('REWARD_LEDGER', 'RewardLedger');

function componentContract_RewardLedgerRepository() {
  return {
    file: 'RewardLedgerRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
