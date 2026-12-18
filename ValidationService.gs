/**
 * @file ValidationService.gs
 * @description Validações de domínio e de integridade dos payloads CRUD.
 * @responsibilities Verifica obrigatórios, intervalos, números em pt-BR e escalas. Erros saem com code 'VALIDATION'.
 * @integrations QueryService, services de domínio, UI (via RPC).
 * @data Payloads de propriedades, amostras, indicadores e decisões.
 * @security Valida antes de persistir.
 * @extension Adicionar esquemas JSON completos por entidade.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var ValidationService = (function() {

  function fail(message) {
    var error = new Error(message);
    error.code = 'VALIDATION';
    return error;
  }

  function isEmpty(value) {
    return value === undefined || value === null || value === '';
  }

  /** Aceita '2,5', '2.5' e '1.234,5' (pt-BR). */
  function parseNumber(value) {
    var text = String(value).trim();
    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(text)) text = text.replace(/\./g, '');
    return Number(text.replace(',', '.'));
  }

  return {
    error: fail,

    required: function(payload, fields) {
      fields.forEach(function(field) {
        if (isEmpty(payload[field])) throw fail('Campo obrigatório: ' + field);
      });
      return payload;
    },

    /**
     * @param {*} value
     * @param {string} field
     * @param {{required?: boolean, integer?: boolean, positive?: boolean, min?: number, max?: number}} [options]
     * @returns {number|null}
     */
    number: function(value, field, options) {
      var opts = options || {};
      if (isEmpty(value)) {
        if (opts.required) throw fail('Campo obrigatório: ' + field);
        return null;
      }
      var n = parseNumber(value);
      if (!isFinite(n)) throw fail('Número inválido em ' + field + '.');
      if (opts.integer && Math.floor(n) !== n) throw fail(field + ' deve ser um número inteiro.');
      if (opts.positive && n <= 0) throw fail(field + ' deve ser maior que zero.');
      if (opts.min !== undefined && n < opts.min) throw fail(field + ' deve ser maior ou igual a ' + opts.min + '.');
      if (opts.max !== undefined && n > opts.max) throw fail(field + ' deve ser menor ou igual a ' + opts.max + '.');
      return n;
    },

    score02: function(value) {
      return this.number(value, 'pontuação visual', { min: 0, max: 2, required: true });
    },

    percent: function(value) {
      return this.number(value, 'percentagem', { min: 0, max: 100, required: true });
    },

    finiteNumber: function(value, field) {
      if (isEmpty(value)) return value;
      return this.number(value, field);
    }
  };
})();

function componentContract_ValidationService() {
  return {
    file: 'ValidationService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
