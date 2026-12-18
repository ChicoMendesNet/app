/**
 * @file RolePermissionRepository.gs
 * @description CRUD de matriz role × permissão.
 */
var RolePermissionRepository = createRepository_('ROLE_PERMISSIONS', 'RolePermissions');

function componentContract_RolePermissionRepository() {
  return { file: 'RolePermissionRepository.gs', status: 'active', rootOnly: true, persistence: 'Google Sheets' };
}
