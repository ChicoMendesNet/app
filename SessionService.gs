/**
 * @file SessionService.gs
 * @description Sessões server-side com renovação deslizante do TTL e conferência do usuário a cada uso.
 * @responsibilities Cria token aleatório, guarda contexto mínimo, resolve o usuário atual e revoga sessões
 *   (por usuário ou para todos, quando papéis e permissões mudam).
 * @integrations AppCacheService, IdService, EnvironmentService, AuditService, AuthService, UserRepository, PropertiesService.
 * @data Token de sessão e contexto do usuário (id, papel, permissões, grupos), mais issued_at, checked_at e as épocas
 *   de revogação. Nunca a senha.
 * @security Token não previsível, enviado pelo cliente em cada RPC, expira por inatividade e some no logout.
 *   D-28: além da inatividade, a sessão tem idade máxima (SESSION_MAX_SECONDS), é recusada quando a época de revogação do
 *   usuário ou a global muda, e a cada SESSION_REVALIDATE_SECONDS o usuário é relido da planilha (desativado ou sem
 *   existir => sessão recusada; papel, grupos e permissões são recalculados).
 * @extension Trocar por identidade Google/IdP quando a autenticação for delegada.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var SessionService = {
  /** Token ativo registrado pelo entrypoint antes de cada operação RPC. */
  _activeToken: null,
  _key: function(token) { return 'session:' + token; },
  /** Época de revogação em Script Properties: SESSION_EPOCH_<userId>, ou SESSION_EPOCH_GLOBAL para papéis e permissões. */
  _epochKey: function(scope) { return 'SESSION_EPOCH_' + scope; },

  epochOf_: function(scope) {
    return Number(PropertiesService.getScriptProperties().getProperty(this._epochKey(scope))) || 0;
  },

  start: function(user) {
    var token = IdService.create('session');
    var agora = Date.now();
    var sessionUser = Object.assign({}, user, { permissions_json: user.permissions_json || '[]' });
    ['password_hash', 'password_salt', 'password_iterations', 'password_plain', 'password', 'token'].forEach(function(key) {
      delete sessionUser[key];
    });
    sessionUser.issued_at = agora;
    sessionUser.checked_at = agora;
    sessionUser.epoch = this.epochOf_(String(user.id));
    sessionUser.global_epoch = this.epochOf_('GLOBAL');
    AppCacheService.put(this._key(token), sessionUser, EnvironmentService.sessionTtl());
    return { ok: true, token: token, user: sessionUser };
  },

  /** Retorna o usuário, conferindo a sessão (D-28), e renova o TTL (expiração por inatividade). */
  currentUser: function(token) {
    var t = token || this._activeToken;
    if (!t) return null;
    var user = AppCacheService.get(this._key(t), null);
    if (!user) return null;
    var valida = this.revalida_(user);
    if (!valida) {
      AppCacheService.remove(this._key(t));
      return null;
    }
    AppCacheService.put(this._key(t), valida, EnvironmentService.sessionTtl());
    return valida;
  },

  /**
   * Confere a sessão antes de devolvê-la: idade máxima desde o login, época de revogação do usuário e do papel e,
   * a cada SESSION_REVALIDATE_SECONDS, o cadastro na planilha (que pode ter sido editada à mão). Devolve a sessão
   * atualizada, ou null quando ela deve ser recusada.
   */
  revalida_: function(user) {
    var agora = Date.now();
    if (agora - Number(user.issued_at || 0) > EnvironmentService.sessionMaxSeconds() * 1000) return null;
    if (Number(user.epoch) !== this.epochOf_(String(user.id))) return null;
    if (Number(user.global_epoch) !== this.epochOf_('GLOBAL')) return null;
    if (agora - Number(user.checked_at || 0) < EnvironmentService.sessionRevalidateSeconds() * 1000) return user;
    var atual = UserRepository.getById(user.id);
    if (!atual || !isTrue(atual.active)) return null;
    return Object.assign({}, user, AuthService.contextoDoUsuario_(atual), { checked_at: agora });
  },

  requireUser: function(token) {
    var user = this.currentUser(token);
    if (!user) {
      var error = new Error('Sessão expirada.');
      error.code = 'SESSION_EXPIRED';
      throw error;
    }
    return user;
  },

  /** Derruba as sessões do usuário na próxima chamada (desativação, troca de papel, grupo ou senha). */
  revogaUsuario: function(userId) {
    if (userId) this.incrementaEpoca_(String(userId));
  },

  /** Derruba todas as sessões (mudança em papéis ou na matriz de permissões). */
  revogaTodos: function() {
    this.incrementaEpoca_('GLOBAL');
  },

  incrementaEpoca_: function(scope) {
    PropertiesService.getScriptProperties().setProperty(this._epochKey(scope), String(this.epochOf_(scope) + 1));
  },

  /** Quem acabou de trocar a própria senha continua logado: a sessão atual adota a época nova do usuário. */
  renovaEpocaAtual: function(userId) {
    var t = this._activeToken;
    var user = t ? AppCacheService.get(this._key(t), null) : null;
    if (!user || String(user.id) !== String(userId)) return;
    user.epoch = this.epochOf_(String(user.id));
    AppCacheService.put(this._key(t), user, EnvironmentService.sessionTtl());
  },

  logout: function(token) {
    var t = token || this._activeToken;
    var user = this.currentUser(t);
    if (user) AuditService.record('LOGOUT', 'Users', user.id, { username: user.username || '' }, user.id);
    if (t) AppCacheService.remove(this._key(t));
    this._activeToken = null;
    return { ok: true };
  }
};

function componentContract_SessionService() {
  return {
    file: 'SessionService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
