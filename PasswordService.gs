/**
 * @file PasswordService.gs
 * @description Hash de senhas com salt por usuário e iterações de HMAC-SHA256.
 * @responsibilities Gera salt, deriva o hash, verifica credencial em tempo constante e valida a força da senha.
 * @integrations AppConfig (PASSWORD_ITERATIONS), Utilities (Apps Script nativo).
 * @data Nunca persiste nem loga senha em texto plano. Persiste password_hash, password_salt e password_iterations.
 * @security Nunca expõe hash ou salt em logs ou respostas de API. Iterações ficam por usuário, para aumentar no futuro.
 * @extension Migrar para Argon2/bcrypt se o runtime passar a oferecer.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var PasswordService = (function() {
  var WEAK_PASSWORDS = [
    'senha123', '12345678', 'password', 'abc12345',
    'qwerty123', 'terra123', 'planaltina', 'admin123',
    '87654321', '11111111', 'chicomendes', 'chicomendes123'
  ];

  /** Deriva o hash: HMAC-SHA256 encadeado, com o salt como chave. */
  function derive(salt, password, iterations) {
    var value = String(password);
    for (var i = 0; i < iterations; i++) {
      value = Utilities.base64Encode(Utilities.computeHmacSha256Signature(value, salt));
    }
    return value;
  }

  function newSalt() {
    var source = Utilities.getUuid() + '-' + Math.random().toString(36).slice(2) + '-' + new Date().toISOString();
    return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, source, Utilities.Charset.UTF_8));
  }

  /** Retorna { salt, hash, iterations }. Os três valores devem ser gravados juntos. */
  function hashPassword(plainPassword) {
    var iterations = APP_CONFIG.PASSWORD_ITERATIONS;
    var salt = newSalt();
    return { salt: salt, hash: derive(salt, plainPassword, iterations), iterations: iterations };
  }

  /** Comparação em tempo constante. Nunca lança; retorna false em qualquer falha. */
  function verify(plainPassword, salt, hash, iterations) {
    try {
      if (!plainPassword || !salt || !hash) return false;
      var candidate = derive(salt, plainPassword, Number(iterations) || APP_CONFIG.PASSWORD_ITERATIONS);
      if (candidate.length !== String(hash).length) return false;
      var diff = 0;
      for (var i = 0; i < candidate.length; i++) diff |= candidate.charCodeAt(i) ^ String(hash).charCodeAt(i);
      return diff === 0;
    } catch (e) {
      return false;
    }
  }

  /** Valida a força da senha. Lança Error com code 'VALIDATION' se inválida. */
  function validate(plainPassword) {
    var error;
    if (!plainPassword || String(plainPassword).length < 8) {
      error = new Error('A senha deve ter pelo menos 8 caracteres.');
      error.code = 'VALIDATION';
      throw error;
    }
    if (WEAK_PASSWORDS.indexOf(String(plainPassword).toLowerCase()) !== -1) {
      error = new Error('Senha muito fraca. Escolha uma senha mais segura.');
      error.code = 'VALIDATION';
      throw error;
    }
  }

  return { hashPassword: hashPassword, verify: verify, validate: validate };
})();

function componentContract_PasswordService() {
  return {
    file: 'PasswordService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
