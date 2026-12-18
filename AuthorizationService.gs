/**
 * @file AuthorizationService.gs
 * @description Autorização por permissões funcionais depois da identidade.
 * @responsibilities Decide se o usuário atual possui uma permissão 'entidade.ação'.
 * @integrations AuthService (monta as permissões), SessionService.
 * @data Usuário da sessão: role_code e permissions_json.
 * @security Falha fechada: sem sessão ou sem permissão, lança erro com code 'FORBIDDEN'.
 * @extension Adicionar permissões por propriedade/grupo quando necessário.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var AuthorizationService = {
  hasPermission: function(permissionCode, user) {
    if (!user) return false;
    if (user.role_code === 'ADMIN') return true;
    var permissions = JsonService.parse(user.permissions_json, []);
    return permissions.indexOf(permissionCode) !== -1;
  },

  assertPermission: function(permissionCode) {
    var user = SessionService.requireUser();
    if (!this.hasPermission(permissionCode, user)) {
      var error = new Error('Acesso negado: ' + permissionCode);
      error.code = 'FORBIDDEN';
      throw error;
    }
    return true;
  }
};

function componentContract_AuthorizationService() {
  return {
    file: 'AuthorizationService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
