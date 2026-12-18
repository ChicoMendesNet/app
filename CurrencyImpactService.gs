/**
 * @file CurrencyImpactService.gs
 * @description Painel de impacto da moeda social HR: o que a rede sustentou (água, comida, solo) e como a moeda circula.
 * @responsibilities Soma só o que está congelado no livro-razão (impact_json e value_hr) menos os estornos; calcula circulação,
 *   contas paradas e perto do limite; resume a saúde da moeda (invariante, cadeia, selo).
 * @integrations CurrencyLedgerRepository, CurrencyAccountService, CurrencyLedgerService, CurrencyCatalogRepository.
 * @data Leitura de CurrencyLedger, CurrencyAccounts, CurrencyCatalog. Não grava nada.
 * @security PRODUTOR vê só o próprio grupo e só contagens. Lista de contas e saldos individuais saem apenas para ADMIN, Conselho
 *   da Moeda do grupo e TÉCNICO que atende o grupo.
 * @extension Métrica nova: acrescente o nome em METRICAS e use-o em CurrencyCatalog.impact_metric.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var CurrencyImpactService = (function() {

  var METRICAS = ['litros_reaproveitados', 'litros_reaproveitados_mes', 'kg_produzidos', 'arvores_plantadas',
    'm2_solo_recuperado', 'kg_residuos_transformados', 'horas_formacao'];

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  /** Grupo do painel. ADMIN escolhe (ou vê a rede toda); TÉCNICO só os que atende; PRODUTOR é forçado ao próprio grupo. */
  function grupoDoPainel_(user, groupId) {
    if (user.role_code === 'ADMIN') return CurrencyUtil.vazio(groupId) ? '' : String(groupId);
    var grupos = (user.groupIds || []).map(String);
    if (!grupos.length) throw erro('VALIDATION', 'Você não pertence a nenhum grupo.');
    if (user.role_code === 'TECNICO' && !CurrencyUtil.vazio(groupId)) {
      if (grupos.indexOf(String(groupId)) === -1) throw erro('FORBIDDEN', 'Acesso negado: você não atende este grupo.');
      return String(groupId);
    }
    // PRODUTOR é forçado ao próprio grupo, a não ser que seja Conselho do grupo pedido.
    if (!CurrencyUtil.vazio(groupId) && grupos.indexOf(String(groupId)) !== -1 && CurrencyAccountService.ehConselho(user, groupId)) return String(groupId);
    return grupos[0];
  }

  function noPeriodo_(linha, de, ate) {
    var t = CurrencyUtil.ms(linha.created_at);
    if (!isNaN(de) && t < de) return false;
    if (!isNaN(ate) && t > ate) return false;
    return true;
  }

  function mes_(iso) { return String(iso).slice(0, 7); }

  function categoriaDoItem_(codigo, cache) {
    if (cache[codigo] === undefined) {
      var linhas = CurrencyCatalogRepository.list({ code: codigo });
      cache[codigo] = linhas.length ? linhas[0].category : 'outros';
    }
    return cache[codigo];
  }

  function arred_(n) { return Math.round(n * 1000) / 1000; }

  /**
   * @param {{group_id?:string, inicio?:string, fim?:string}} filtros
   */
  function painel(filtros, user) {
    var f = filtros && typeof filtros === 'object' ? filtros : {};
    var grupo = grupoDoPainel_(user, f.group_id);
    var de = CurrencyUtil.vazio(f.inicio) ? NaN : CurrencyUtil.ms(f.inicio);
    var ate = CurrencyUtil.vazio(f.fim) ? NaN : CurrencyUtil.ms(f.fim);
    var verListas = user.role_code === 'ADMIN' || CurrencyAccountService.ehConselho(user, grupo) || !!CurrencyAccountService.atendeGrupo(user, grupo);

    var contas = CurrencyAccountRepository.list(grupo ? { group_id: grupo } : {});
    var ids = {};
    contas.forEach(function(c) { ids[c.id] = true; });
    var saldos = CurrencyAccountService.saldosCenti();
    var todasLinhas = CurrencyLedgerRepository.list({}).filter(function(l) { return ids[l.creditor_account_id] || ids[l.debtor_account_id]; });
    var linhas = todasLinhas.filter(function(l) { return noPeriodo_(l, de, ate); });

    var impacto = {};
    METRICAS.forEach(function(m) { impacto[m] = 0; });
    var hrCentis = 0;
    var trocas = 0;
    var porMes = {};
    var porCategoria = {};
    var cacheCat = {};
    linhas.forEach(function(l) {
      // Ajuste de encerramento não é atividade regenerativa: não conta como circulação nem como impacto.
      if (l.entry_type === 'ajuste') return;
      var sinal = l.entry_type === 'estorno' ? -1 : 1;
      var centi = CurrencyUtil.centi(l.value_hr) * sinal;
      hrCentis += centi;
      trocas += sinal;
      var m = mes_(l.created_at);
      porMes[m] = (porMes[m] || 0) + centi;
      var cat = categoriaDoItem_(l.item_code, cacheCat);
      porCategoria[cat] = (porCategoria[cat] || 0) + centi;
      var imp = CurrencyUtil.json(l.impact_json, {});
      Object.keys(imp).forEach(function(chave) {
        if (impacto[chave] !== undefined) impacto[chave] = arred_(impacto[chave] + sinal * Number(imp[chave] || 0));
      });
    });

    var agora = CurrencyConfigService.agora();
    var diasParada = CurrencyConfigService.get('DIAS_CONTA_PARADA');
    var corte = agora - CurrencyUtil.dias(diasParada);
    var alertaPct = CurrencyConfigService.get('ALERTA_LIMITE_PCT');
    var ultimaAtividade = {};
    todasLinhas.forEach(function(l) {
      var t = CurrencyUtil.ms(l.created_at);
      [l.creditor_account_id, l.debtor_account_id].forEach(function(id) { if (!ultimaAtividade[id] || t > ultimaAtividade[id]) ultimaAtividade[id] = t; });
    });
    var membros = contas.filter(function(c) { return c.account_type === 'membro' && c.status !== 'encerrada'; });
    var paradas = membros.filter(function(c) {
      var aberta = CurrencyUtil.vazio(c.opened_at) ? 0 : CurrencyUtil.ms(c.opened_at);
      return c.status === 'ativa' && aberta <= corte && (!ultimaAtividade[c.id] || ultimaAtividade[c.id] < corte);
    });
    var pertoDoLimite = membros.filter(function(c) {
      var saldo = saldos[c.id] || 0;
      var limite = CurrencyAccountService.limiteCenti(c);
      return saldo < 0 && limite > 0 && (-saldo * 100) / limite >= alertaPct;
    });
    var fundo = contas.filter(function(c) { return c.account_type === 'fundo_comum' && c.status === 'ativa'; });
    var saldoFundo = fundo.reduce(function(s, c) { return s + (saldos[c.id] || 0); }, 0);

    var circulacao = {
      hr_circuladas: CurrencyUtil.hr(hrCentis), trocas: trocas,
      contas_ativas: membros.filter(function(c) { return c.status === 'ativa'; }).length,
      contas_paradas: paradas.length, contas_perto_do_limite: pertoDoLimite.length,
      saldo_fundo_comum_hr: CurrencyUtil.hr(saldoFundo),
      por_mes: Object.keys(porMes).sort().map(function(m) { return { mes: m, hr: CurrencyUtil.hr(porMes[m]) }; }),
      por_categoria: Object.keys(porCategoria).sort().map(function(c) { return { categoria: c, hr: CurrencyUtil.hr(porCategoria[c]) }; })
    };
    if (verListas) {
      circulacao.lista_paradas = paradas.map(function(c) { return { account_id: c.id, label: c.label }; });
      circulacao.lista_perto_do_limite = pertoDoLimite.map(function(c) {
        return { account_id: c.id, label: c.label, saldo_hr: CurrencyUtil.hr(saldos[c.id] || 0), limite_hr: CurrencyUtil.hr(CurrencyAccountService.limiteCenti(c)) };
      });
    }

    var cadeia = CurrencyLedgerService.verificarCadeia();
    var selo = CurrencyLedgerService.selo();
    var inv = CurrencyAccountService.invariante(grupo);
    return {
      group_id: grupo, periodo: { inicio: CurrencyUtil.vazio(f.inicio) ? '' : String(f.inicio), fim: CurrencyUtil.vazio(f.fim) ? '' : String(f.fim) },
      impacto: impacto, circulacao: circulacao, pode_ver_listas: verListas,
      saude: {
        invariante: { ok: inv.ok, soma_hr: inv.soma_hr }, cadeia: { ok: cadeia.ok, total: cadeia.total, primeiro_seq_quebrado: cadeia.primeiro_seq_quebrado },
        selo: { seq: selo.seq, hash: String(selo.hash).slice(0, 12) }
      }
    };
  }

  return { METRICAS: METRICAS, painel: painel };
})();

function componentContract_CurrencyImpactService() {
  return {
    file: 'CurrencyImpactService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
