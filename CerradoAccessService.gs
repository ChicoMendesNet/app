/**
 * @file CerradoAccessService.gs
 * @description Quem pode verificar, inventariar e liberar glebas do Cerrado em Pé (CP-01 a CP-04): regra única de "parte", função e grupo.
 * @responsibilities ehParte, ehDoGrupo, ehVerificadorDoGrupo, funcoesNoGrupo, podeVerGleba, exigeVerificadorNaoParte, exigeDoGrupo.
 * @integrations MemberRepository, UserGroupRepository, CurrencyAccountService, AuthorizationService.
 * @data Lê Members (property_id) e UserGroups (role_in_group). Não grava nada.
 * @security Quatro olhos: quem é parte da gleba (dono ou membro da propriedade) nunca verifica, inventaria nem libera a própria gleba.
 *   A permissão cerrado.verify sozinha não dá poder: vale TÉCNICO que atende o grupo da gleba, ou a função "verificador" naquele grupo.
 *   O ADMIN técnico não substitui o técnico do grupo.
 * @extension Regra nova de quem pode agir sobre uma gleba entra aqui, e os endpoints e serviços só chamam.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var CerradoAccessService = (function() {

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  function ativo_(vinculo) { return String(vinculo.active).toLowerCase() !== 'false'; }

  /** Parte da gleba: dona dela ou membro da propriedade a que ela pertence. */
  function ehParte(user, area) {
    if (!user || !area) return false;
    if (area.owner_user_id && String(area.owner_user_id) === String(user.id)) return true;
    return MemberRepository.list({ user_id: user.id, group_id: area.group_id }).some(function(m) {
      return m.property_id && String(m.property_id) === String(area.property_id);
    });
  }

  /** O usuário pertence ao grupo (vínculo ativo em UserGroups, ou grupo listado na sessão). ADMIN vale para todos. */
  function ehDoGrupo(user, groupId) {
    if (!user || !groupId) return false;
    if (user.role_code === 'ADMIN') return true;
    if ((user.groupIds || []).map(String).indexOf(String(groupId)) !== -1) return true;
    return UserGroupRepository.list({ user_id: user.id, group_id: groupId }).some(ativo_);
  }

  /** Verificador do grupo: TÉCNICO que atende o grupo, ou quem tem a função "verificador" nele. */
  function ehVerificadorDoGrupo(user, groupId) {
    if (!user || !groupId) return false;
    if (CurrencyAccountService.atendeGrupo(user, groupId)) return true;
    return CurrencyAccountService.papelNoGrupo(user.id, groupId) === 'verificador';
  }

  /** Funções do usuário no grupo (UserGroups.role_in_group, várias separadas por vírgula; vínculo inativo não conta). */
  function funcoesNoGrupo(user, groupId) {
    var saida = [];
    if (!user || !groupId) return saida;
    UserGroupRepository.list({ user_id: user.id, group_id: groupId }).forEach(function(v) {
      if (!ativo_(v)) return;
      CurrencyUtil.lista(v.role_in_group).forEach(function(p) { saida.push(p); });
    });
    return saida;
  }

  /**
   * Quem pode ver os números de uma gleba: ADMIN, a família dona dela, o técnico que atende o grupo e quem tem função de
   * verificador, Conselho ou tesouraria nele. Outra família do mesmo grupo não vê a gleba alheia.
   */
  function podeVerGleba(user, area) {
    if (!user || !area) return false;
    if (user.role_code === 'ADMIN') return true;
    if (ehParte(user, area)) return true;
    if (CurrencyAccountService.atendeGrupo(user, area.group_id)) return true;
    return funcoesNoGrupo(user, area.group_id).some(function(f) {
      return f === 'verificador' || f === 'conselho_moeda' || f === 'tesouraria_cerrado';
    });
  }

  /**
   * Barra o acesso de quem não é do grupo. Mensagem genérica, para não confirmar que a gleba ou o grupo existem.
   * @param {Object} user - sessão
   * @param {string} groupId
   */
  function exigeDoGrupo(user, groupId) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    if (!ehDoGrupo(user, groupId)) throw erro('FORBIDDEN', 'Acesso negado: este grupo não é o seu.');
  }

  /**
   * Quem pode agir como verificador sobre a gleba. Ordem das conferências: parte (mensagem mais clara), depois função no grupo
   * da gleba, depois a permissão cerrado.verify.
   * @param {Object} user - sessão
   * @param {Object} area - gleba
   * @param {string} acao - complemento da mensagem, ex.: "registrar verificação"
   */
  function exigeVerificadorNaoParte(user, area, acao) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada.');
    if (ehParte(user, area)) {
      throw erro('FORBIDDEN', 'Quem é parte da gleba (dono ou proprietário da propriedade) não pode ' + acao + ' da própria gleba.');
    }
    if (!ehVerificadorDoGrupo(user, area.group_id)) {
      throw erro('FORBIDDEN', 'Só o técnico que atende o grupo ou o verificador do grupo pode ' + acao + '.');
    }
    if (!AuthorizationService.hasPermission('cerrado.verify', user)) {
      throw erro('FORBIDDEN', 'Acesso negado: cerrado.verify');
    }
  }

  return {
    ehParte: ehParte,
    ehDoGrupo: ehDoGrupo,
    funcoesNoGrupo: funcoesNoGrupo,
    podeVerGleba: podeVerGleba,
    ehVerificadorDoGrupo: ehVerificadorDoGrupo,
    exigeDoGrupo: exigeDoGrupo,
    exigeVerificadorNaoParte: exigeVerificadorNaoParte
  };
})();

function componentContract_CerradoAccessService() {
  return {
    file: 'CerradoAccessService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
