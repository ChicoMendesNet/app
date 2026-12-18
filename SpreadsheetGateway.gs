/**
 * @file SpreadsheetGateway.gs
 * @description Gateway único de persistência CRUD na Google Spreadsheet configurada.
 * @responsibilities Abre a planilha por SPREADSHEETS_ID, mapeia colunas pelo cabeçalho real, completa colunas do schema,
 *   filtra com igualdade exata, insere, atualiza, faz exclusão lógica e executa transações.
 * @integrations EnvironmentService, SchemaService, AppLockService, DateService, IdService, LoggingService.
 * @data Todas as abas de domínio e auditoria.
 * @security Lock em toda escrita; nenhuma escrita fora de transação ou lock; exclusão é lógica (deleted_at).
 *   Não chame AuditService dentro de transaction(): o lock de script não é reentrante.
 * @cache Por execução: planilha, abas, cabeçalhos e registros são lidos uma vez e invalidados a cada escrita.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var SpreadsheetGateway = (function() {
  var BASE_COLUMNS = ['deleted_at'];
  var SYSTEM_KEYS = ['id', 'created_at', 'updated_at', 'deleted_at', '_rowNumber'];
  // password_plain é texto: sem isso a planilha converte senhas numéricas e perde zeros à esquerda.
  var TEXT_COLUMN = /^(id|.*_id|cpf|phone|cep|dap_caf|sample_code|code|password_plain|hash|prev_hash|details_hash|content_hash|coefficients_json|trees_json|car_ref|tenure_ref|contract_ref|cnpsa_ref|payment_ref|period)$/;
  var FORMULA_START = /^[=+\-@]/;
  var state = null;

  function reset() { state = { ss: null, sheets: {} }; }
  function store() { if (!state) reset(); return state; }

  function spreadsheet() {
    var st = store();
    if (!st.ss) st.ss = SpreadsheetApp.openById(EnvironmentService.spreadsheetId());
    return st.ss;
  }

  function expectedHeaders(name) {
    var base = SchemaService.headers(name);
    if (!base.length) throw new Error('Planilha fora do schema: ' + name);
    return base.concat(BASE_COLUMNS.filter(function(column) { return base.indexOf(column) === -1; }));
  }

  function readHeaders(sheet) {
    var lastColumn = sheet.getLastColumn();
    if (lastColumn === 0) return [];
    var headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0].map(function(value) { return String(value).trim(); });
    while (headers.length && headers[headers.length - 1] === '') headers.pop();
    return headers;
  }

  function ensureColumns(sheet, needed) {
    var available = sheet.getMaxColumns();
    if (available < needed) sheet.insertColumnsAfter(available, needed - available);
  }

  function applyTextFormat(sheet, columns, startIndex) {
    columns.forEach(function(column, offset) {
      if (!TEXT_COLUMN.test(column)) return;
      var rows = Math.max(1, sheet.getMaxRows() - 1);
      sheet.getRange(2, startIndex + offset + 1, rows, 1).setNumberFormat('@');
    });
  }

  function indexOf(headers) {
    var index = {};
    headers.forEach(function(header, position) { if (header) index[header] = position; });
    return index;
  }

  /** Abre a aba, criando-a ou acrescentando colunas que faltam ao final do cabeçalho real. */
  function open(name) {
    var st = store();
    if (st.sheets[name]) return st.sheets[name];
    var ss = spreadsheet();
    var sheet = ss.getSheetByName(name) || ss.insertSheet(name);
    var expected = expectedHeaders(name);
    var headers = readHeaders(sheet);

    if (!headers.length) {
      ensureColumns(sheet, expected.length);
      sheet.getRange(1, 1, 1, expected.length).setValues([expected]);
      applyTextFormat(sheet, expected, 0);
      headers = expected.slice();
    } else {
      var missing = expected.filter(function(column) { return headers.indexOf(column) === -1; });
      if (missing.length) {
        ensureColumns(sheet, headers.length + missing.length);
        sheet.getRange(1, headers.length + 1, 1, missing.length).setValues([missing]);
        applyTextFormat(sheet, missing, headers.length);
        LoggingService.info('Colunas acrescentadas ao schema', { sheet: name, columns: missing });
        headers = headers.concat(missing);
      }
    }

    var entry = { sheet: sheet, headers: headers, index: indexOf(headers), records: null };
    st.sheets[name] = entry;
    return entry;
  }

  function fromCell(value) { return value instanceof Date ? value.toISOString() : value; }

  function toRecord(headers, row, rowNumber) {
    var record = { _rowNumber: rowNumber };
    headers.forEach(function(header, column) { if (header) record[header] = fromCell(row[column]); });
    return record;
  }

  function records(name) {
    var entry = open(name);
    if (!entry.records) {
      var lastRow = entry.sheet.getLastRow();
      var rows = lastRow < 2 ? [] : entry.sheet.getRange(2, 1, lastRow - 1, entry.headers.length).getValues();
      entry.records = rows.map(function(row, offset) { return toRecord(entry.headers, row, offset + 2); });
    }
    return entry.records;
  }

  function isDeleted(record) {
    var value = record.deleted_at;
    return value !== undefined && value !== null && value !== '' && value !== false;
  }

  function normalize(value) { return value === undefined || value === null ? '' : value; }

  function sameValue(actual, expected) {
    return String(normalize(actual)) === String(normalize(expected));
  }

  /**
   * Filtros: igualdade exata por padrão; {contains: 'x'} para busca textual;
   * {in: [...]} ou array para pertinência. Valores vazios não filtram; {in: []} não casa nada.
   */
  function matches(record, filters) {
    return Object.keys(filters || {}).every(function(key) {
      var expected = filters[key];
      if (expected === undefined || expected === null || expected === '') return true;
      var actual = record[key];
      if (Array.isArray(expected)) expected = { in: expected };
      if (typeof expected === 'object') {
        if (Array.isArray(expected.in)) return expected.in.some(function(value) { return sameValue(actual, value); });
        if (expected.contains !== undefined) {
          return String(normalize(actual)).toLowerCase().indexOf(String(expected.contains).toLowerCase()) !== -1;
        }
      }
      return sameValue(actual, expected);
    });
  }

  function copy(record) { return Object.assign({}, record); }

  function list(name, filters) {
    return records(name)
      .filter(function(record) { return !isDeleted(record) && matches(record, filters); })
      .map(copy);
  }

  function getById(name, id) {
    if (id === undefined || id === null || id === '') return null;
    var found = records(name).find(function(record) { return !isDeleted(record) && sameValue(record.id, id); });
    return found ? copy(found) : null;
  }

  function toCell(header, value) {
    if (value === undefined || value === null) return '';
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'object') return JSON.stringify(value);
    if (typeof value === 'string' && FORMULA_START.test(value)) return "'" + value;
    return value;
  }

  /** Avisa ou rejeita chaves que não existem na aba (STRICT_SCHEMA=true rejeita). */
  function checkKeys(name, entry, record) {
    var unknown = Object.keys(record).filter(function(key) {
      return SYSTEM_KEYS.indexOf(key) === -1 && entry.headers.indexOf(key) === -1;
    });
    if (!unknown.length) return;
    var strict = PropertiesService.getScriptProperties().getProperty(APP_CONFIG.PROPERTY_KEYS.STRICT_SCHEMA) === 'true';
    if (strict) {
      var error = new Error('Campos fora do schema de ' + name + ': ' + unknown.join(', '));
      error.code = 'SCHEMA_MISMATCH';
      throw error;
    }
    LoggingService.warn('Campos ignorados pelo schema', { sheet: name, fields: unknown });
  }

  function notFound(id) {
    var error = new Error('Registro não encontrado: ' + id);
    error.code = 'NOT_FOUND';
    return error;
  }

  function locateRow(entry, id) {
    var lastRow = entry.sheet.getLastRow();
    if (lastRow < 2) return null;
    var ids = entry.sheet.getRange(2, entry.index.id + 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (sameValue(ids[i][0], id)) return i + 2;
    }
    return null;
  }

  function readRow(entry, rowNumber) {
    var values = entry.sheet.getRange(rowNumber, 1, 1, entry.headers.length).getValues()[0];
    return toRecord(entry.headers, values, rowNumber);
  }

  function writeRow(entry, rowNumber, record) {
    var row = entry.headers.map(function(header) { return toCell(header, record[header]); });
    entry.sheet.getRange(rowNumber, 1, 1, row.length).setValues([row]);
  }

  function stripMeta(record) {
    var clean = copy(record);
    delete clean._rowNumber;
    return clean;
  }

  function insertRow(name, payload) {
    var entry = open(name);
    var record = stripMeta(payload || {});
    checkKeys(name, entry, record);
    var now = DateService.nowIso();
    record.id = record.id || IdService.create(name.toLowerCase());
    record.created_at = record.created_at || now;
    record.updated_at = now;
    delete record.deleted_at;
    entry.sheet.appendRow(entry.headers.map(function(header) { return toCell(header, record[header]); }));
    entry.records = null;
    return record;
  }

  /** Insere várias linhas com um único setValues (uma escrita na planilha). Usado pelos seeds. */
  function insertManyRows(name, payloads) {
    if (!payloads || !payloads.length) return [];
    var entry = open(name);
    var now = DateService.nowIso();
    var records = payloads.map(function(payload) {
      var record = stripMeta(payload || {});
      checkKeys(name, entry, record);
      record.id = record.id || IdService.create(name.toLowerCase());
      record.created_at = record.created_at || now;
      record.updated_at = now;
      delete record.deleted_at;
      return record;
    });
    var values = records.map(function(record) {
      return entry.headers.map(function(header) { return toCell(header, record[header]); });
    });
    var first = Math.max(2, entry.sheet.getLastRow() + 1);
    // Uma aba nova tem 1000 linhas: gravar além disso falha ("fora das dimensões da planilha"), ao contrário de appendRow.
    var faltam = first + values.length - 1 - entry.sheet.getMaxRows();
    if (faltam > 0 && typeof entry.sheet.insertRowsAfter === 'function') entry.sheet.insertRowsAfter(entry.sheet.getMaxRows(), faltam);
    entry.sheet.getRange(first, 1, values.length, entry.headers.length).setValues(values);
    entry.records = null;
    return records;
  }

  function updateRow(name, id, payload) {
    var entry = open(name);
    entry.records = null; // lê o estado atual sob o lock
    var rowNumber = locateRow(entry, id);
    if (!rowNumber) throw notFound(id);
    var current = readRow(entry, rowNumber);
    if (isDeleted(current)) throw notFound(id);

    var changes = stripMeta(payload || {});
    checkKeys(name, entry, changes);
    ['id', 'created_at', 'deleted_at'].forEach(function(key) { delete changes[key]; });

    var merged = Object.assign(stripMeta(current), changes, { id: id, updated_at: DateService.nowIso() });
    writeRow(entry, rowNumber, merged);
    entry.records = null;
    return merged;
  }

  /** Exclusão lógica: marca deleted_at e mantém o histórico na planilha. */
  function removeRow(name, id) {
    var entry = open(name);
    entry.records = null;
    var rowNumber = locateRow(entry, id);
    if (!rowNumber) throw notFound(id);
    var current = readRow(entry, rowNumber);
    if (isDeleted(current)) throw notFound(id);
    var now = DateService.nowIso();
    writeRow(entry, rowNumber, Object.assign(stripMeta(current), { deleted_at: now, updated_at: now }));
    entry.records = null;
    return { id: id, removed: true, soft: true };
  }

  /** Remoção física. Não exposta em RPC; uso restrito a manutenção pelo editor do Apps Script. */
  function purgeRow(name, id) {
    var entry = open(name);
    entry.records = null;
    var rowNumber = locateRow(entry, id);
    if (!rowNumber) throw notFound(id);
    entry.sheet.deleteRow(rowNumber);
    entry.records = null;
    return { id: id, purged: true };
  }

  /**
   * Apaga FISICAMENTE as linhas que satisfazem o predicado (recebe o registro). Em blocos contíguos, de baixo para cima,
   * porque apagar linha a linha leva minutos em uma aba grande. Só para limpeza de dados semeados (DemoDataService).
   */
  function purgeWhere(name, predicate) {
    var entry = open(name);
    entry.records = null;
    var lastRow = entry.sheet.getLastRow();
    if (lastRow < 2) return 0;
    var values = entry.sheet.getRange(2, 1, lastRow - 1, entry.headers.length).getValues();
    var hits = [];
    values.forEach(function(row, offset) { if (predicate(toRecord(entry.headers, row, offset + 2))) hits.push(offset + 2); });
    var removed = 0;
    var end = hits.length - 1;
    while (end >= 0) {
      var start = end;
      while (start > 0 && hits[start - 1] === hits[start] - 1) start--;
      entry.sheet.deleteRows(hits[start], end - start + 1);
      removed += end - start + 1;
      end = start - 1;
    }
    entry.records = null;
    return removed;
  }

  function withLock(callback) {
    return AppLockService.withScriptLock(callback);
  }

  function snapshotRow(name, id) {
    var entry = open(name);
    entry.records = null;
    var rowNumber = locateRow(entry, id);
    return rowNumber ? stripMeta(readRow(entry, rowNumber)) : null;
  }

  /** Devolve a linha ao estado guardado (recria a linha se ela sumiu). */
  function restoreRow(name, id, before) {
    var entry = open(name);
    entry.records = null;
    var rowNumber = locateRow(entry, id);
    if (rowNumber) writeRow(entry, rowNumber, before);
    else entry.sheet.appendRow(entry.headers.map(function(header) { return toCell(header, before[header]); }));
    entry.records = null;
  }

  /**
   * Transação: tudo sob um lock, com desfazer. Cada escrita feita por tx.* registra como desfazê-la; se o callback
   * lançar erro, as escritas são desfeitas na ordem inversa e o erro original sobe (com rolledBack = true).
   * Google Sheets não tem transação nativa: o desfazer é compensatório (insere -> apaga a linha; atualiza e
   * exclui -> regrava os valores anteriores). Falhas do desfazer ficam em error.rollbackFailures e no log.
   * Dentro do callback, use só tx.* (nunca os repositórios), senão a escrita fica fora do desfazer.
   */
  function transaction(callback) {
    return withLock(function() {
      var journal = [];
      var tx = {
        list: list,
        getById: getById,
        insert: function(name, payload) {
          var record = insertRow(name, payload);
          journal.push(function() { purgeRow(name, record.id); });
          return record;
        },
        insertMany: function(name, payloads) {
          var created = insertManyRows(name, payloads);
          journal.push(function() { created.forEach(function(record) { purgeRow(name, record.id); }); });
          return created;
        },
        update: function(name, id, payload) {
          var before = snapshotRow(name, id);
          var record = updateRow(name, id, payload);
          journal.push(function() { restoreRow(name, id, before); });
          return record;
        },
        remove: function(name, id) {
          var before = snapshotRow(name, id);
          var result = removeRow(name, id);
          journal.push(function() { restoreRow(name, id, before); });
          return result;
        }
      };
      try {
        return callback(tx);
      } catch (error) {
        var failures = [];
        for (var i = journal.length - 1; i >= 0; i--) {
          try { journal[i](); } catch (undoError) { failures.push(String(undoError && undoError.message || undoError)); }
        }
        if (failures.length) LoggingService.error(new Error('Falha ao desfazer a transação'), { failures: failures });
        if (error && typeof error === 'object') {
          error.rolledBack = failures.length === 0;
          error.rollbackFailures = failures;
        }
        throw error;
      }
    });
  }

  return {
    reset: reset,
    spreadsheet: spreadsheet,
    hasSheet: function(name) { return !!spreadsheet().getSheetByName(name); },
    headerRow: function(name) {
      var sheet = spreadsheet().getSheetByName(name);
      return sheet ? readHeaders(sheet) : null;
    },
    expectedHeaders: expectedHeaders,
    ensureSheet: function(name) { return open(name).sheet; },
    list: list,
    queryRows: list,
    getById: getById,
    insert: function(name, payload) { return withLock(function() { return insertRow(name, payload); }); },
    insertMany: function(name, payloads) { return withLock(function() { return insertManyRows(name, payloads); }); },
    update: function(name, id, payload) { return withLock(function() { return updateRow(name, id, payload); }); },
    remove: function(name, id) { return withLock(function() { return removeRow(name, id); }); },
    purge: function(name, id) { return withLock(function() { return purgeRow(name, id); }); },
    purgeWhere: function(name, predicate) { return withLock(function() { return purgeWhere(name, predicate); }); },
    transaction: transaction
  };
})();

function componentContract_SpreadsheetGateway() {
  return {
    file: 'SpreadsheetGateway.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
