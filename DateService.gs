/**
 * @file DateService.gs
 * @description Normalização e formatação de datas e carimbos de auditoria.
 * @responsibilities Converte datas para ISO (persistência) e formata exibição em dd/mm/aaaa e dd/mm/aaaa HH:MM.
 * @integrations Utilities, SpreadsheetGateway, services, UI.
 * @data created_at, updated_at, datas de amostragem e eventos.
 * @security Não altera datas fornecidas sem validação explícita.
 * @extension Suportar timezone configurável por propriedade.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var DateService = {
  nowIso: function() { return new Date().toISOString(); },
  toIso: function(value) {
    if (value === null || value === undefined || value === '') return null;
    var s = String(value);
    // dd/mm/aaaa ou ddmmaaaa -> ISO (data local, sem deslocar o dia)
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s) || /^(\d{2})(\d{2})(\d{4})$/.exec(s);
    if (m) {
      var d = new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
      return d.toISOString();
    }
    var dt = new Date(s);
    return isNaN(dt.getTime()) ? null : dt.toISOString();
  },
  /**
   * Forma gravável de uma data vinda do cliente. dd/mm/aaaa vira aaaa-mm-dd (texto ordenável, sem fuso, sem deslocar
   * o dia); aaaa-mm-dd e data-hora ISO passam como estão. Vazio devolve ''. Data que não existe (31/02) ou texto
   * que não é data devolve null.
   */
  normalize: function(value) {
    if (value === null || value === undefined || value === '') return '';
    var s = String(value).trim();
    var br = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
    var iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
    var m = br ? { d: br[1], m: br[2], y: br[3] } : iso ? { y: iso[1], m: iso[2], d: iso[3] } : null;
    if (!m) return null;
    var dia = Number(m.d), mes = Number(m.m), ano = Number(m.y);
    var teste = new Date(Date.UTC(ano, mes - 1, dia));
    if (teste.getUTCFullYear() !== ano || teste.getUTCMonth() !== mes - 1 || teste.getUTCDate() !== dia) return null;
    if (br) return m.y + '-' + ('0' + mes).slice(-2) + '-' + ('0' + dia).slice(-2);
    return isNaN(new Date(s).getTime()) ? null : s;
  },
  format: function(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + '/' + d.getFullYear();
  },
  formatDateTime: function(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return this.format(iso) + ' ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  },
  isValid: function(value) { return !!value && !isNaN(new Date(value).getTime()); }
};

function componentContract_DateService() {
  return {
    file: 'DateService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
