/**
 * @file AuthService.gs
 * @description Autenticação contra a aba Users, em um de dois modos escolhidos pela Script Property AUTH_MODE.
 * @responsibilities Valida credenciais, aplica limite de tentativas (usuário e global) e monta permissões a partir da matriz RolePermissions.
 * @integrations UserRepository, RoleRepository, RolePermissionRepository, UserGroupRepository, SessionService, PasswordService, RateLimitService.
 * @data Users: password_plain (modo PLAINTEXT_SHEET, padrão do projeto) ou password_hash, password_salt, password_iterations (modo SHEET_HASH, opcional); active; role_id.
 * @security Mensagem genérica para usuário inexistente ou senha errada. Tentativas falhas são auditadas.
 *   PLAINTEXT_SHEET guarda a senha em texto claro na folha Users: quem lê a planilha lê as senhas. É o padrão do projeto.
 *   Os campos de senha nunca saem pelo RPC genérico (SCHEMA_META.sensitive), e não entram por apiCreate/apiUpdate.
 * @extension Implementar provider Google/IdP atrás da mesma interface login().
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var AuthService = {
  /** Modo ativo: Script Property AUTH_MODE ou o padrão de APP_CONFIG. Recusa valores desconhecidos. */
  mode: function() {
    var mode = EnvironmentService.authMode();
    if (APP_CONFIG.AUTH_MODES.indexOf(mode) === -1) {
      throw new Error('Modo de autenticação não suportado: ' + mode);
    }
    return mode;
  },

  /**
   * Campos da linha de Users que guardam a credencial no modo ativo.
   * O outro modo fica vazio, para não sobrar senha antiga quando o modo muda.
   */
  credentialFields: function(password) {
    var text = String(password);
    if (this.mode() === 'SHEET_HASH') {
      var hashed = PasswordService.hashPassword(text);
      return { password_plain: '', password_hash: hashed.hash, password_salt: hashed.salt, password_iterations: hashed.iterations };
    }
    return { password_plain: text, password_hash: '', password_salt: '', password_iterations: '' };
  },

  /** Confere a senha informada com a credencial guardada, no modo ativo. Nunca lança; senha vazia não confere. */
  credentialMatches: function(user, password) {
    var given = password === null || password === undefined ? '' : String(password);
    if (!user || given === '') return false;
    if (this.mode() === 'SHEET_HASH') {
      return PasswordService.verify(given, user.password_salt, user.password_hash, user.password_iterations);
    }
    var stored = user.password_plain === null || user.password_plain === undefined ? '' : String(user.password_plain);
    return stored !== '' && stored === given;
  },

  login: function(username, password) {
    this.mode(); // falha cedo se o modo configurado for desconhecido
    var normalized = String(username || '').trim();
    if (!normalized || password === null || password === undefined || String(password) === '') {
      throw new Error('Informe usuário e senha.');
    }

    var limits = APP_CONFIG.RATE_LIMIT;
    RateLimitService.assertAllowed('login:global', limits.LOGIN_GLOBAL, limits.LOGIN_GLOBAL_WINDOW_S);
    var rateScope = 'login:user:' + normalized.toLowerCase();
    RateLimitService.assertAllowed(rateScope, limits.LOGIN_PER_USER, limits.LOGIN_PER_USER_WINDOW_S);

    var user = UserRepository.findByUsername(normalized);
    var valid = !!user && this._isActive(user) && this.credentialMatches(user, password);
    if (!valid) {
      AuditService.record('LOGIN_FAILED', 'Users', user ? user.id : '', { username: normalized }, user ? user.id : '');
      throw new Error('Credenciais inválidas.');
    }

    RateLimitService.reset(rateScope);
    var safeUser = Object.assign(this._safeUser(user), this.contextoDoUsuario_(user));

    var session = SessionService.start(safeUser);
    UserRepository.update(user.id, { last_login_at: DateService.nowIso() });
    AuditService.record('LOGIN', 'Users', user.id, { role_code: safeUser.role_code }, user.id);
    return session;
  },

  /**
   * Troca a senha do próprio usuário: exige a senha atual, aplica a política de PasswordService
   * e grava a credencial do modo ativo (credentialFields).
   * Limitado pelo mesmo contador de tentativas do login (reiniciado após sucesso).
   */
  changePassword: function(userId, oldPassword, newPassword) {
    var limits = APP_CONFIG.RATE_LIMIT;
    var rateScope = 'password:user:' + userId;
    RateLimitService.assertAllowed(rateScope, limits.LOGIN_PER_USER, limits.LOGIN_PER_USER_WINDOW_S);

    var user = UserRepository.getById(userId);
    if (!user || !this._isActive(user)) {
      var inactive = new Error('Usuário inativo ou inexistente.');
      inactive.code = 'FORBIDDEN';
      throw inactive;
    }
    if (!this.credentialMatches(user, oldPassword)) {
      AuditService.record('PASSWORD_CHANGE_FAILED', 'Users', userId, {}, userId);
      var wrong = new Error('Senha atual incorreta.');
      wrong.code = 'INVALID_CREDENTIALS';
      throw wrong;
    }
    PasswordService.validate(String(newPassword || ''));
    if (String(newPassword) === String(oldPassword)) {
      var same = new Error('A nova senha deve ser diferente da atual.');
      same.code = 'VALIDATION';
      throw same;
    }

    var fields = this.credentialFields(String(newPassword));
    fields.must_change_password = false;
    UserRepository.update(userId, fields);
    // D-28: as outras sessões deste usuário caem; a sessão que trocou a senha continua válida.
    SessionService.revogaUsuario(userId);
    SessionService.renovaEpocaAtual(userId);
    RateLimitService.reset(rateScope);
    AuditService.record('PASSWORD_CHANGED', 'Users', userId, {}, userId);
    return { changed: true };
  },

  _isActive: function(user) {
    return isTrue(user.active);
  },

  /**
   * Papel, permissões e grupos de um usuário, lidos da planilha. Usado no login e na revalidação da sessão (D-28),
   * para que as duas partes apliquem a mesma regra.
   */
  contextoDoUsuario_: function(user) {
    var role = user.role_id ? RoleRepository.getById(user.role_id) : null;
    var roleCode = role ? role.code : '';
    var groupIds = UserGroupRepository.list({ user_id: user.id })
      .filter(function(link) { return isTrue(link.active); })
      .map(function(link) { return link.group_id; });
    return {
      role_code: roleCode,
      permissions_json: JsonService.stringify(this._permissionCodes(roleCode)),
      groupIds: groupIds,
      groupId: groupIds.length > 0 ? groupIds[0] : null,
      group_id: groupIds.length > 0 ? groupIds[0] : null
    };
  },

  /** Códigos 'entidade.ação' permitidos para o papel (matriz RolePermissions). */
  _permissionCodes: function(roleCode) {
    if (!roleCode) return [];
    return RolePermissionRepository.list({ role_code: roleCode })
      .filter(function(row) { return isTrue(row.allowed); })
      .map(function(row) { return row.entity + '.' + row.action; });
  },

  _safeUser: function(user) {
    var safeUser = Object.assign({}, user || {});
    ['password_hash', 'password_salt', 'password_iterations', 'password_plain', 'password', 'token'].forEach(function(key) {
      delete safeUser[key];
    });
    return safeUser;
  }
};

/** Interpreta booleanos vindos da planilha (TRUE/true/'true'). */
function isTrue(value) {
  return value === true || String(value).toLowerCase() === 'true';
}

/** Rótulo do modo de autenticação para a tela de Configurações (lido do servidor, não fixo na página). */
function authModeLabel_() {
  var mode = EnvironmentService.authMode();
  if (mode === 'PLAINTEXT_SHEET') return 'PLAINTEXT_SHEET (senha em texto plano, padrão do projeto)';
  if (mode === 'SHEET_HASH') return 'SHEET_HASH (opcional, senha com hash, fora do padrão do projeto)';
  return mode + ' (não suportado)';
}

function componentContract_AuthService() {
  return {
    file: 'AuthService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
