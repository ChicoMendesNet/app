/**
 * @file CurrencyAccountService.gs
 * @description Contas HR dos membros, Fundo Comum de cada grupo, saldo derivado do livro-razão e funções da moeda no grupo.
 * @responsibilities Abre conta (uma por membro), garante o Fundo Comum (um por grupo), calcula saldo, limite e disponível,
 *   confere a invariante (soma dos saldos = 0) e decide quem é Conselho da Moeda, verificador ou técnico do grupo.
 * @integrations CurrencyAccountRepository, CurrencyLedgerRepository, MemberRepository, GroupRepository, UserGroupRepository,
 *   CurrencyConfigService, AuthorizationService, AuditService.
 * @data CurrencyAccounts (escrita só aqui), CurrencyLedger (só leitura).
 * @security O saldo nunca é gravado: vem sempre do livro-razão. A função no grupo é lida na hora de UserGroups.role_in_group,
 *   não da sessão. PRODUTOR só vê a própria conta; CPF e telefone nunca saem por aqui.
 * @extension Limite individual (debit_limit_hr) e suspensão só mudam por decisão de assembleia (CurrencyGovernanceService).
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var CurrencyAccountService = (function() {

  var PAPEIS = ['conselho_moeda', 'verificador'];

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  function ativo_(membro) {
    return String(membro.active).toLowerCase() !== 'false';
  }

  /** Função do usuário na moeda do grupo: 'conselho_moeda' (vale mais), 'verificador' ou ''. */
  function papelNoGrupo(userId, groupId) {
    if (!userId || !groupId) return '';
    var papeis = [];
    UserGroupRepository.list({ user_id: userId, group_id: groupId }).forEach(function(vinculo) {
      if (String(vinculo.active).toLowerCase() === 'false') return;
      CurrencyUtil.lista(vinculo.role_in_group).forEach(function(p) { papeis.push(p); });
    });
    if (papeis.indexOf('conselho_moeda') !== -1) return 'conselho_moeda';
    if (papeis.indexOf('verificador') !== -1) return 'verificador';
    return '';
  }

  /** Conselho do grupo: permissão moeda.council ou cerrado.council E a função conselho_moeda no grupo. O ADMIN técnico não é Conselho. */
  function ehConselho(user, groupId) {
    var temPermissao = AuthorizationService.hasPermission('moeda.council', user) || AuthorizationService.hasPermission('cerrado.council', user);
    return !!user && temPermissao && papelNoGrupo(user.id, groupId) === 'conselho_moeda';
  }

  /** ADMIN, ou quem é Conselho da Moeda em pelo menos um grupo (para o que vale para a rede toda, como a conferência da cadeia). */
  function ehConselhoDeAlgumGrupo(user) {
    if (!user) return false;
    if (user.role_code === 'ADMIN') return true;
    return (user.groupIds || []).some(function(g) { return ehConselho(user, g); });
  }

  function atendeGrupo(user, groupId) {
    var ids = (user && user.groupIds ? user.groupIds : []).map(String);
    return user && user.role_code === 'TECNICO' && ids.indexOf(String(groupId)) !== -1;
  }

  /** Quem lê as contas do grupo: ADMIN, Conselho do grupo e TÉCNICO que atende o grupo. */
  function podeVerGrupo(user, groupId) {
    if (!user || !groupId) return false;
    return user.role_code === 'ADMIN' || ehConselho(user, groupId) || !!atendeGrupo(user, groupId);
  }

  function assertVerGrupo(user, groupId) {
    if (!podeVerGrupo(user, groupId)) throw erro('FORBIDDEN', 'Acesso negado: você não vê as contas deste grupo.');
  }

  function assertConselhoOuAdmin(user, groupId) {
    if (user && user.role_code === 'ADMIN') return;
    if (!ehConselho(user, groupId)) throw erro('FORBIDDEN', 'Acesso negado: só o Conselho da Moeda do grupo faz isto.');
  }

  /**
   * Por que a conta não pode trocar agora ('' = pode). O cadastro muda por fora da moeda (CRUD genérico de membros e grupos,
   * limpeza da demonstração): membro removido, inativo ou que mudou de grupo deixa a conta sem dono válido naquele grupo.
   */
  function impedimentoDaConta(conta) {
    if (!conta) return 'Conta inexistente.';
    if (conta.status !== 'ativa') return 'A conta não está ativa (situação: ' + conta.status + ').';
    if (conta.account_type === 'fundo_comum') {
      var grupo = GroupRepository.getById(conta.group_id);
      if (!grupo || String(grupo.active).toLowerCase() === 'false') return 'O grupo deste Fundo Comum está inativo ou foi removido.';
      return '';
    }
    var membro = MemberRepository.getById(conta.member_id);
    if (!membro) return 'O membro desta conta foi removido do cadastro.';
    if (!ativo_(membro)) return 'O membro desta conta está inativo.';
    if (String(membro.group_id || '') !== String(conta.group_id)) {
      return 'O membro mudou de grupo: a assembleia do grupo de origem precisa encerrar esta conta antes de abrir outra no grupo novo.';
    }
    return '';
  }

  /** Saldo (centésimos de HR) de todas as contas, a partir do livro-razão. */
  function saldosCenti() {
    var mapa = {};
    CurrencyLedgerRepository.list({}).forEach(function(l) {
      var v = CurrencyUtil.centi(l.value_hr);
      mapa[l.creditor_account_id] = (mapa[l.creditor_account_id] || 0) + v;
      mapa[l.debtor_account_id] = (mapa[l.debtor_account_id] || 0) - v;
    });
    return mapa;
  }

  function saldoCenti(accountId) {
    return saldosCenti()[accountId] || 0;
  }

  /** Limite de débito da conta em centésimos: o da conta, ou o padrão do tipo. */
  function limiteCenti(conta) {
    if (conta.debit_limit_hr !== '' && conta.debit_limit_hr !== undefined && conta.debit_limit_hr !== null && isFinite(Number(conta.debit_limit_hr))) {
      return CurrencyUtil.centi(conta.debit_limit_hr);
    }
    return CurrencyUtil.centi(CurrencyConfigService.get(conta.account_type === 'fundo_comum' ? 'LIMITE_FUNDO_COMUM_HR' : 'LIMITE_DEBITO_PADRAO_HR'));
  }

  function visao_(conta, saldos) {
    var saldo = saldos[conta.id] || 0;
    var limite = limiteCenti(conta);
    return {
      id: conta.id, account_type: conta.account_type, group_id: conta.group_id, member_id: conta.member_id || '',
      label: conta.label, status: conta.status,
      saldo_hr: CurrencyUtil.hr(saldo), limite_hr: CurrencyUtil.hr(limite), disponivel_hr: CurrencyUtil.hr(saldo + limite)
    };
  }

  function membroDoUsuario(user) {
    var membros = MemberRepository.list({ user_id: user.id }).filter(ativo_);
    return membros.length ? membros[0] : null;
  }

  /** Conta (e membro) do usuário da sessão. Sem membro ou sem conta: VALIDATION com a orientação para o usuário. */
  function contaDoUsuario(user) {
    var membro = user ? membroDoUsuario(user) : null;
    if (!membro) throw erro('VALIDATION', 'Usuário sem cadastro de membro.');
    var contas = CurrencyAccountRepository.list({ member_id: membro.id }).filter(function(c) {
      return c.status === 'ativa' || c.status === 'suspensa';
    });
    if (!contas.length) throw erro('VALIDATION', 'Você ainda não tem conta HR. Peça ao Conselho da Moeda do seu grupo para abrir a sua.');
    return { conta: contas[0], membro: membro };
  }

  function abrirConta(memberId, user) {
    var membro = MemberRepository.getById(memberId);
    if (!membro) throw erro('VALIDATION', 'Membro inexistente.');
    if (!ativo_(membro)) throw erro('VALIDATION', 'Membro inativo não abre conta.');
    if (!membro.group_id) throw erro('VALIDATION', 'Membro sem grupo não abre conta.');
    // Dado sintético nunca entra no livro-razão real (D-18): a limpeza da demonstração apagaria o membro e deixaria a conta órfã.
    if (String(membro.id).indexOf('DEMO_') === 0) throw erro('VALIDATION', 'Membro de demonstração não abre conta HR.');
    assertConselhoOuAdmin(user, membro.group_id);
    var abertas = CurrencyAccountRepository.list({ member_id: membro.id }).filter(function(c) {
      return c.status === 'ativa' || c.status === 'suspensa';
    });
    if (abertas.length) throw erro('VALIDATION', 'Este membro já tem uma conta HR.');
    var conta = CurrencyAccountRepository.create({
      member_id: membro.id, account_type: 'membro', group_id: membro.group_id,
      label: membro.nickname || membro.full_name || membro.id, debit_limit_hr: '', status: 'ativa',
      opened_at: DateService.nowIso(), created_by: user.id
    });
    AuditService.record('CREATE', 'CurrencyAccounts', conta.id, { account_type: 'membro', group_id: conta.group_id, member_id: membro.id }, user.id);
    return conta;
  }

  /** Um Fundo Comum por grupo. Idempotente: se já existe, devolve o existente. */
  function garantirFundoComum(groupId, user) {
    var grupo = GroupRepository.getById(groupId);
    if (!grupo) throw erro('VALIDATION', 'Grupo inexistente.');
    var existente = CurrencyAccountRepository.list({ group_id: groupId, account_type: 'fundo_comum' }).filter(function(c) {
      return c.status !== 'encerrada';
    });
    if (existente.length) return existente[0];
    var conta = CurrencyAccountRepository.create({
      member_id: '', account_type: 'fundo_comum', group_id: groupId, label: 'Fundo Comum — ' + (grupo.name || groupId),
      debit_limit_hr: '', status: 'ativa', opened_at: DateService.nowIso(), created_by: user ? user.id : ''
    });
    AuditService.record('CREATE', 'CurrencyAccounts', conta.id, { account_type: 'fundo_comum', group_id: groupId }, user ? user.id : '');
    return conta;
  }

  function fundoComumDoGrupo(groupId) {
    var contas = CurrencyAccountRepository.list({ group_id: groupId, account_type: 'fundo_comum' }).filter(function(c) {
      return c.status === 'ativa';
    });
    return contas.length ? contas[0] : null;
  }

  function minhaConta(user) {
    var r = contaDoUsuario(user);
    var visao = visao_(r.conta, saldosCenti());
    visao.funcao_no_grupo = papelNoGrupo(user.id, r.conta.group_id);
    return visao;
  }

  /** Com quem posso trocar: contas ativas do meu grupo (rótulo e tipo, nunca saldo), sem a minha. */
  function contrapartes(user) {
    var minha = contaDoUsuario(user).conta;
    return CurrencyAccountRepository.list({ group_id: minha.group_id }).filter(function(c) {
      return c.id !== minha.id && !impedimentoDaConta(c);
    }).map(function(c) { return { id: c.id, label: c.label, account_type: c.account_type }; });
  }

  function contasDoGrupo(groupId, user) {
    assertVerGrupo(user, groupId);
    var saldos = saldosCenti();
    return CurrencyAccountRepository.list({ group_id: groupId }).map(function(c) { return visao_(c, saldos); });
  }

  /** Soma dos saldos (do grupo, ou da rede toda sem groupId) e lançamentos que apontam para conta inexistente. */
  function invariante(groupId) {
    var todas = CurrencyAccountRepository.list({});
    var existentes = {};
    todas.forEach(function(c) { existentes[c.id] = true; });
    var saldos = saldosCenti();
    var escopo = groupId ? todas.filter(function(c) { return String(c.group_id) === String(groupId); }) : todas;
    var soma = escopo.reduce(function(s, c) { return s + (saldos[c.id] || 0); }, 0);
    var orfaos = [];
    CurrencyLedgerRepository.list({}).forEach(function(l) {
      if (!existentes[l.creditor_account_id] || !existentes[l.debtor_account_id]) orfaos.push(Number(l.seq));
    });
    // Contas ativas que o cadastro deixou sem dono válido: o Conselho precisa levá-las à assembleia (encerramento).
    var comImpedimento = escopo.filter(function(c) { return c.status === 'ativa'; }).map(function(c) {
      return { account_id: c.id, label: c.label, saldo_hr: CurrencyUtil.hr(saldos[c.id] || 0), motivo: impedimentoDaConta(c) };
    }).filter(function(x) { return x.motivo; });
    return { group_id: groupId || '', contas: escopo.length, soma_hr: CurrencyUtil.hr(soma), lancamentos_sem_conta: orfaos,
      contas_com_impedimento: comImpedimento, ok: soma === 0 && orfaos.length === 0 };
  }

  /** Muda o status da conta (suspensa, ativa, encerrada). Só a governança chama, com decisão aplicada. */
  function mudarStatus(accountId, status, user) {
    var conta = CurrencyAccountRepository.getById(accountId);
    if (!conta) throw erro('NOT_FOUND', 'Conta inexistente.');
    var campos = { status: status };
    if (status === 'encerrada') campos.closed_at = DateService.nowIso();
    var nova = CurrencyAccountRepository.update(accountId, campos);
    AuditService.record('UPDATE', 'CurrencyAccounts', accountId, campos, user ? user.id : '');
    return nova;
  }

  /** Limite individual de débito (HR). Vazio devolve a conta ao padrão. Só a governança chama. */
  function mudarLimite(accountId, limiteHr, user) {
    var conta = CurrencyAccountRepository.getById(accountId);
    if (!conta) throw erro('NOT_FOUND', 'Conta inexistente.');
    var valor = '';
    if (!CurrencyUtil.vazio(limiteHr)) valor = CurrencyUtil.numero(limiteHr, 'limite', { min: 0, max: 100000 });
    var nova = CurrencyAccountRepository.update(accountId, { debit_limit_hr: valor });
    AuditService.record('UPDATE', 'CurrencyAccounts', accountId, { debit_limit_hr: valor }, user ? user.id : '');
    return nova;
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
    PAPEIS: PAPEIS, impedimentoDaConta: impedimentoDaConta, papelNoGrupo: papelNoGrupo, ehConselho: ehConselho, ehConselhoDeAlgumGrupo: ehConselhoDeAlgumGrupo, atendeGrupo: atendeGrupo, podeVerGrupo: podeVerGrupo,
    assertVerGrupo: assertVerGrupo, assertConselhoOuAdmin: assertConselhoOuAdmin,
    saldosCenti: saldosCenti, saldoCenti: saldoCenti, limiteCenti: limiteCenti,
    membroDoUsuario: membroDoUsuario, contaDoUsuario: contaDoUsuario, abrirConta: sobLock_(abrirConta),
    garantirFundoComum: sobLock_(garantirFundoComum), fundoComumDoGrupo: fundoComumDoGrupo, minhaConta: minhaConta,
    contasDoGrupo: contasDoGrupo, contrapartes: contrapartes, invariante: invariante, mudarStatus: mudarStatus, mudarLimite: mudarLimite, visao: visao_
  };
})();

function componentContract_CurrencyAccountService() {
  return {
    file: 'CurrencyAccountService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
