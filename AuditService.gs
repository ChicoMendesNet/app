/**
 * @file AuditService.gs
 * @description Auditoria funcional das operações de escrita, login e acessos negados.
 * @responsibilities Registra ator, ação, entidade, ID e payload redigido. Falhas de auditoria não derrubam a operação.
 * @integrations SpreadsheetGateway (abas AuditLogs e AppEvents), SessionService, LoggingService.
 * @data AuditLogs; AppEvents como fila de contingência.
 * @security Redige senhas, hashes e tokens antes de persistir.
 * @extension Adicionar retenção e exportação.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
/** Chaves que carregam credencial (senha, hash, salt, token, segredo), em qualquer profundidade do payload. */
var CHAVE_SEGREDO_ = /password|senha|token|secret|(^|_)hash$|(^|_)salt$/i;

/** Cópia do payload sem chaves de credencial, em objetos e listas aninhados (prompts.md §2, D-05). */
function redigeSegredos_(valor) {
  if (Array.isArray(valor)) return valor.map(redigeSegredos_);
  if (!valor || typeof valor !== 'object') return valor;
  var limpo = {};
  Object.keys(valor).forEach(function(chave) {
    if (!CHAVE_SEGREDO_.test(chave)) limpo[chave] = redigeSegredos_(valor[chave]);
  });
  return limpo;
}

var AuditService = {
  /**
   * @param {string} action - ex.: 'CREATE', 'UPDATE', 'DELETE', 'LOGIN', 'LOGOUT', 'SCOPE_VIOLATION'
   * @param {string} entity - nome da entidade ou aba
   * @param {string} entityId
   * @param {Object} payload
   * @param {string} [actorId] - id do usuário; padrão = usuário da sessão atual
   */
  record: function(action, entity, entityId, payload, actorId) {
    var safePayload = redigeSegredos_(payload || {});
    var actor = actorId !== undefined ? actorId : ((SessionService.currentUser() || {}).id || '');
    var row = {
      user_id: actor,
      action: action,
      entity: entity,
      entity_id: entityId || '',
      payload_json: JsonService.stringify(safePayload),
      created_at: DateService.nowIso()
    };
    try {
      SpreadsheetGateway.insert(SHEET_NAMES.AUDIT_LOGS, row);
    } catch (error) {
      LoggingService.error(error, { audit: action, entity: entity });
      try {
        SpreadsheetGateway.insert(SHEET_NAMES.APP_EVENTS, {
          event_type: 'AUDIT_FAILED', payload_json: JsonService.stringify(row), created_at: DateService.nowIso(), status: 'pending'
        });
      } catch (fallbackError) {
        LoggingService.error(fallbackError, { audit_fallback: action });
      }
    }
  }
};

function componentContract_AuditService() {
  return {
    file: 'AuditService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
