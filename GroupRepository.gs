/**
 * @file GroupRepository.gs
 * @description CRUD de grupos comunitários.
 */
var GroupRepository = createRepository_('GROUPS', 'Groups');

function componentContract_GroupRepository() {
  return { file: 'GroupRepository.gs', status: 'active', rootOnly: true, persistence: 'Google Sheets' };
}
