/**
 * @file CurrencyUtil.gs
 * @description Funções puras da moeda social HR: erros, JSON canônico, SHA-256, centésimos inteiros e identificadores opacos.
 * @responsibilities Dar uma só implementação para o que o livro-razão, a valoração e a governança compartilham.
 * @integrations CurrencyLedgerService, CurrencyValuationService, CurrencyAccountService, CurrencyImpactService.
 * @data Nenhuma aba: só cálculo.
 * @security O hash do livro-razão usa SHA-256 de Utilities.computeDigest. O identificador opaco de conta (pseudo) não
 *   é segredo criptográfico: ele só impede que a cópia pública do livro-razão mostre os ids internos das contas.
 * @extension Valores em HR são sempre tratados em centésimos inteiros (Math.round só na conversão de entrada).
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var CurrencyUtil = (function() {

  /** Erro com código estável ('VALIDATION', 'FORBIDDEN', 'NOT_FOUND', 'LIMITE_DEBITO'...). */
  function erro(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  /** JSON com chaves ordenadas em qualquer profundidade: o mesmo conteúdo gera sempre o mesmo texto. */
  function canonico(valor) {
    if (Array.isArray(valor)) return '[' + valor.map(canonico).join(',') + ']';
    if (valor && typeof valor === 'object') {
      return '{' + Object.keys(valor).sort().map(function(chave) {
        return JSON.stringify(chave) + ':' + canonico(valor[chave]);
      }).join(',') + '}';
    }
    return JSON.stringify(valor === undefined ? null : valor);
  }

  /** SHA-256 em hexadecimal (64 caracteres). */
  function sha256(texto) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(texto), Utilities.Charset.UTF_8);
    return bytes.map(function(b) {
      var v = b < 0 ? b + 256 : b;
      return (v < 16 ? '0' : '') + v.toString(16);
    }).join('');
  }

  /** HR com até duas casas -> centésimos inteiros. */
  function centi(hr) {
    return Math.round(Number(hr || 0) * 100);
  }

  /** Centésimos inteiros -> HR (número com duas casas). */
  function hr(centis) {
    return Math.round(centis) / 100;
  }

  /** Divisão inteira arredondando meio-para-cima, só com inteiros (a / b, ambos >= 0). */
  function divMeioCima(a, b) {
    var soma = a + Math.floor(b / 2);
    return (soma - (soma % b)) / b;
  }

  /** Identificador opaco e estável da conta, para a cópia pública do livro-razão. */
  function pseudo(accountId) {
    return 'CA_' + sha256('moeda|' + accountId).slice(0, 12);
  }

  function vazio(valor) {
    return valor === undefined || valor === null || valor === '';
  }

  /**
   * Número do cliente: o que já é número passa intacto (reinterpretá-lo como texto pt-BR trataria 1.234 como 1234, D-01);
   * texto passa pela conversão pt-BR do ValidationService ("5,9", "1.234,5"). Vazio vira null (ou erro, se obrigatório).
   */
  function numero(valor, campo, opcoes) {
    var o = opcoes || {};
    if (typeof valor !== 'number') return ValidationService.number(valor, campo, o);
    if (!isFinite(valor)) throw erro('VALIDATION', 'Número inválido em ' + campo + '.');
    if (o.integer && Math.floor(valor) !== valor) throw erro('VALIDATION', campo + ' deve ser um número inteiro.');
    if (o.positive && valor <= 0) throw erro('VALIDATION', campo + ' deve ser maior que zero.');
    if (o.min !== undefined && valor < o.min) throw erro('VALIDATION', campo + ' deve ser maior ou igual a ' + o.min + '.');
    if (o.max !== undefined && valor > o.max) throw erro('VALIDATION', campo + ' deve ser menor ou igual a ' + o.max + '.');
    return valor;
  }

  /** Texto com itens separados por vírgula -> lista sem vazios nem repetidos. */
  function lista(valor) {
    if (Array.isArray(valor)) return valor.map(String).filter(Boolean);
    if (vazio(valor)) return [];
    // Lista gravada como JSON na célula (a planilha serializa arrays): '["a","b"]'.
    if (typeof valor === 'string' && valor.charAt(0) === '[') {
      try { var lido = JSON.parse(valor); if (Array.isArray(lido)) return lido.map(String).filter(Boolean); } catch (e) { /* segue como texto */ }
    }
    var vistos = {};
    return String(valor).split(/[,;|]/).map(function(s) { return s.trim(); }).filter(function(s) {
      if (!s || vistos[s]) return false;
      vistos[s] = true;
      return true;
    });
  }

  function ms(iso) {
    var t = new Date(iso).getTime();
    return isNaN(t) ? NaN : t;
  }

  function iso(milissegundos) {
    return new Date(milissegundos).toISOString();
  }

  function dias(n) {
    return n * 24 * 60 * 60 * 1000;
  }

  /** Booleano vindo da planilha (TRUE/'true'/true). */
  function verdade(valor) {
    return valor === true || String(valor).toLowerCase() === 'true';
  }

  /** JSON lido da célula sem quebrar a tela: texto inválido vira o valor padrão. */
  function json(texto, padrao) {
    if (vazio(texto)) return padrao;
    try { return JSON.parse(texto); } catch (e) { return padrao; }
  }

  return {
    erro: erro, canonico: canonico, sha256: sha256, centi: centi, hr: hr, divMeioCima: divMeioCima, numero: numero,
    pseudo: pseudo, vazio: vazio, lista: lista, ms: ms, iso: iso, dias: dias, verdade: verdade, json: json
  };
})();

function componentContract_CurrencyUtil() {
  return {
    file: 'CurrencyUtil.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
