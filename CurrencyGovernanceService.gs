/**
 * @file CurrencyGovernanceService.gs
 * @description Governança comunitária da moeda social HR: decisões de assembleia, contestação com estorno, carta de princípios e relatório.
 * @responsibilities Propõe decisão (Conselho), registra o resultado da assembleia presencial (outro membro do Conselho, com ata e quórum),
 *   aplica a decisão (fator, bônus, parâmetro, limite, suspensão, estorno) e monta o relatório periódico com o selo do livro-razão.
 * @integrations CurrencyValuationService, CurrencyAccountService, CurrencyLedgerService, CurrencyConfigService, CurrencyImpactService, AuditService.
 * @data CurrencyDecisions (escrita só aqui). Os efeitos da decisão gravam pelos serviços donos de cada aba.
 * @security Nenhuma regra econômica muda sem decisão aprovada em ata. Quatro olhos: quem propõe não registra a assembleia. O ADMIN técnico
 *   não substitui o Conselho (só executa decisão já aprovada). Quem é parte de uma troca contestada não decide sobre ela.
 *   A mudança não é retroativa: a versão nova vale a partir da data da assembleia.
 * @extension Tipo de decisão novo: acrescente em TIPOS, em validarProposta_ e em executar_.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var CurrencyGovernanceService = (function() {

  var TIPOS = ['carta_principios', 'fator', 'bonus', 'parametro', 'limite_conta', 'suspensao', 'reativacao', 'encerramento', 'estorno', 'manter_lancamento',
    'cp_fator', 'cp_regra', 'cp_programa', 'cp_parametro', 'cp_estorno', 'cp_manter', 'cp_rateio', 'cp_fraude'];
  var TIPOS_GLOBAIS = ['carta_principios', 'fator', 'bonus', 'parametro'];
  var TIPOS_DE_TROCA = ['estorno', 'manter_lancamento'];

  function erro(code, message) { return CurrencyUtil.erro(code, message); }
  function txt_(v) { return CurrencyUtil.vazio(v) ? '' : String(v); }

  function conselhoDoUsuario_(user, groupId) {
    if (!CurrencyAccountService.ehConselho(user, groupId)) throw erro('FORBIDDEN', 'Acesso negado: só o Conselho da Moeda do grupo faz isto.');
  }

  function assertGrupoDaAssembleia_(tipo, groupId) {
    if (TIPOS_GLOBAIS.indexOf(tipo) === -1) return;
    var geral = CurrencyConfigService.get('GRUPO_ASSEMBLEIA');
    if (geral && String(geral) !== String(groupId)) {
      throw erro('VALIDATION', 'Decisões que valem para toda a comunidade são tomadas pela assembleia geral (grupo ' + geral + ').');
    }
  }

  function decisao_(id) {
    var d = id ? CurrencyDecisionRepository.getById(id) : null;
    if (!d) throw erro('NOT_FOUND', 'Decisão inexistente.');
    return d;
  }

  /** Quem é parte da troca ou da gleba em discussão não participa da decisão sobre ela. */
  function assertNaoEhParte_(tipo, proposta, user) {
    if (TIPOS_DE_TROCA.indexOf(tipo) !== -1) {
      var partes = CurrencyLedgerService.partesDaTroca(proposta.exchange_id);
      if (partes.indexOf(String(user.id)) !== -1) throw erro('FORBIDDEN', 'Quem é parte da troca contestada não participa da decisão sobre ela.');
    }
    if (tipo === 'cp_estorno' || tipo === 'cp_manter' || tipo === 'cp_fraude') {
      if (typeof CerradoGovernanceService !== 'undefined') {
        CerradoGovernanceService.assertNaoEhParte(tipo, proposta, user);
      }
    }
  }

  function contaDoGrupo_(accountId, groupId) {
    var conta = accountId ? CurrencyAccountRepository.getById(accountId) : null;
    if (!conta || String(conta.group_id) !== String(groupId)) throw erro('VALIDATION', 'Conta inexistente neste grupo.');
    return conta;
  }

  /** Confere a proposta e devolve { assunto, proposta limpa }. Erros de formato aparecem já na proposta, não só na aplicação. */
  function validarProposta_(tipo, proposta, groupId) {
    var p = proposta && typeof proposta === 'object' ? proposta : {};
    if (tipo === 'carta_principios') {
      if (CurrencyUtil.vazio(p.texto)) throw erro('VALIDATION', 'Informe o texto da carta de princípios.');
      return { assunto: 'carta', proposta: { titulo: txt_(p.titulo).slice(0, 200), texto: Array.isArray(p.texto) ? p.texto.map(String) : [String(p.texto)] } };
    }
    if (tipo === 'fator') {
      var codigo = txt_(p.item_code);
      var linhas = codigo ? CurrencyCatalogRepository.list({ code: codigo }) : [];
      if (!linhas.length) throw erro('VALIDATION', 'Item inexistente no catálogo: ' + codigo);
      var m = p.mudancas && typeof p.mudancas === 'object' ? p.mudancas : {};
      if (m.hr_per_unit === undefined && linhas.every(function(l) { return CurrencyUtil.vazio(l.hr_per_unit); })) {
        throw erro('VALIDATION', 'Informe o fator em HR por unidade (hr_per_unit).');
      }
      if (m.hr_per_unit !== undefined) CurrencyUtil.numero(m.hr_per_unit, 'hr_per_unit', { required: true, min: 0.01, max: 100000 });
      return { assunto: codigo, proposta: { item_code: codigo, mudancas: m } };
    }
    if (tipo === 'bonus') {
      var cb = txt_(p.code);
      if (!cb || !CurrencyBonusRuleRepository.list({ code: cb }).length) throw erro('VALIDATION', 'Bônus inexistente: ' + cb);
      var mb = p.mudancas && typeof p.mudancas === 'object' ? p.mudancas : {};
      if (mb.bonus_pct !== undefined) CurrencyUtil.numero(mb.bonus_pct, 'bonus_pct', { required: true, min: 0, max: 1000, integer: true });
      return { assunto: cb, proposta: { code: cb, mudancas: mb } };
    }
    if (tipo === 'parametro') {
      var chave = txt_(p.chave);
      var valor = CurrencyConfigService.validar(chave, p.valor);
      return { assunto: chave, proposta: { chave: chave, valor: valor } };
    }
    if (tipo === 'limite_conta') {
      var conta = contaDoGrupo_(p.account_id, groupId);
      if (!CurrencyUtil.vazio(p.debit_limit_hr)) CurrencyUtil.numero(p.debit_limit_hr, 'limite', { min: 0, max: 100000 });
      return { assunto: conta.id, proposta: { account_id: conta.id, debit_limit_hr: CurrencyUtil.vazio(p.debit_limit_hr) ? '' : CurrencyUtil.numero(p.debit_limit_hr, 'limite') } };
    }
    if (tipo === 'encerramento') {
      var enc = contaDoGrupo_(p.account_id, groupId);
      if (enc.account_type === 'fundo_comum') throw erro('VALIDATION', 'O Fundo Comum não é encerrado por decisão individual.');
      if (enc.status === 'encerrada') throw erro('VALIDATION', 'Esta conta já está encerrada.');
      return { assunto: enc.id, proposta: { account_id: enc.id, motivo: txt_(p.motivo).slice(0, 300) } };
    }
    if (tipo === 'suspensao' || tipo === 'reativacao') {
      var c = contaDoGrupo_(p.account_id, groupId);
      if (c.account_type === 'fundo_comum') throw erro('VALIDATION', 'O Fundo Comum não é suspenso por decisão individual.');
      return { assunto: c.id, proposta: { account_id: c.id, motivo: txt_(p.motivo).slice(0, 300) } };
    }
    // Tipos Cerrado em Pé (CP-07)
    if (tipo === 'cp_fator') {
      var fcode = txt_(p.fator_code || p.item_code || p.code);
      if (!fcode) throw erro('VALIDATION', 'Informe o código do fator.');
      return { assunto: fcode, proposta: p };
    }
    if (tipo === 'cp_regra') {
      var rcode = txt_(p.rule_id || p.code);
      if (!rcode) throw erro('VALIDATION', 'Informe a regra de recompensa.');
      return { assunto: rcode, proposta: p };
    }
    if (tipo === 'cp_programa') {
      var pid = txt_(p.program_id);
      if (!pid) throw erro('VALIDATION', 'Informe o program_id.');
      return { assunto: pid, proposta: p };
    }
    if (tipo === 'cp_parametro') {
      var chave = txt_(p.chave);
      if (!chave) throw erro('VALIDATION', 'Informe a chave do parâmetro.');
      return { assunto: chave, proposta: p };
    }
    if (tipo === 'cp_estorno' || tipo === 'cp_manter' || tipo === 'cp_fraude') {
      if (typeof CerradoGovernanceService !== 'undefined') {
        return CerradoGovernanceService.validarPropostaClaim(tipo, p);
      }
    }
    if (tipo === 'cp_rateio') {
      var prid = txt_(p.program_id);
      if (!prid) throw erro('VALIDATION', 'Informe o program_id.');
      return { assunto: prid, proposta: p };
    }
    // estorno e manter_lancamento
    var ex = p.exchange_id ? CurrencyExchangeRepository.getById(p.exchange_id) : null;
    if (!ex || String(ex.group_id) !== String(groupId)) throw erro('VALIDATION', 'Troca inexistente neste grupo.');
    if (ex.status !== 'contestada') throw erro('VALIDATION', 'Só uma troca contestada pode ser objeto desta decisão (situação: ' + ex.status + ').');
    return { assunto: ex.id, proposta: { exchange_id: ex.id } };
  }

  function proporDecisao(payload, user) {
    var p = payload && typeof payload === 'object' ? payload : {};
    if (TIPOS.indexOf(p.decision_type) === -1) throw erro('VALIDATION', 'Tipo de decisão inválido. Use: ' + TIPOS.join(', ') + '.');
    if (CurrencyUtil.vazio(p.group_id)) throw erro('VALIDATION', 'Informe o grupo da assembleia.');
    conselhoDoUsuario_(user, p.group_id);
    assertGrupoDaAssembleia_(p.decision_type, p.group_id);
    var v = validarProposta_(p.decision_type, p.proposal, p.group_id);
    assertNaoEhParte_(p.decision_type, v.proposta, user);
    var d = CurrencyDecisionRepository.create({
      decision_type: p.decision_type, subject_ref: v.assunto, proposal_json: JSON.stringify(v.proposta), group_id: p.group_id,
      status: 'proposta', proposed_by: user.id
    });
    AuditService.record('DECISION_PROPOSE', 'CurrencyDecisions', d.id, { decision_type: d.decision_type, subject_ref: d.subject_ref }, user.id);
    return visao_(d);
  }

  function quorumMinimo_(groupId) {
    var membros = CurrencyAccountRepository.list({ group_id: groupId, account_type: 'membro' }).filter(function(c) {
      return c.status === 'ativa' || c.status === 'suspensa';
    }).length;
    return Math.max(1, Math.ceil(membros * CurrencyConfigService.get('QUORUM_PCT') / 100));
  }

  function inteiro_(valor, campo) {
    return CurrencyUtil.numero(valor, campo, { required: true, min: 0, integer: true });
  }

  /**
   * Registra o resultado da assembleia presencial (o app não faz votação online). Exige ata, quórum e que quem registra
   * seja OUTRO membro do Conselho. Maioria simples dos votos válidos aprova.
   */
  function registrarAssembleia(decisionId, resultado, user) {
    var r = resultado && typeof resultado === 'object' ? resultado : {};
    var d = decisao_(decisionId);
    if (d.status !== 'proposta') throw erro('VALIDATION', 'Esta decisão não está mais em proposta (situação: ' + d.status + ').');
    conselhoDoUsuario_(user, d.group_id);
    if (String(d.proposed_by) === String(user.id)) throw erro('FORBIDDEN', 'Quatro olhos: quem propôs não registra a assembleia da própria proposta.');
    var proposta = CurrencyUtil.json(d.proposal_json, {});
    assertNaoEhParte_(d.decision_type, proposta, user);
    var ata = txt_(r.minutes_url);
    if (!/^https?:\/\//i.test(ata)) throw erro('VALIDATION', 'Sem ata, nada é aprovado: informe o link da ata (http ou https).');
    var quando = CurrencyUtil.vazio(r.assembly_date) ? NaN : CurrencyUtil.ms(r.assembly_date);
    if (isNaN(quando)) throw erro('VALIDATION', 'Informe a data da assembleia.');
    if (quando > CurrencyConfigService.agora() + CurrencyUtil.dias(1)) throw erro('VALIDATION', 'A data da assembleia não pode ser futura.');
    var presentes = inteiro_(r.present_count, 'presentes');
    var aFavor = inteiro_(r.votes_for_count, 'votos a favor');
    var contra = inteiro_(r.votes_against_count, 'votos contra');
    var abst = inteiro_(r.abstentions_count, 'abstenções');
    if (aFavor + contra + abst > presentes) throw erro('VALIDATION', 'Os votos somam mais que os presentes.');
    var minimo = quorumMinimo_(d.group_id);
    if (presentes < minimo) throw erro('VALIDATION', 'Sem quórum: são necessários pelo menos ' + minimo + ' presentes (' + CurrencyConfigService.get('QUORUM_PCT') + '% dos membros com conta).');
    if ((d.decision_type === 'cp_regra' || d.decision_type === 'cp_programa') && typeof CerradoGovernanceService !== 'undefined') {
      CerradoGovernanceService.validarAnuenciaFinanciador(proposta);
    }
    var aprovada = aFavor > contra;
    var nova = CurrencyDecisionRepository.update(d.id, {
      assembly_date: CurrencyUtil.iso(quando), present_count: presentes, votes_for_count: aFavor, votes_against_count: contra,
      abstentions_count: abst, minutes_url: ata, status: aprovada ? 'aprovada' : 'rejeitada', approved_by: aprovada ? user.id : ''
    });
    AuditService.record('DECISION_ASSEMBLY', 'CurrencyDecisions', d.id, { status: nova.status, presentes: presentes, a_favor: aFavor, contra: contra }, user.id);
    return visao_(nova);
  }

  function executar_(d, proposta, user) {
    if (d.decision_type.indexOf('cp_') === 0) {
      if (typeof CerradoGovernanceService === 'undefined') {
        throw erro('VALIDATION', 'CerradoGovernanceService não disponível.');
      }
      return CerradoGovernanceService.aplicar(d, proposta, user);
    }
    var inicio = d.assembly_date;
    switch (d.decision_type) {
      case 'carta_principios':
        return { efeito: 'carta registrada' };
      case 'fator':
        if (!CurrencyCatalogRepository.list({ code: proposta.item_code }).some(function(l) { return l.decision_id === d.id; })) {
          CurrencyValuationService.novaVersao(proposta.item_code, proposta.mudancas, d.id, inicio);
        }
        return { efeito: 'nova versão do fator ' + proposta.item_code };
      case 'bonus':
        if (!CurrencyBonusRuleRepository.list({ code: proposta.code }).some(function(l) { return l.decision_id === d.id; })) {
          CurrencyValuationService.novaVersaoBonus(proposta.code, proposta.mudancas, d.id, inicio);
        }
        return { efeito: 'nova versão do bônus ' + proposta.code };
      case 'parametro':
        CurrencyConfigService.set(proposta.chave, proposta.valor);
        return { efeito: 'parâmetro ' + proposta.chave + ' = ' + proposta.valor };
      case 'limite_conta':
        CurrencyAccountService.mudarLimite(proposta.account_id, proposta.debit_limit_hr, user);
        return { efeito: 'limite da conta alterado' };
      case 'suspensao':
        CurrencyAccountService.mudarStatus(proposta.account_id, 'suspensa', user);
        return { efeito: 'conta suspensa' };
      case 'reativacao':
        CurrencyAccountService.mudarStatus(proposta.account_id, 'ativa', user);
        return { efeito: 'conta reativada' };
      case 'encerramento':
        var elo = CurrencyLedgerService.acertarComFundo(proposta.account_id, d.id, user);
        CurrencyAccountService.mudarStatus(proposta.account_id, 'encerrada', user);
        return { efeito: elo ? 'conta encerrada; saldo de ' + elo.value_hr + ' HR acertado com o Fundo Comum (lançamento ' + elo.seq + ')' : 'conta encerrada (saldo zero)' };
      case 'estorno':
        CurrencyLedgerService.estornar(proposta.exchange_id, d.id, user);
        return { efeito: 'troca estornada' };
      case 'manter_lancamento':
        CurrencyLedgerService.manterLancamento(proposta.exchange_id, d.id, user);
        return { efeito: 'lançamento mantido' };
    }
    throw erro('VALIDATION', 'Tipo de decisão inválido.');
  }

  /** Executa a decisão aprovada. Conselho do grupo ou ADMIN (que só executa: não decide). */
  function aplicarDecisao(decisionId, user) {
    var d = decisao_(decisionId);
    if (d.status !== 'aprovada') throw erro('VALIDATION', 'Só uma decisão aprovada em assembleia pode ser aplicada (situação: ' + d.status + ').');
    if (user.role_code !== 'ADMIN') conselhoDoUsuario_(user, d.group_id);
    var proposta = CurrencyUtil.json(d.proposal_json, {});
    assertNaoEhParte_(d.decision_type, proposta, user);
    var efeito = executar_(d, proposta, user);
    var nova = CurrencyDecisionRepository.update(d.id, { status: 'aplicada', applied_at: CurrencyUtil.iso(CurrencyConfigService.agora()) });
    AuditService.record('DECISION_APPLY', 'CurrencyDecisions', d.id, { decision_type: d.decision_type, efeito: efeito.efeito }, user.id);
    var saida = visao_(nova);
    saida.efeito = efeito.efeito;
    return saida;
  }

  function visao_(d) {
    return {
      id: d.id, decision_type: d.decision_type, subject_ref: d.subject_ref, proposal: CurrencyUtil.json(d.proposal_json, {}), group_id: d.group_id,
      assembly_date: txt_(d.assembly_date), present_count: CurrencyUtil.vazio(d.present_count) ? null : Number(d.present_count),
      votes_for_count: CurrencyUtil.vazio(d.votes_for_count) ? null : Number(d.votes_for_count),
      votes_against_count: CurrencyUtil.vazio(d.votes_against_count) ? null : Number(d.votes_against_count),
      abstentions_count: CurrencyUtil.vazio(d.abstentions_count) ? null : Number(d.abstentions_count),
      minutes_url: txt_(d.minutes_url), status: d.status, proposed_by: d.proposed_by, approved_by: txt_(d.approved_by),
      applied_at: txt_(d.applied_at), created_at: d.created_at
    };
  }

  /** Decisões do grupo do usuário (ou de todos, para o ADMIN). A decisão fundadora aparece para todos. */
  function decisoes(filtros, user) {
    var f = filtros && typeof filtros === 'object' ? filtros : {};
    var grupos = (user.groupIds || []).map(String);
    return CurrencyDecisionRepository.list(CurrencyUtil.vazio(f.status) ? {} : { status: f.status }).filter(function(d) {
      if (user.role_code === 'ADMIN' || d.id === CurrencyValuationService.DECISAO_FUNDADORA) return true;
      return grupos.indexOf(String(d.group_id)) !== -1;
    }).map(visao_);
  }

  /** Última carta de princípios aplicada (ou aprovada); sem nenhuma, a fundadora, marcada como aguardando ratificação. */
  function cartaPrincipios() {
    var cartas = CurrencyDecisionRepository.list({ decision_type: 'carta_principios' });
    var preferida = ['aplicada', 'aprovada'].map(function(s) {
      var doStatus = cartas.filter(function(c) { return c.status === s; });
      return doStatus.length ? doStatus[doStatus.length - 1] : null;
    }).filter(Boolean)[0];
    var carta = preferida || cartas.filter(function(c) { return c.id === CurrencyValuationService.DECISAO_FUNDADORA; })[0];
    var texto = carta ? CurrencyUtil.json(carta.proposal_json, {}) : CurrencyValuationService.CARTA_FUNDADORA;
    return {
      decision_id: carta ? carta.id : CurrencyValuationService.DECISAO_FUNDADORA, titulo: texto.titulo || 'Carta de princípios da Hora Regenerativa (HR)',
      texto: texto.texto || [], ratificada: !!preferida
    };
  }

  /** Relatório para a assembleia: números do painel, decisões, contestações e o selo, sem dados pessoais. */
  function relatorioAssembleia(filtros, user) {
    var f = filtros && typeof filtros === 'object' ? filtros : {};
    var grupo = CurrencyUtil.vazio(f.group_id) ? '' : String(f.group_id);
    if (user.role_code !== 'ADMIN') conselhoDoUsuario_(user, grupo);
    var de = CurrencyUtil.vazio(f.inicio) ? NaN : CurrencyUtil.ms(f.inicio);
    var ate = CurrencyUtil.vazio(f.fim) ? NaN : CurrencyUtil.ms(f.fim);
    var painel = CurrencyImpactService.painel({ group_id: grupo, inicio: f.inicio, fim: f.fim }, user);
    var noPeriodo = function(iso) {
      var t = CurrencyUtil.ms(iso);
      return !((!isNaN(de) && t < de) || (!isNaN(ate) && t > ate));
    };
    var decs = CurrencyDecisionRepository.list(grupo ? { group_id: grupo } : {}).filter(function(d) { return noPeriodo(d.created_at); }).map(function(d) {
      return { id: d.id, tipo: d.decision_type, assunto: d.subject_ref, status: d.status, data_assembleia: txt_(d.assembly_date),
        presentes: CurrencyUtil.vazio(d.present_count) ? null : Number(d.present_count), a_favor: CurrencyUtil.vazio(d.votes_for_count) ? null : Number(d.votes_for_count),
        contra: CurrencyUtil.vazio(d.votes_against_count) ? null : Number(d.votes_against_count) };
    });
    var contestacoes = CurrencyExchangeRepository.list(grupo ? { group_id: grupo } : {}).filter(function(e) {
      return (e.status === 'contestada' || e.status === 'estornada' || !CurrencyUtil.vazio(e.contest_reason)) && noPeriodo(e.updated_at || e.created_at);
    }).map(function(e) { return { troca: e.id, item: e.item_code, valor_hr: Number(e.value_hr), situacao: e.status }; });
    var contas = CurrencyAccountRepository.list(grupo ? { group_id: grupo } : {});
    var relatorio = {
      group_id: grupo, periodo: painel.periodo, gerado_em: CurrencyUtil.iso(CurrencyConfigService.agora()),
      impacto: painel.impacto, circulacao: { hr_circuladas: painel.circulacao.hr_circuladas, trocas: painel.circulacao.trocas,
        contas_ativas: painel.circulacao.contas_ativas, contas_paradas: painel.circulacao.contas_paradas,
        contas_perto_do_limite: painel.circulacao.contas_perto_do_limite, saldo_fundo_comum_hr: painel.circulacao.saldo_fundo_comum_hr },
      contas_suspensas: contas.filter(function(c) { return c.status === 'suspensa'; }).length,
      decisoes: decs, contestacoes: contestacoes,
      cadeia: painel.saude.cadeia, selo: CurrencyLedgerService.selo(), invariante: painel.saude.invariante
    };
    return { relatorio: relatorio, csv: csv_(relatorio) };
  }

  function csv_(r) {
    var linhas = ['secao;chave;valor'];
    function add(secao, chave, valor) { linhas.push([secao, chave, String(valor).replace(/;/g, ',')].join(';')); }
    Object.keys(r.impacto).forEach(function(k) { add('impacto', k, r.impacto[k]); });
    Object.keys(r.circulacao).forEach(function(k) { add('circulacao', k, r.circulacao[k]); });
    add('contas', 'suspensas', r.contas_suspensas);
    r.decisoes.forEach(function(d) { add('decisao', d.tipo + ':' + d.assunto, d.status); });
    r.contestacoes.forEach(function(c) { add('contestacao', c.troca, c.situacao + ' ' + c.valor_hr); });
    add('cadeia', 'ok', r.cadeia.ok);
    add('selo', 'seq', r.selo.seq);
    add('selo', 'hash', r.selo.hash);
    return linhas.join('\n');
  }

  /**
   * Roda a função sob o lock do script (AppLockService é reentrante). Mudança de estado lê e grava o mesmo registro: sem o lock,
   * duas chamadas simultâneas passam pela mesma checagem. Quem não consegue o lock recebe BUSY, nunca um estado pela metade.
   */
  function sobLock_(fn) {
    return function() {
      var args = arguments;
      return AppLockService.withScriptLock(function() { return fn.apply(null, args); });
    };
  }

  return {
    TIPOS: TIPOS, proporDecisao: proporDecisao, registrarAssembleia: sobLock_(registrarAssembleia), aplicarDecisao: sobLock_(aplicarDecisao),
    decisoes: decisoes, cartaPrincipios: cartaPrincipios, relatorioAssembleia: relatorioAssembleia, quorumMinimo: quorumMinimo_
  };
})();

function componentContract_CurrencyGovernanceService() {
  return {
    file: 'CurrencyGovernanceService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
