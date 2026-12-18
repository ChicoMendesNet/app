/**
 * @file CurrencyConfigService.gs
 * @description Parâmetros da moeda social HR (limites, prazos, quórum, teto de bônus) e relógio da moeda.
 * @responsibilities Lê a chave MS_<NOME> da aba Settings (vale mais) ou o padrão de APP_CONFIG.MOEDA; grava só por decisão aplicada.
 * @integrations APP_CONFIG, SpreadsheetGateway (Settings), CurrencyGovernanceService, CurrencyAccountService, CurrencyLedgerService.
 * @data Settings (chave MS_*). Os valores de partida são proposta técnica: a assembleia confirma ou muda (novo_modulo.md §0.3.7).
 * @security Só a decisão de assembleia aplicada (tipo parametro) grava aqui. O relógio agora() existe para os testes envelhecerem prazos.
 * @extension Um parâmetro novo entra em APP_CONFIG.MOEDA e na tabela FAIXAS abaixo.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var CurrencyConfigService = (function() {

  /** Faixa aceita por parâmetro numérico: [mínimo, máximo, inteiro?]. GRUPO_ASSEMBLEIA é texto (id de grupo). */
  var FAIXAS = {
    LIMITE_DEBITO_PADRAO_HR: [0, 10000, false],
    LIMITE_FUNDO_COMUM_HR: [0, 100000, false],
    TETO_BONUS_PCT: [0, 1000, true],
    PRAZO_PROPOSTA_DIAS: [1, 365, true],
    PRAZO_CONTESTACAO_DIAS: [1, 365, true],
    INTERVALO_ROTACAO_DIAS: [1, 730, true],
    QUORUM_PCT: [1, 100, true],
    DIAS_CONTA_PARADA: [1, 730, true],
    ALERTA_LIMITE_PCT: [1, 100, true]
  };

  function chaves() { return Object.keys(APP_CONFIG.MOEDA); }

  function linha_(chave) {
    var achadas = CurrencySettingRepository.list({ key: 'MS_' + chave }).filter(function(l) {
      return l.active === '' || l.active === undefined || CurrencyUtil.verdade(l.active);
    });
    return achadas.length ? achadas[achadas.length - 1] : null;
  }

  /** Valor vigente do parâmetro (Settings > padrão). Parâmetro desconhecido é erro de programação. */
  function get(chave) {
    if (chaves().indexOf(chave) === -1) throw CurrencyUtil.erro('VALIDATION', 'Parâmetro da moeda desconhecido: ' + chave);
    var padrao = APP_CONFIG.MOEDA[chave];
    var linha = linha_(chave);
    if (!linha || CurrencyUtil.vazio(linha.value)) return padrao;
    if (typeof padrao === 'number') {
      var n = Number(String(linha.value).replace(',', '.'));
      return isFinite(n) ? n : padrao;
    }
    return String(linha.value);
  }

  /** Confere o valor contra a faixa do parâmetro e devolve o valor já convertido. */
  function validar(chave, valor) {
    if (chaves().indexOf(chave) === -1) throw CurrencyUtil.erro('VALIDATION', 'Parâmetro da moeda desconhecido: ' + chave);
    var faixa = FAIXAS[chave];
    if (!faixa) return String(valor === undefined || valor === null ? '' : valor);
    var n = CurrencyUtil.numero(valor, chave, { required: true });
    if (n < faixa[0] || n > faixa[1]) throw CurrencyUtil.erro('VALIDATION', chave + ' deve ficar entre ' + faixa[0] + ' e ' + faixa[1] + '.');
    if (faixa[2] && Math.floor(n) !== n) throw CurrencyUtil.erro('VALIDATION', chave + ' deve ser um número inteiro.');
    return n;
  }

  /** Grava (ou atualiza) MS_<chave> em Settings. Só a governança chama, com uma decisão aplicada. */
  function set(chave, valor) {
    var limpo = validar(chave, valor);
    var existente = linha_(chave);
    var campos = { key: 'MS_' + chave, value: String(limpo), description: 'Moeda social HR: parâmetro definido por decisão de assembleia.', active: true };
    if (existente) return CurrencySettingRepository.update(existente.id, campos);
    return CurrencySettingRepository.create(campos);
  }

  /** Relógio da moeda em milissegundos. Os testes substituem esta função para envelhecer prazos. */
  function agora() { return Date.now(); }

  return { get: get, set: set, validar: validar, agora: agora, chaves: chaves, FAIXAS: FAIXAS };
})();

function componentContract_CurrencyConfigService() {
  return {
    file: 'CurrencyConfigService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
