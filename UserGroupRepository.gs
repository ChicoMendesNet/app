/**
 * @file UserGroupRepository.gs
 * @description CRUD de vínculo usuário-grupo.
 */
var UserGroupRepository = createRepository_('USER_GROUPS', 'UserGroups');

function componentContract_UserGroupRepository() {
  return { file: 'UserGroupRepository.gs', status: 'active', rootOnly: true, persistence: 'Google Sheets' };
}
