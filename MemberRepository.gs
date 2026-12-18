/**
 * @file MemberRepository.gs
 * @description CRUD de membros da comunidade.
 */
var MemberRepository = createRepository_('MEMBERS', 'Members');

function componentContract_MemberRepository() {
  return { file: 'MemberRepository.gs', status: 'active', rootOnly: true, persistence: 'Google Sheets' };
}
