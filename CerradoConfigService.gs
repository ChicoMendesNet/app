/**
 * @file CerradoConfigService.gs
 * @description Leitura de parâmetros CP_* de Settings com fallback para APP_CONFIG.CERRADO; relógio testável.
 * @responsibilities Busca config do módulo Cerrado em Pé (Settings sobrescreve APP_CONFIG); agora() testável.
 * @integrations SettingRepository (se existir), SpreadsheetGateway, APP_CONFIG.CERRADO.
 * @data Parâmetros CP_*, padrões em APP_CONFIG.CERRADO.
 * @security Somente leitura; mudança de parâmetro só por decisão aplicada (CP-07).
 * @extension No molde de CurrencyConfigService.gs.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var CerradoConfigService = (function() {

  function get(chave) {
    var prefixado = 'CP_' + chave;
    if (!SpreadsheetGateway.hasSheet('Settings')) return APP_CONFIG.CERRADO[chave];
    var linhas = SpreadsheetGateway.list('Settings', { key: prefixado, active: true });
    if (linhas.length && linhas[0].value !== undefined && linhas[0].value !== null && linhas[0].value !== '') {
      var texto = String(linhas[0].value);
      try { return JSON.parse(texto); } catch (e) { return texto; }
    }
    return APP_CONFIG.CERRADO[chave];
  }

  /** Relógio testável: Settings com CP_AGORA_MS define o agora fixo para os testes. */
  function agora() {
    var fixo = get('AGORA_MS');
    return fixo ? Number(fixo) : Date.now();
  }

  /** Grava ou atualiza parâmetro CP_* em Settings. */
  function set(chave, valor) {
    var prefixado = chave.indexOf('CP_') === 0 ? chave : ('CP_' + chave);
    var gravado = typeof valor === 'object' ? JSON.stringify(valor) : String(valor);
    var linhas = SpreadsheetGateway.list('Settings', { key: prefixado });
    if (linhas.length) {
      SpreadsheetGateway.update('Settings', linhas[0].id, { value: gravado, active: true });
    } else {
      SpreadsheetGateway.insert('Settings', { key: prefixado, value: gravado, active: true, description: 'Config Cerrado' });
    }
  }

  return { get: get, agora: agora, set: set };
})();

function componentContract_CerradoConfigService() {
  return {
    file: 'CerradoConfigService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
