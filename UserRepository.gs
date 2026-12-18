/**
 * @file UserRepository.gs
 * @description Repository CRUD da entidade User.
 * @responsibilities Lista, consulta, cria, atualiza e remove registros da aba Users.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, AuthService.
 * @data Users e relações por ID.
 * @security Busca de usuário por igualdade exata, sem diferença de maiúsculas.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var UserRepository = createRepository_('USERS', 'User');

UserRepository.findByUsername = function(username) {
  var wanted = String(username || '').trim().toLowerCase();
  if (!wanted) return null;
  return SpreadsheetGateway.list(SHEET_NAMES.USERS, {})
    .find(function(user) { return String(user.username || '').trim().toLowerCase() === wanted; }) || null;
};

function componentContract_UserRepository() {
  return {
    file: 'UserRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
