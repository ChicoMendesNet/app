/**
 * @file RewardEnrollmentRepository.gs
 * @description Repository CRUD de RewardEnrollments (adesão da família a um programa, por gleba).
 * @responsibilities CRUD de RewardEnrollments via SpreadsheetGateway.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, SheetRegistry.
 * @data RewardEnrollments (aba readonly, escrita apenas por RewardService). Sem chave PIX, banco ou CPF (L17).
 * @security Readonly via RPC; só RewardService escreve. A adesão é assinatura do hash dos termos.
 * @extension Padrão BaseRepositoryFactory.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var RewardEnrollmentRepository = createRepository_('REWARD_ENROLLMENTS', 'RewardEnrollment');

function componentContract_RewardEnrollmentRepository() {
  return {
    file: 'RewardEnrollmentRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
