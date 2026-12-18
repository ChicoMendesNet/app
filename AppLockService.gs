/**
 * @file AppLockService.gs
 * @description Coordenação de escritas concorrentes na Google Sheet.
 * @responsibilities Protege inserções, atualizações, migrações e auditoria contra colisões.
 * @integrations LockService, SpreadsheetGateway.
 * @data Locks de script e operações CRUD.
 * @security Evita inconsistências; não deve ser usado para prolongar sessões. Reentrante: só a chamada mais externa trava e solta.
 * @extension Trocar por lock por aba se o volume de escritas crescer.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var AppLockService = {
  /** Profundidade de chamadas aninhadas nesta execução. Só a mais externa adquire e libera o lock. */
  _depth: 0,

  /** Tenta o lock 3 vezes (tryLock de 3 s cada) com espera de 0,5, 1 e 1,5 s. Pior caso ≈12 s. Lança 'BUSY' se não conseguir. Reentrante. */
  withScriptLock: function(callback) {
    if (this._depth > 0) {
      // Já estamos sob o lock desta execução: soltá-lo aqui liberaria a transação externa antes da hora.
      this._depth++;
      try { return callback(); } finally { this._depth--; }
    }
    var lock = LockService.getScriptLock();
    var acquired = false;
    for (var attempt = 1; attempt <= 3 && !acquired; attempt++) {
      acquired = lock.tryLock(3000);
      if (!acquired) Utilities.sleep(attempt * 500);
    }
    if (!acquired) {
      var error = new Error('Sistema ocupado. Tente novamente em instantes.');
      error.code = 'BUSY';
      throw error;
    }
    this._depth = 1;
    try { return callback(); } finally { this._depth = 0; lock.releaseLock(); }
  }
};

function componentContract_AppLockService() {
  return {
    file: 'AppLockService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
