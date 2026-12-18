/**
 * @file ImportStoreService.gs
 * @description Guarda resultados de análises calculadas offline (Python) no cache e nas propriedades do script.
 * @responsibilities Cache de 6 horas mais persistência em pedaços de ScriptProperties; leitura com reabastecimento do cache.
 * @integrations AppCacheService, PropertiesService, JsonService, NcaSemService, IqsSmafService.
 * @data Resumos JSON de NCA, SEM, fsQCA e IQS-SMAF (nunca dados pessoais).
 * @security Só recebe resumos já validados pelos serviços de importação; endpoints exigem sessão e permissão.
 * @extension Para resultados maiores que MAX_PERSISTED_CHARS, mover para uma aba de planilha.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var ImportStoreService = (function() {
  // ScriptProperties aceita ~9 KB por valor e ~500 KB no total: o resumo vai em pedaços de CHUNK_SIZE caracteres
  // (chave_0, chave_1, ...), com a contagem na chave principal. Acima de MAX_PERSISTED_CHARS fica só no cache.
  var CHUNK_SIZE = 3000;
  var MAX_PERSISTED_CHARS = 150000;
  var CACHE_TTL_SECONDS = 21600; // 6 horas

  function removeProperty(propertyKey) {
    var props = PropertiesService.getScriptProperties();
    var count = Number(props.getProperty(propertyKey));
    if (isFinite(count) && count > 0) {
      for (var i = 0; i < count; i++) props.deleteProperty(propertyKey + '_' + i);
    }
    props.deleteProperty(propertyKey);
  }

  function writeChunks(propertyKey, json) {
    var props = PropertiesService.getScriptProperties();
    removeProperty(propertyKey);
    var count = Math.ceil(json.length / CHUNK_SIZE);
    for (var i = 0; i < count; i++) {
      props.setProperty(propertyKey + '_' + i, json.substr(i * CHUNK_SIZE, CHUNK_SIZE));
    }
    props.setProperty(propertyKey, String(count));
  }

  function readChunks(propertyKey) {
    var props = PropertiesService.getScriptProperties();
    var head = props.getProperty(propertyKey);
    if (!head) return null;
    if (head.charAt(0) === '{') return JsonService.parse(head, null); // formato antigo: JSON inteiro no valor
    var count = Number(head);
    if (!isFinite(count) || count < 1) return null;
    var parts = [];
    for (var i = 0; i < count; i++) {
      var part = props.getProperty(propertyKey + '_' + i);
      if (part === null || part === undefined) return null; // pedaço faltando: descarta
      parts.push(part);
    }
    return JsonService.parse(parts.join(''), null);
  }

  /** Resumo guardado: cache primeiro, depois propriedades (e reabastece o cache). */
  function get(cacheKey, propertyKey) {
    try {
      var cached = AppCacheService.get(cacheKey, null);
      if (cached) return cached;
    } catch (e) {
      // Ignora falha de cache e tenta propriedades
    }
    try {
      if (propertyKey) {
        var persisted = readChunks(propertyKey);
        if (persisted) {
          try { AppCacheService.put(cacheKey, persisted, CACHE_TTL_SECONDS); } catch (e2) { /* cache cheio: segue sem */ }
          return persisted;
        }
      }
    } catch (e) {
      // Fallback gracioso
    }
    return null;
  }

  /**
   * Guarda o resumo no cache e nas propriedades.
   * @return {{cache: boolean, persistente: boolean}}
   */
  function put(cacheKey, propertyKey, summary) {
    var result = { cache: false, persistente: false };
    try {
      AppCacheService.put(cacheKey, summary, CACHE_TTL_SECONDS);
      result.cache = true;
    } catch (e) {
      // Continua para tentar propriedades
    }
    try {
      if (propertyKey) {
        var json = JsonService.stringify(summary);
        if (json.length <= MAX_PERSISTED_CHARS) {
          writeChunks(propertyKey, json);
          result.persistente = true;
        } else {
          removeProperty(propertyKey);
        }
      }
    } catch (e) {
      // Falha não impeditiva
    }
    return result;
  }

  /** Apaga do cache e das propriedades. */
  function remove(cacheKey, propertyKey) {
    if (cacheKey) AppCacheService.remove(cacheKey);
    if (propertyKey) removeProperty(propertyKey);
  }

  return { get: get, put: put, remove: remove, removeProperty: removeProperty };
})();

function componentContract_ImportStoreService() {
  return {
    file: 'ImportStoreService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'CacheService + ScriptProperties (em pedaços)'
  };
}
