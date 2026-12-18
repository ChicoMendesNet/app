/**
 * @file CerradoGovernanceService.gs
 * @description Governança do módulo Cerrado em Pé (CP-07): aplica decisões cp_*, contestação de apuração e relatório da assembleia.
 * @responsibilities Aplicar decisões do tipo cp_* (delegadas pelo CurrencyGovernanceService), contestarApuracao, relatorioAssembleia, cartaPrincipios.
 * @integrations CurrencyGovernanceService (assembleia reutilizada), CarbonService, RewardService, RewardLedgerService, CerradoConfigService, AuditService.
 * @data CurrencyDecisions (tipos cp_*). Efeitos gravados pelos serviços-dono de cada aba.
 * @security Quem propôs não registra a assembleia (quatro olhos). Parte da gleba não decide sobre ela.
 *   Contestação: só o dono da gleba, dentro do prazo CP_PRAZO_CONTESTACAO_DIAS.
 * @extension Tipo de decisão cp_* novo: acrescente em TIPOS_CERRADO e em aplicar().
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var CerradoGovernanceService = (function() {

  /** Tipos de decisão do módulo Cerrado em Pé. */
  var TIPOS_CERRADO = ['cp_fator', 'cp_regra', 'cp_programa', 'cp_parametro', 'cp_estorno', 'cp_manter', 'cp_rateio', 'cp_fraude'];

  function erro(code, message) { return CurrencyUtil.erro(code, message); }
  function txt_(v) { return v === undefined || v === null ? '' : String(v); }
  function json_(v, d) { return CurrencyUtil.json ? CurrencyUtil.json(v, d) : (v && typeof v === 'object' ? v : (function() { try { return JSON.parse(String(v)); } catch (e) { return d; } })()); }

  /**
   * Chamado por CurrencyGovernanceService.aplicarDecisao quando decision_type começa com 'cp_'.
   * A verificação de Conselho e quórum já foram feitas pelo CurrencyGovernanceService.
   */
  function aplicar(decisao, proposta, user) {
    switch (decisao.decision_type) {
      case 'cp_fator':
        // Requer: proposta.fator_code, proposta.mudancas, proposta.fonte_id
        CarbonService.novaVersaoFator(proposta.fator_code, proposta.mudancas || {}, decisao.id, decisao.assembly_date);
        return { efeito: 'nova versão do fator ' + proposta.fator_code };
      case 'cp_regra':
        // Muda RewardRule. Requer: proposta.rule_id, proposta.mudancas
        RewardService.aplicarDecisaoRegra(proposta.rule_id, proposta.mudancas || {}, decisao.id, decisao.assembly_date);
        return { efeito: 'nova versão da regra ' + proposta.rule_id };
      case 'cp_programa':
        // Muda parâmetros do programa. Requer: proposta.program_id, proposta.mudancas
        RewardService.aplicarDecisaoPrograma(proposta.program_id, proposta.mudancas || {}, decisao.id);
        return { efeito: 'programa ' + proposta.program_id + ' atualizado' };
      case 'cp_parametro':
        // Muda Settings com chave CP_*. Requer: proposta.chave, proposta.valor
        CerradoConfigService.set(proposta.chave, proposta.valor);
        return { efeito: 'parâmetro ' + proposta.chave + ' = ' + proposta.valor };
      case 'cp_estorno':
        // Estorna direito não pago. Requer: proposta.claim_id
        RewardLedgerService.estornar(proposta.claim_id, decisao.id, user);
        return { efeito: 'apuração ' + proposta.claim_id + ' estornada' };
      case 'cp_manter':
        // Mantém apuração contestada. Requer: proposta.claim_id
        RewardService.manterApuracao(proposta.claim_id, decisao.id, user);
        return { efeito: 'apuração ' + proposta.claim_id + ' mantida' };
      case 'cp_fraude':
        // Devolução de valor já pago — lança estorno_pago que abate apurações futuras. Requer: proposta.claim_id
        RewardLedgerService.estornarPago(proposta.claim_id, decisao.id, user);
        return { efeito: 'valor pago da apuração ' + proposta.claim_id + ' devolvido (abate futuras)' };
      case 'cp_rateio':
        // Rateio decidido pela assembleia; o rateio real é lançado pelos endpoints de apuração.
        return { efeito: 'rateio registrado' };
    }
    throw erro('VALIDATION', 'Tipo de decisão Cerrado inválido: ' + decisao.decision_type);
  }

  /**
   * Contesta uma apuração. Só o dono da gleba, dentro do prazo CP_PRAZO_CONTESTACAO_DIAS.
   * Status resultante: contestada. Só uma contestação por vez por apuração.
   */
  function contestarApuracao(claimId, motivo, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    if (!txt_(claimId)) throw erro('VALIDATION', 'Informe o claimId da apuração.');
    if (!txt_(motivo) || String(motivo).trim().length < 5) throw erro('VALIDATION', 'Explique o motivo da contestação (mínimo 5 caracteres).');
    return AppLockService.withScriptLock(function() {
      var claim = RewardClaimRepository.getById(claimId);
      if (!claim) throw erro('NOT_FOUND', 'Apuração não encontrada: ' + claimId);
      if (claim.status !== 'aprovada') {
        throw erro('VALIDATION', 'Só uma apuração aprovada pode ser contestada (situação: ' + claim.status + ').');
      }
      // Só o dono da gleba pode contestar
      var area = NativeAreaRepository.getById(claim.area_id);
      if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada: ' + claim.area_id);
      var ehDono = (area.owner_user_id && String(area.owner_user_id) === String(user.id));
      if (!ehDono) {
        var membro = MemberRepository.list({ user_id: user.id, group_id: area.group_id }).filter(function(m) {
          return m.property_id && String(m.property_id) === String(area.property_id);
        })[0];
        if (!membro) throw erro('FORBIDDEN', 'Só o dono da gleba pode contestar a apuração.');
      }
      // Verificar prazo de contestação
      var prazoDias = Number(CerradoConfigService.get('PRAZO_CONTESTACAO_DIAS') || 30);
      var aprovadoEm = claim.approved_at ? CurrencyUtil.ms(claim.approved_at) : 0;
      if (!aprovadoEm || CerradoConfigService.agora() > aprovadoEm + CurrencyUtil.dias(prazoDias)) {
        throw erro('VALIDATION', 'O prazo de contestação desta apuração já passou (' + prazoDias + ' dias após a aprovação).');
      }
      var nova = RewardClaimRepository.update(claimId, {
        status: 'contestada',
        hold_reason: txt_(motivo).trim().slice(0, 500)
      });
      AuditService.record('UPDATE', 'RewardClaims', claimId, { action: 'CONTESTAR', motivo: txt_(motivo).slice(0, 200) }, user.id);
      return nova;
    });
  }

  /**
   * Relatório de assembleia para o módulo Cerrado: selos dos dois livros-razão, decisões cp_*, contestações de apuração.
   * Sem dados pessoais: beneficiário pseudônimo, sem CPF, sem PIX.
   */
  function relatorioAssembleia(filtros, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    if (!RewardService.ehConselhoDeAlgumGrupo(user)) {
      throw erro('FORBIDDEN', 'Só o Conselho do Cerrado ou o ADMIN gera o relatório de assembleia.');
    }
    return dadosDaAssembleia(filtros);
  }

  /** Monta o relatório de assembleia sem conferir quem pede (quem chama já conferiu). Sem dado pessoal. */
  function dadosDaAssembleia(filtros) {
    var f = filtros && typeof filtros === 'object' ? filtros : {};
    var grupo = txt_(f.group_id || f.groupId);
    var de = CurrencyUtil.vazio(f.inicio) ? NaN : CurrencyUtil.ms(f.inicio);
    var ate = CurrencyUtil.vazio(f.fim) ? NaN : CurrencyUtil.ms(f.fim);
    var noPeriodo = function(iso) {
      var t = CurrencyUtil.ms(iso);
      return !((!isNaN(de) && t < de) || (!isNaN(ate) && t > ate));
    };
    // Decisões cp_* do período
    var decisoes = CurrencyDecisionRepository.list({}).filter(function(d) {
      return TIPOS_CERRADO.indexOf(d.decision_type) !== -1 &&
        (!grupo || String(d.group_id) === grupo) &&
        noPeriodo(d.created_at);
    }).map(function(d) {
      return { id: d.id, tipo: d.decision_type, assunto: d.subject_ref, status: d.status,
        data_assembleia: txt_(d.assembly_date), presentes: CurrencyUtil.vazio(d.present_count) ? null : Number(d.present_count),
        a_favor: CurrencyUtil.vazio(d.votes_for_count) ? null : Number(d.votes_for_count),
        contra: CurrencyUtil.vazio(d.votes_against_count) ? null : Number(d.votes_against_count) };
    });
    // Apurações contestadas no período
    var contestacoes = RewardClaimRepository.list(grupo ? { group_id: grupo } : {}).filter(function(c) {
      return c.status === 'contestada' || c.status === 'estornada';
    }).filter(function(c) { return noPeriodo(c.approved_at || c.created_at || ''); }).map(function(c) {
      return { claim_id: c.id, area_id: c.area_id, period: c.period, situacao: c.status,
        direito_centavos: Number(c.direito_centavos || 0) };
    });
    // Selos dos dois livros-razão (para a comunidade comparar)
    var seloMoeda = CurrencyLedgerService.selo();
    var seloCerrado = RewardLedgerService.selo();
    var geradoEm = CurrencyUtil.iso(CerradoConfigService.agora());
    var relatorio = {
      group_id: grupo, periodo: { inicio: txt_(f.inicio), fim: txt_(f.fim) }, gerado_em: geradoEm,
      decisoes_cp: decisoes, contestacoes_apuracao: contestacoes,
      selos: { moeda_hr: seloMoeda, cerrado: seloCerrado }
    };
    return relatorio;
  }

  /** Última carta cp_* aprovada ou a fundadora da moeda (carta de princípios compartilhada). */
  function cartaPrincipios() {
    // Reutiliza a assembleia da HR — retorna a carta de princípios existente
    return CurrencyGovernanceService.cartaPrincipios();
  }

  /** Validação de anuência do financiador (funder_ack_ref) para programas com contrato. */
  function validarAnuenciaFinanciador(proposta) {
    var p = proposta || {};
    var progId = p.program_id;
    if (!progId && p.rule_id && typeof RewardRuleRepository !== 'undefined') {
      var regra = RewardRuleRepository.getById(p.rule_id);
      if (regra) progId = regra.program_id;
    }
    if (progId && typeof RewardProgramRepository !== 'undefined') {
      var prog = RewardProgramRepository.getById(progId);
      if (prog && prog.contract_ref && CurrencyUtil.vazio(p.funder_ack_ref)) {
        throw CurrencyUtil.erro('VALIDATION', 'Sem anuência do financiador (funder_ack_ref), a mudança em programa com contrato não pode ser aprovada.');
      }
    }
  }

  /** Quem é parte da gleba não participa da decisão de estorno, manter ou fraude sobre ela. */
  function assertNaoEhParte(tipo, proposta, user) {
    if (tipo === 'cp_estorno' || tipo === 'cp_manter' || tipo === 'cp_fraude') {
      var claimId = proposta && proposta.claim_id;
      if (claimId && typeof RewardClaimRepository !== 'undefined') {
        var claim = RewardClaimRepository.getById(claimId);
        if (claim && typeof NativeAreaRepository !== 'undefined') {
          var area = NativeAreaRepository.getById(claim.area_id);
          if (area) {
            if (area.owner_user_id && String(area.owner_user_id) === String(user.id)) {
              throw CurrencyUtil.erro('FORBIDDEN', 'Quem é parte da gleba contestada não participa da decisão sobre ela.');
            }
            if (typeof MemberRepository !== 'undefined') {
              var membros = MemberRepository.list({ user_id: user.id, group_id: area.group_id });
              var ehParte = membros.some(function(m) {
                return m.property_id && String(m.property_id) === String(area.property_id);
              });
              if (ehParte) throw CurrencyUtil.erro('FORBIDDEN', 'Quem é parte da gleba contestada não participa da decisão sobre ela.');
            }
          }
        }
      }
    }
  }

  /** Valida proposta de apuração (cp_estorno, cp_manter, cp_fraude). */
  function validarPropostaClaim(tipo, p) {
    if (tipo === 'cp_estorno' || tipo === 'cp_manter') {
      var cid = txt_(p.claim_id);
      if (!cid) throw CurrencyUtil.erro('VALIDATION', 'Informe o claim_id da apuração.');
      var cl = typeof RewardClaimRepository !== 'undefined' ? RewardClaimRepository.getById(cid) : null;
      if (!cl) throw CurrencyUtil.erro('NOT_FOUND', 'Apuração não encontrada: ' + cid);
      if (cl.status !== 'contestada') throw CurrencyUtil.erro('VALIDATION', 'Só uma apuração contestada pode ser objeto desta decisão (situação: ' + cl.status + ').');
      return { assunto: cl.id, proposta: { claim_id: cl.id } };
    }
    if (tipo === 'cp_fraude') {
      var cidF = txt_(p.claim_id);
      if (!cidF) throw CurrencyUtil.erro('VALIDATION', 'Informe o claim_id da apuração.');
      var clF = typeof RewardClaimRepository !== 'undefined' ? RewardClaimRepository.getById(cidF) : null;
      if (!clF) throw CurrencyUtil.erro('NOT_FOUND', 'Apuração não encontrada: ' + cidF);
      if (clF.status !== 'paga') throw CurrencyUtil.erro('VALIDATION', 'Só uma apuração já paga pode ser objeto de estorno por fraude (situação: ' + clF.status + ').');
      return { assunto: clF.id, proposta: { claim_id: clF.id } };
    }
    return null;
  }

  return {
    TIPOS_CERRADO: TIPOS_CERRADO,
    aplicar: aplicar,
    contestarApuracao: contestarApuracao,
    relatorioAssembleia: relatorioAssembleia,
    dadosDaAssembleia: dadosDaAssembleia,
    cartaPrincipios: cartaPrincipios,
    validarAnuenciaFinanciador: validarAnuenciaFinanciador,
    assertNaoEhParte: assertNaoEhParte,
    validarPropostaClaim: validarPropostaClaim
  };
})();

function componentContract_CerradoGovernanceService() {
  return {
    file: 'CerradoGovernanceService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
