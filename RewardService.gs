/**
 * @file RewardService.gs
 * @description Recompensa do Cerrado em Pé (CP-04): programa, regras de valor, adesão, apuração, conferência, aprovação, pagamento e encerramento com reserva.
 * @responsibilities criarPrograma, atualizarTermos, abrirPrograma, criarRegra, aderir, conferirEmbargo, situacaoAdesao, apurar, conferir, aprovar, registrarPagamento, encerrarPrograma, registrarPagamentoReserva; regras L01 a L07, L09, L15 e L17.
 * @integrations RewardProgramRepository, RewardRuleRepository, RewardEnrollmentRepository, RewardClaimRepository, RewardLedgerService, StandingCheckService, CarbonService, NativeAreaRepository, MemberRepository, CurrencyAccountService, UnitOfWorkService, AppLockService, AuditService, CerradoConfigService.
 * @data RewardPrograms, RewardRules, RewardEnrollments, RewardClaims (abas readonly; só este serviço escreve). Dinheiro em centavos inteiros.
 * @security Programa e regra só com cerrado.admin e decision_id informado (provisório até o CP-07). Adesão é assinatura do hash dos termos. Sem chave PIX, banco ou CPF.
 * @extension O livro (RewardLedger) só é gravado por RewardLedgerService. Estado derivado é calculado na leitura; o direito usa BigInt (o produto passa de 2^53).
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var RewardService = (function() {

  var SOURCE_TYPES = ['edital_publico', 'doacao', 'contrato_psa', 'compra_voluntaria'];
  var SUBPROGRAMAS = ['biodiversidade', 'carbono', 'recursos_hidricos'];
  /** Cláusulas obrigatórias do termo (L06). A de acesso do poder público só vale com recurso público. */
  var CLAUSULAS = ['partes', 'servico', 'delimitacao_area', 'monitoramento', 'sancoes_graduadas', 'modalidade_pagamento',
    'prazos_min_max', 'revogacao_extincao', 'titularidade_carbono'];
  var CLAUSULA_RECURSO_PUBLICO = 'acesso_dados_poder_publico';
  var TENURE_TYPES = ['propriedade', 'cdru', 'cdu', 'assentamento', 'posse_em_regularizacao', 'outro'];
  /** Posse sem regularização e "outro" ficam retidos até decisão do programa (L02). */
  var TENURE_RETIDA = ['posse_em_regularizacao', 'outro'];
  var COMPROMISSOS = ['produtor_de_agua', 'compensacao_florestal', 'cra', 'servidao_ambiental', 'projeto_carbono'];
  var COMPROMISSOS_DE_COMPENSACAO = ['compensacao_florestal', 'cra', 'servidao_ambiental'];
  var BASE_TYPES = ['area_ha_ano', 'tco2e_incremento', 'peso_legal', 'peso_fito', 'bonus'];
  var LEGAL_STATUS = ['app', 'reserva_legal', 'excedente', 'nao_informado'];
  var FITOFISIONOMIAS = ['mata_ciliar', 'mata_de_galeria', 'mata_seca', 'cerradao', 'cerrado_sentido_restrito', 'parque_de_cerrado',
    'campo_de_murundu', 'palmeiral', 'vereda', 'campo_sujo', 'campo_limpo', 'campo_rupestre'];
  var BONUS_CODES = ['sem_fogo_nao_autorizado', 'vereda_nascente', 'conectividade'];

  var MOTIVO_NOVA_ADESAO = 'nova adesão necessária';
  var MOTIVO_EMBARGO_NAO_CONFERIDO = 'embargo não conferido';
  var MOTIVO_REGULARIDADE = 'regularidade fundiária a confirmar';
  var MOTIVO_COMPENSACAO = 'compromisso de compensação florestal a confirmar';
  var MOTIVO_EMBARGO = 'gleba embargada';
  var MOTIVO_TAC = 'inadimplente em TAC ou termo de compromisso';

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  function locked_(fn) { return AppLockService.withScriptLock(fn); }

  function agoraIso_() { return CurrencyUtil.iso(CerradoConfigService.agora()); }

  function texto_(v) { return v === undefined || v === null ? '' : String(v).trim(); }

  function json_(valor, padrao) {
    if (valor && typeof valor === 'object') return valor;
    try { var lido = JSON.parse(String(valor)); return lido === null || lido === undefined ? padrao : lido; } catch (e) { return padrao; }
  }

  /**
   * Programa e regra mudam por decisão registrada: o decision_id precisa existir em CurrencyDecisions e estar aprovado (ou já
   * aplicado) em assembleia. Não basta informar um texto qualquer.
   */
  function exigeDecisao_(decisionId) {
    var id = texto_(decisionId);
    if (!id) throw erro('VALIDATION', 'Informe o decision_id (decisão registrada em assembleia).');
    var d = SpreadsheetGateway.hasSheet('CurrencyDecisions') ? SpreadsheetGateway.getById('CurrencyDecisions', id) : null;
    if (!d) throw erro('FORBIDDEN', 'Decisão inexistente ou não aprovada: ' + id);
    if (d.status !== 'aprovada' && d.status !== 'aplicada') {
      throw erro('FORBIDDEN', 'A decisão ' + id + ' ainda não foi aprovada em assembleia (situação: ' + d.status + ').');
    }
    return id;
  }

  function exigeTexto_(valor, campo) {
    var t = texto_(valor);
    if (!t) throw erro('VALIDATION', campo + ' é obrigatório.');
    return t;
  }

  function inteiro_(valor, campo, opcoes) {
    if (CurrencyUtil.vazio(valor)) return null;
    var o = Object.assign({ integer: true }, opcoes || {});
    return CurrencyUtil.numero(valor, campo, o);
  }

  function data_(valor, campo) {
    var t = exigeTexto_(valor, campo);
    if (isNaN(CurrencyUtil.ms(t))) throw erro('VALIDATION', campo + ' não é uma data válida.');
    return t;
  }

  function oneOf_(valor, lista, campo) {
    if (lista.indexOf(valor) === -1) throw erro('VALIDATION', campo + ' inválido. Use: ' + lista.join(', ') + '.');
    return valor;
  }

  // ---------- termos (L06, L09)

  /** Cláusulas informadas -> objeto com todas as cláusulas conhecidas (verdadeiro só o que veio marcado). */
  function normalizaClausulas_(entrada) {
    var conhecidas = CLAUSULAS.concat([CLAUSULA_RECURSO_PUBLICO]);
    var marcadas = {};
    var bruto = json_(entrada, {});
    if (Array.isArray(bruto)) bruto.forEach(function(item) { marcadas[String(item)] = true; });
    else Object.keys(bruto).forEach(function(chave) { marcadas[chave] = CurrencyUtil.verdade(bruto[chave]); });
    Object.keys(marcadas).forEach(function(chave) {
      if (conhecidas.indexOf(chave) === -1) throw erro('VALIDATION', 'Cláusula desconhecida: ' + chave + '.');
    });
    var saida = {};
    conhecidas.forEach(function(c) { saida[c] = marcadas[c] === true; });
    return saida;
  }

  function clausulasFaltantes_(programa) {
    var marcadas = normalizaClausulas_(programa.terms_checklist_json);
    var exigidas = CLAUSULAS.slice();
    if (CurrencyUtil.verdade(programa.public_funding)) exigidas.push(CLAUSULA_RECURSO_PUBLICO);
    return exigidas.filter(function(c) { return marcadas[c] !== true; });
  }

  /** Hash dos termos que a família vê e confirma. Mudou o texto, as cláusulas ou a versão: o hash muda e a adesão antiga perde o valor. */
  function hashDosTermos_(programa) {
    return CurrencyUtil.sha256(CurrencyUtil.canonico({
      program_id: String(programa.id),
      terms_version: Number(programa.terms_version),
      terms_text: String(programa.terms_text === undefined || programa.terms_text === null ? '' : programa.terms_text),
      terms_checklist: normalizaClausulas_(programa.terms_checklist_json)
    }));
  }

  /** Avisos do programa, em português simples. L07: privado sem registro no CNPSA não tem a isenção tributária. */
  function avisosDoPrograma_(programa) {
    var avisos = [];
    if (!CurrencyUtil.verdade(programa.public_funding) && !texto_(programa.cnpsa_ref)) {
      avisos.push('Sem registro no CNPSA, a isenção tributária não vale.');
    }
    return avisos;
  }

  function visaoPrograma_(p) {
    return Object.assign({}, p, {
      terms_checklist: normalizaClausulas_(p.terms_checklist_json),
      clausulas_faltantes: clausulasFaltantes_(p),
      content_hash: hashDosTermos_(p),
      avisos: avisosDoPrograma_(p)
    });
  }

  function programa_(programId) {
    var p = RewardProgramRepository.getById(programId);
    if (!p) throw erro('NOT_FOUND', 'Programa não encontrado: ' + programId);
    return p;
  }

  function criarPrograma(payload, decisionId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var p = payload || {};
    var decisao = exigeDecisao_(decisionId);
    var orcamento = inteiro_(p.budget_centavos, 'budget_centavos', { positive: true });
    if (orcamento === null) throw erro('VALIDATION', 'budget_centavos é obrigatório (centavos inteiros).');
    var inicio = data_(p.period_start, 'period_start');
    var fim = data_(p.period_end, 'period_end');
    if (CurrencyUtil.ms(fim) <= CurrencyUtil.ms(inicio)) throw erro('VALIDATION', 'period_end deve ser depois de period_start.');
    var linha = {
      name: exigeTexto_(p.name, 'name'),
      funder_name: exigeTexto_(p.funder_name, 'funder_name'),
      source_type: oneOf_(p.source_type, SOURCE_TYPES, 'source_type'),
      subprograma: oneOf_(p.subprograma, SUBPROGRAMAS, 'subprograma'),
      public_funding: CurrencyUtil.verdade(p.public_funding),
      contract_ref: texto_(p.contract_ref),
      cnpsa_ref: texto_(p.cnpsa_ref),
      budget_centavos: orcamento,
      period_start: inicio,
      period_end: fim,
      terms_version: 1,
      terms_text: texto_(p.terms_text),
      terms_checklist_json: CurrencyUtil.canonico(normalizaClausulas_(p.terms_checklist)),
      status: 'rascunho',
      decision_id: decisao,
      created_by: user.id
    };
    return locked_(function() {
      var criado = RewardProgramRepository.create(linha);
      AuditService.record('INSERT', 'RewardPrograms', criado.id, { name: linha.name, subprograma: linha.subprograma, decision_id: decisao }, user.id);
      return visaoPrograma_(criado);
    });
  }

  /**
   * Muda o texto e as cláusulas. Com o programa aberto, a versão dos termos sobe e as adesões feitas antes passam a exigir
   * nova adesão (T21.12). O programa aberto precisa continuar com todas as cláusulas marcadas.
   */
  function atualizarTermos(programId, termos, decisionId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var decisao = exigeDecisao_(decisionId);
    var t = termos || {};
    return locked_(function() {
      var atual = programa_(programId);
      if (atual.status === 'encerrado') throw erro('VALIDATION', 'Programa encerrado não muda os termos.');
      var mudanca = { decision_id: decisao };
      if (t.terms_text !== undefined) mudanca.terms_text = texto_(t.terms_text);
      if (t.terms_checklist !== undefined) mudanca.terms_checklist_json = CurrencyUtil.canonico(normalizaClausulas_(t.terms_checklist));
      if (mudanca.terms_text === undefined && mudanca.terms_checklist_json === undefined) {
        throw erro('VALIDATION', 'Informe terms_text ou terms_checklist.');
      }
      var futuro = Object.assign({}, atual, mudanca);
      if (atual.status === 'aberto') {
        var faltam = clausulasFaltantes_(futuro);
        if (faltam.length) throw erro('VALIDATION', 'Programa aberto precisa das cláusulas marcadas. Faltam: ' + faltam.join(', ') + '.');
        if (!texto_(futuro.terms_text)) throw erro('VALIDATION', 'Programa aberto precisa do texto dos termos.');
        mudanca.terms_version = Number(atual.terms_version) + 1;
      }
      var novo = RewardProgramRepository.update(programId, mudanca);
      AuditService.record('UPDATE', 'RewardPrograms', programId, { action: 'TERMOS', terms_version: novo.terms_version, decision_id: decisao }, user.id);
      return visaoPrograma_(novo);
    });
  }

  /** Rascunho -> aberto. Só com os termos completos (L06). Programa privado sem CNPSA abre com aviso (L07). */
  function abrirPrograma(programId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    return locked_(function() {
      var atual = programa_(programId);
      if (atual.status !== 'rascunho') throw erro('VALIDATION', 'Só programa em rascunho pode abrir.');
      if (!texto_(atual.terms_text)) throw erro('VALIDATION', 'L06: escreva o texto dos termos antes de abrir o programa.');
      var faltam = clausulasFaltantes_(atual);
      if (faltam.length) throw erro('VALIDATION', 'L06: cláusulas sem marcar: ' + faltam.join(', ') + '.');
      var novo = RewardProgramRepository.update(programId, { status: 'aberto' });
      AuditService.record('UPDATE', 'RewardPrograms', programId, { action: 'ABRIR' }, user.id);
      return visaoPrograma_(novo);
    });
  }

  function listarProgramas(filtros) {
    var f = {};
    if (filtros && filtros.status) f.status = filtros.status;
    if (filtros && filtros.subprograma) f.subprograma = filtros.subprograma;
    return RewardProgramRepository.list(f).map(visaoPrograma_);
  }

  // ---------- regras de valor (versionadas)

  function validaRegra_(r, programa) {
    var base = oneOf_(r.base_type, BASE_TYPES, 'base_type');
    var aplica = texto_(r.applies_to);
    var campos = { rate_centavos: null, weight_permil: null, bonus_pct: null };
    if (base === 'area_ha_ano' || base === 'tco2e_incremento') {
      var tipoDaGleba = base === 'area_ha_ano' ? 'conservacao' : 'restauracao';
      aplica = aplica || tipoDaGleba;
      if (aplica !== tipoDaGleba) throw erro('VALIDATION', base + ' vale para glebas de ' + tipoDaGleba + '.');
      if (base === 'area_ha_ano' && programa.subprograma === 'carbono') throw erro('VALIDATION', 'Programa de carbono paga pelo incremento (tco2e_incremento), não por área.');
      if (base === 'tco2e_incremento' && programa.subprograma === 'biodiversidade') throw erro('VALIDATION', 'Programa de biodiversidade paga por área (area_ha_ano), não por incremento.');
      campos.rate_centavos = inteiro_(r.rate_centavos, 'rate_centavos', { min: 0 });
    } else if (base === 'peso_legal') {
      oneOf_(aplica, LEGAL_STATUS, 'applies_to');
      campos.weight_permil = inteiro_(r.weight_permil, 'weight_permil', { min: 0, max: 10000 });
    } else if (base === 'peso_fito') {
      oneOf_(aplica, FITOFISIONOMIAS, 'applies_to');
      campos.weight_permil = inteiro_(r.weight_permil, 'weight_permil', { min: 0, max: 10000 });
    } else {
      oneOf_(aplica, BONUS_CODES, 'applies_to');
      campos.bonus_pct = inteiro_(r.bonus_pct, 'bonus_pct', { min: 0, max: 100 });
    }
    return { base_type: base, applies_to: aplica, rate_centavos: campos.rate_centavos, weight_permil: campos.weight_permil, bonus_pct: campos.bonus_pct };
  }

  /**
   * Cria a regra, ou uma nova versão se (programa, código) já existe. Vigente exige valor e decision_id; sem decisão ou sem valor
   * a regra fica pendente_decisao e a apuração a trata como pendente (nunca como 0 nem como cheia).
   */
  function criarRegra(payload, decisionId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var r = payload || {};
    var codigo = exigeTexto_(r.code, 'code');
    if (!/^[A-Z0-9_]{3,40}$/.test(codigo)) throw erro('VALIDATION', 'code deve ter 3 a 40 caracteres: letras maiúsculas, números e _.');
    var programa = programa_(exigeTexto_(r.program_id, 'program_id'));
    if (programa.status === 'encerrado') throw erro('VALIDATION', 'Programa encerrado não recebe regra.');
    var valores = validaRegra_(r, programa);
    var decisao = texto_(decisionId);
    var status = r.status === 'pendente_decisao' ? 'pendente_decisao' : 'vigente';
    if (status === 'vigente') {
      // Sem atalho para decisão "de teste": a decisão precisa existir e estar aprovada (ou já aplicada) em assembleia.
      exigeDecisao_(decisao);
      var semValor = valores.base_type === 'bonus' ? valores.bonus_pct === null
        : (valores.base_type === 'peso_legal' || valores.base_type === 'peso_fito') ? valores.weight_permil === null
        : valores.rate_centavos === null;
      if (semValor) throw erro('VALIDATION', 'Regra vigente exige o valor. Sem valor, use status pendente_decisao.');
    }
    var desde = r.valid_from ? data_(r.valid_from, 'valid_from') : agoraIso_();
    return UnitOfWorkService.run(function(uow) {
      var versoes = uow.list(RewardRuleRepository, { program_id: programa.id, code: codigo });
      var anterior = versoes.sort(function(a, b) { return Number(b.version) - Number(a.version); })[0];
      var nova = uow.create(RewardRuleRepository, Object.assign({
        program_id: programa.id, code: codigo, version: anterior ? Number(anterior.version) + 1 : 1,
        valid_from: desde, valid_to: '', decision_id: decisao, status: status
      }, valores));
      if (anterior && anterior.status !== 'substituido') uow.update(RewardRuleRepository, anterior.id, { status: 'substituido', valid_to: desde });
      AuditService.record('INSERT', 'RewardRules', nova.id, { program_id: programa.id, code: codigo, version: nova.version, status: status, decision_id: decisao }, user.id);
      return nova;
    });
  }

  function listarRegras(programId) {
    return RewardRuleRepository.list({ program_id: programId }).sort(function(a, b) {
      return a.code === b.code ? Number(a.version) - Number(b.version) : (a.code < b.code ? -1 : 1);
    });
  }

  // ---------- adesão

  /** Parte da gleba: dona dela ou membro da propriedade. Parte não confere o próprio embargo (quatro olhos). */
  function ehParte_(user, area) { return CerradoAccessService.ehParte(user, area); }

  function membroDaFamilia_(user, area) {
    var membros = MemberRepository.list({ user_id: user.id, group_id: area.group_id });
    var daPropriedade = membros.filter(function(m) { return m.property_id && String(m.property_id) === String(area.property_id); })[0];
    return daPropriedade || membros[0] || null;
  }

  /** Retenções que valem desde a adesão (L02 e L15). */
  function retencoesDaAdesao_(programa, tenureType, compromissos) {
    var motivos = [];
    if (TENURE_RETIDA.indexOf(tenureType) !== -1) motivos.push(MOTIVO_REGULARIDADE);
    var compensa = compromissos.some(function(c) { return COMPROMISSOS_DE_COMPENSACAO.indexOf(c) !== -1; });
    if (compensa && programa.subprograma === 'biodiversidade') motivos.push(MOTIVO_COMPENSACAO);
    return motivos;
  }

  /** Compromissos declarados que impedem a adesão a este subprograma (L05, L15). */
  function bloqueioPorCompromisso_(programa, compromissos) {
    var sub = programa.subprograma;
    if (compromissos.indexOf('produtor_de_agua') !== -1 && (sub === 'biodiversidade' || sub === 'carbono')) {
      return 'L05: a área já está no Produtor de Água; não entra em programa de ' + sub + '.';
    }
    if (sub === 'carbono') {
      var impede = compromissos.filter(function(c) { return COMPROMISSOS_DE_COMPENSACAO.concat(['projeto_carbono']).indexOf(c) !== -1; });
      if (impede.length) return 'L05/L15: a área tem compromisso (' + impede.join(', ') + ') que impede incremento de carbono neste programa.';
    }
    return '';
  }

  function aderir(programId, areaId, contentHash, dados, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var d = dados || {};
    var programa = programa_(programId);
    if (programa.status !== 'aberto') throw erro('VALIDATION', 'O programa não está aberto para adesão.');
    var hashAtual = hashDosTermos_(programa);
    if (texto_(contentHash) !== hashAtual) {
      throw erro('VALIDATION', 'Os termos mudaram ou o hash não confere. Leia os termos de novo e confirme.');
    }
    var area = NativeAreaRepository.getById(areaId);
    if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada: ' + areaId);
    if (!ehParte_(user, area)) throw erro('FORBIDDEN', 'Só a família dona da gleba adere ao programa.');
    var membro = membroDaFamilia_(user, area);
    if (!membro) throw erro('FORBIDDEN', 'Cadastro de membro da família não encontrado.');
    if (area.status !== 'ativa') throw erro('VALIDATION', 'Só gleba ativa adere ao programa.');

    // L05: conservação entra em biodiversidade, restauração em carbono. Recursos hídricos não restringe o tipo.
    if (programa.subprograma === 'biodiversidade' && area.area_type !== 'conservacao') {
      throw erro('VALIDATION', 'L05: programa de biodiversidade só aceita glebas de conservação.');
    }
    if (programa.subprograma === 'carbono' && area.area_type !== 'restauracao') {
      throw erro('VALIDATION', 'L05: programa de carbono só aceita glebas de restauração.');
    }

    // L01: o recibo do CAR é obrigatório. Vale o informado na adesão ou o já cadastrado na gleba.
    var carRef = texto_(d.car_ref) || texto_(area.car_ref);
    if (!carRef) throw erro('VALIDATION', 'L01: informe o número do recibo do CAR (car_ref) para aderir.');
    var tenureType = oneOf_(texto_(d.tenure_type), TENURE_TYPES, 'tenure_type');
    var compromissos = CurrencyUtil.lista(d.outros_compromissos);
    compromissos.forEach(function(c) { oneOf_(c, COMPROMISSOS, 'outros_compromissos'); });
    var bloqueio = bloqueioPorCompromisso_(programa, compromissos);
    if (bloqueio) throw erro('VALIDATION', bloqueio);
    var motivos = retencoesDaAdesao_(programa, tenureType, compromissos);

    return UnitOfWorkService.run(function(uow) {
      var daGleba = uow.list(RewardEnrollmentRepository, { area_id: area.id }).filter(function(e) { return e.status !== 'encerrada'; });
      var mesmoPrograma = null;
      daGleba.forEach(function(e) {
        if (String(e.program_id) === String(programa.id)) { mesmoPrograma = e; return; }
        var outro = RewardProgramRepository.getById(e.program_id);
        if (outro && outro.status !== 'encerrado' && outro.subprograma !== programa.subprograma) {
          throw erro('VALIDATION', 'L05: a gleba já tem adesão ativa no subprograma ' + outro.subprograma + '; uma gleba, um subprograma.');
        }
      });
      if (mesmoPrograma && mesmoPrograma.content_hash === hashAtual) {
        return Object.assign({ duplicado: true }, visaoAdesao_(mesmoPrograma));
      }
      var instante = agoraIso_();
      if (mesmoPrograma) uow.update(RewardEnrollmentRepository, mesmoPrograma.id, { status: 'encerrada', ended_at: instante });
      var criada = uow.create(RewardEnrollmentRepository, {
        program_id: programa.id, area_id: area.id, member_id: membro.id, group_id: area.group_id,
        terms_version: Number(programa.terms_version), content_hash: hashAtual, car_ref: carRef,
        tenure_type: tenureType, tenure_ref: texto_(d.tenure_ref),
        outros_compromissos_json: CurrencyUtil.canonico(compromissos.slice().sort()),
        embargo_checked_at: '', embargo_checked_by: '', tac_inadimplente: false,
        compartilha_geometria: CurrencyUtil.verdade(d.compartilha_geometria),
        accepted_by: user.id, accepted_at: instante,
        status: motivos.length ? 'retida' : 'ativa', hold_reason: motivos.join('; '), ended_at: ''
      });
      AuditService.record('INSERT', 'RewardEnrollments', criada.id, { program_id: programa.id, area_id: area.id, content_hash: hashAtual, status: criada.status }, user.id);
      return Object.assign({ duplicado: false }, visaoAdesao_(criada));
    });
  }

  /**
   * Situação efetiva da adesão, sempre calculada na leitura (a apuração usa a mesma função):
   * termos mudados -> retida "nova adesão necessária"; programa com recurso público sem embargo conferido -> retida;
   * embargo ou TAC inadimplente -> inelegivel (L03).
   */
  function situacaoAdesao(adesao) {
    var e = adesao;
    if (e.status === 'encerrada') return { status: 'encerrada', hold_reason: '' };
    var programa = RewardProgramRepository.getById(e.program_id);
    if (!programa) return { status: 'retida', hold_reason: 'programa não encontrado' };
    if (String(e.content_hash) !== hashDosTermos_(programa)) return { status: 'retida', hold_reason: MOTIVO_NOVA_ADESAO };
    if (e.status === 'inelegivel') return { status: 'inelegivel', hold_reason: texto_(e.hold_reason) };
    var publico = CurrencyUtil.verdade(programa.public_funding);
    if (publico && CurrencyUtil.verdade(e.tac_inadimplente)) return { status: 'inelegivel', hold_reason: MOTIVO_TAC };
    var motivos = [];
    if (e.status === 'retida' && texto_(e.hold_reason)) motivos.push(texto_(e.hold_reason));
    if (publico && !texto_(e.embargo_checked_at)) motivos.push(MOTIVO_EMBARGO_NAO_CONFERIDO);
    return motivos.length ? { status: 'retida', hold_reason: motivos.join('; ') } : { status: 'ativa', hold_reason: '' };
  }

  function visaoAdesao_(e) {
    var s = situacaoAdesao(e);
    return Object.assign({}, e, { situacao: s.status, motivo_retencao: s.hold_reason });
  }

  /**
   * Técnico que não é parte confere embargo e TAC da gleba (L03). Registra quem, quando e o resultado. Só em programa com recurso público.
   * dados: { embargada, tac_inadimplente }. Conferir de novo com tudo falso libera a adesão (continuam valendo as retenções da adesão).
   */
  function conferirEmbargo(enrollmentId, dados, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var d = dados || {};
    return locked_(function() {
      var adesao = RewardEnrollmentRepository.getById(enrollmentId);
      if (!adesao) throw erro('NOT_FOUND', 'Adesão não encontrada: ' + enrollmentId);
      if (adesao.status === 'encerrada') throw erro('VALIDATION', 'Adesão encerrada.');
      var programa = programa_(adesao.program_id);
      if (!CurrencyUtil.verdade(programa.public_funding)) {
        throw erro('VALIDATION', 'Embargo só se confere em programa com recurso público.');
      }
      var area = NativeAreaRepository.getById(adesao.area_id);
      if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada: ' + adesao.area_id);
      // Parte, depois função no grupo (técnico que atende ou verificador), depois a permissão cerrado.verify.
      CerradoAccessService.exigeVerificadorNaoParte(user, area, 'conferir o embargo');
      var embargada = CurrencyUtil.verdade(d.embargada);
      var tac = CurrencyUtil.verdade(d.tac_inadimplente);
      var mudanca = { embargo_checked_at: agoraIso_(), embargo_checked_by: user.id, tac_inadimplente: tac };
      if (embargada || tac) {
        mudanca.status = 'inelegivel';
        mudanca.hold_reason = embargada ? MOTIVO_EMBARGO : MOTIVO_TAC;
      } else {
        var motivos = retencoesDaAdesao_(programa, adesao.tenure_type, CurrencyUtil.lista(adesao.outros_compromissos_json));
        mudanca.status = motivos.length ? 'retida' : 'ativa';
        mudanca.hold_reason = motivos.join('; ');
      }
      var nova = RewardEnrollmentRepository.update(enrollmentId, mudanca);
      AuditService.record('UPDATE', 'RewardEnrollments', enrollmentId, { action: 'CONFERIR_EMBARGO', embargada: embargada, tac_inadimplente: tac }, user.id);
      return visaoAdesao_(nova);
    });
  }

  /** Adesões que o usuário pode ver: ADMIN todas; TÉCNICO as dos grupos que atende; família as próprias. */
  function listarAdesoes(user, filtros) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var f = {};
    if (filtros && filtros.program_id) f.program_id = filtros.program_id;
    if (filtros && filtros.area_id) f.area_id = filtros.area_id;
    var todas = RewardEnrollmentRepository.list(f);
    if (user.role_code !== 'ADMIN') {
      var grupos = (user.groupIds || []).map(String);
      var meus = MemberRepository.list({ user_id: user.id }).map(function(m) { return String(m.id); });
      todas = todas.filter(function(e) {
        if (user.role_code === 'TECNICO') return grupos.indexOf(String(e.group_id)) !== -1;
        return meus.indexOf(String(e.member_id)) !== -1;
      });
    }
    return todas.map(visaoAdesao_);
  }

  // ---------- apuração (CP-04, 2ª fatia)

  var PAPEL_CONSELHO = 'conselho_moeda';
  var PAPEL_TESOURARIA = 'tesouraria_cerrado';
  var ESTADOS_RECALCULAVEIS = ['apurada', 'retida'];

  /** Funções do usuário no grupo (UserGroups.role_in_group, várias separadas por vírgula). */
  function funcoes_(userId, groupId) {
    var saida = [];
    UserGroupRepository.list({ user_id: userId, group_id: groupId }).forEach(function(v) {
      if (String(v.active).toLowerCase() === 'false') return;
      CurrencyUtil.lista(v.role_in_group).forEach(function(p) { saida.push(p); });
    });
    return saida;
  }

  function ehConselho_(user, groupId) {
    return AuthorizationService.hasPermission('cerrado.council', user) && funcoes_(user.id, groupId).indexOf(PAPEL_CONSELHO) !== -1;
  }

  function ehTesouraria_(user, groupId) {
    return AuthorizationService.hasPermission('cerrado.treasury', user) && funcoes_(user.id, groupId).indexOf(PAPEL_TESOURARIA) !== -1;
  }

  /** Técnico que atende o grupo ou verificador do grupo (confere apuração e embargo). */
  function ehTecnicoOuVerificador_(user, groupId) {
    return !!CurrencyAccountService.atendeGrupo(user, groupId) || funcoes_(user.id, groupId).indexOf('verificador') !== -1;
  }

  /** Quem apura: Conselho do grupo ou TÉCNICO que atende o grupo. O ADMIN técnico não apura. */
  function podeApurar_(user, groupId) {
    return ehConselho_(user, groupId) || !!CurrencyAccountService.atendeGrupo(user, groupId);
  }

  /** a * b / den com meio-para-cima, em BigInt: o produto do direito passa de 2^53. */
  function divMeioCimaBig_(a, den) {
    return (a + den / BigInt(2)) / den;
  }

  function reais_(centavos) {
    var n = Number(centavos);
    var inteiro = Math.floor(n / 100);
    var resto = n - inteiro * 100;
    var milhares = String(inteiro);
    var pontuado = '';
    while (milhares.length > 3) { pontuado = '.' + milhares.slice(-3) + pontuado; milhares = milhares.slice(0, -3); }
    return 'R$ ' + milhares + pontuado + ',' + (resto < 10 ? '0' : '') + resto;
  }

  function decimal_(valor, casas) { return Number(valor).toFixed(casas).replace('.', ','); }

  /** Última versão de cada código de regra do programa (vigente ou pendente_decisao; as substituídas ficam fora). */
  function regrasAtuais_(programId) {
    var porCodigo = {};
    RewardRuleRepository.list({ program_id: programId }).forEach(function(r) {
      if (r.status === 'substituido') return;
      if (!porCodigo[r.code] || Number(r.version) > Number(porCodigo[r.code].version)) porCodigo[r.code] = r;
    });
    return Object.keys(porCodigo).map(function(k) { return porCodigo[k]; });
  }

  /** Regra para (base, aplica-a). Prefere a vigente; devolve também a pendente, para a apuração reter. */
  function regraDe_(regras, base, aplica) {
    var achadas = regras.filter(function(r) { return r.base_type === base && (aplica === null || r.applies_to === aplica); });
    return achadas.filter(function(r) { return r.status === 'vigente'; })[0] || achadas[0] || null;
  }

  function regraComValor_(r, campo) {
    return !!r && r.status === 'vigente' && !CurrencyUtil.vazio(r[campo]);
  }

  var MOTIVO_REGRA_PENDENTE = 'regra pendente de decisão';

  function retida_(motivo, extra) {
    return Object.assign({
      status: 'retida', hold_reason: motivo, situacao: '', elegivel_m2: '', tco2e_conservador_kg: '', direito_centavos: '',
      parcela_centavos: '', reserva_centavos: '', teto_aplicado: false, calc: { explicacao: 'Retida: ' + motivo + '.' }
    }, extra || {});
  }

  /** Teto por família (CP_TETO_FAMILIA_CENTAVOS; vazio = sem teto). Família = propriedade. */
  function aplicaTeto_(direito, area, acumulado) {
    var teto = CerradoConfigService.get('TETO_FAMILIA_CENTAVOS');
    var chave = String(area.property_id);
    var usado = acumulado[chave] || 0;
    var aplicado = false;
    if (!CurrencyUtil.vazio(teto)) {
      var restante = Math.max(0, Number(teto) - usado);
      if (direito > restante) { direito = restante; aplicado = true; }
    }
    acumulado[chave] = usado + direito;
    return { direito: direito, aplicado: aplicado };
  }

  /** Parcela paga agora e reserva de permanência. A reserva é a diferença: parcela + reserva = direito sempre. */
  function repartir_(direito) {
    var pct = Number(CerradoConfigService.get('RESERVA_PERMANENCIA_PCT'));
    var parcela = CurrencyUtil.divMeioCima(direito * (100 - pct), 100);
    return { pct: pct, parcela: parcela, reserva: direito - parcela };
  }

  function bonusAplicaveis_(regras, area, situacao) {
    var lista = [];
    regras.filter(function(r) { return r.base_type === 'bonus' && regraComValor_(r, 'bonus_pct'); }).forEach(function(r) {
      var vale = false;
      if (r.applies_to === 'sem_fogo_nao_autorizado') vale = situacao.fogo_nao_autorizado === false;
      // vereda_nascente: pelo tipo da gleba. conectividade depende do CP-06 e não é concedida aqui.
      if (r.applies_to === 'vereda_nascente') vale = area.phytophysiognomy === 'vereda';
      if (vale) lista.push({ code: r.applies_to, pct: Number(r.bonus_pct) });
    });
    return lista;
  }

  function nomeDoBonus_(codigo) {
    return { sem_fogo_nao_autorizado: 'sem fogo não autorizado', vereda_nascente: 'vereda ou nascente' }[codigo] || codigo;
  }

  function conservacao_(area, sit, regras, acumulado) {
    var base = regraDe_(regras, 'area_ha_ano', 'conservacao');
    if (!regraComValor_(base, 'rate_centavos')) return retida_('regra de valor ausente ou pendente', { situacao: sit.situacao });
    var pesoLegal = regraDe_(regras, 'peso_legal', area.legal_status);
    var pesoFito = regraDe_(regras, 'peso_fito', area.phytophysiognomy);
    // Peso pendente ou sem regra: a gleba fica retida. Nunca 0 nem 1000 por conta própria.
    if (!regraComValor_(pesoLegal, 'weight_permil') || !regraComValor_(pesoFito, 'weight_permil')) {
      return retida_(MOTIVO_REGRA_PENDENTE, { situacao: sit.situacao });
    }
    var m2 = Math.round(Number(sit.elegivel_m2));
    var bonus = bonusAplicaveis_(regras, area, sit);
    var somaBonus = bonus.reduce(function(s, b) { return s + b.pct; }, 0);
    var rate = Number(base.rate_centavos);
    var wl = Number(pesoLegal.weight_permil);
    var wf = Number(pesoFito.weight_permil);
    var produto = BigInt(m2) * BigInt(rate) * BigInt(wl) * BigInt(wf);
    var semBonus = Number(divMeioCimaBig_(produto, BigInt(10000) * BigInt(1000) * BigInt(1000)));
    // Um único arredondamento, com o bônus dentro da fórmula.
    var bruto = Number(divMeioCimaBig_(produto * BigInt(100 + somaBonus), BigInt(10000) * BigInt(1000) * BigInt(1000) * BigInt(100)));
    var teto = aplicaTeto_(bruto, area, acumulado);
    var rep = repartir_(teto.direito);
    var explicacao = decimal_(m2 / 10000, 2) + ' ha × ' + reais_(rate) + ' × ' + decimal_(wl / 1000, 3) + ' × ' + decimal_(wf / 1000, 3) +
      ' = ' + reais_(semBonus) +
      (bonus.length ? bonus.map(function(b) { return '; +' + b.pct + '% ' + nomeDoBonus_(b.code) + ' = ' + reais_(bruto); }).join('') : '') +
      (teto.aplicado ? '; limitado ao teto da família: ' + reais_(teto.direito) : '') +
      '; reserva de ' + rep.pct + '% = ' + reais_(rep.reserva) + '; a pagar agora ' + reais_(rep.parcela);
    return {
      status: 'apurada', hold_reason: '', situacao: sit.situacao, elegivel_m2: m2, tco2e_conservador_kg: '',
      direito_centavos: teto.direito, parcela_centavos: rep.parcela, reserva_centavos: rep.reserva, teto_aplicado: teto.aplicado,
      calc: { base_type: 'area_ha_ano', rate_centavos: rate, weight_legal_permil: wl, weight_fito_permil: wf, bonus: bonus,
        direito_bruto_centavos: bruto, reserva_pct: rep.pct, explicacao: explicacao }
    };
  }

  function restauracao_(area, sit, regras, acumulado, ano) {
    var base = regraDe_(regras, 'tco2e_incremento', 'restauracao');
    if (!regraComValor_(base, 'rate_centavos')) return retida_('regra de valor ausente ou pendente', { situacao: sit.situacao });
    var par = CarbonService.inventariosDoIncremento(area.id, ano);
    var inv1 = par.inv1;
    var inv2 = par.inv2;
    if (!inv2) return retida_('sem inventário no período', { situacao: sit.situacao });
    if (!inv1) return retida_('falta o inventário anterior para medir o incremento', { situacao: sit.situacao });
    var inc;
    try {
      inc = CarbonService.incremento(area.id, inv1.inventory_date, inv2.inventory_date);
    } catch (e) {
      if (e.code === 'VALIDATION') return retida_(e.message, { situacao: sit.situacao });
      throw e;
    }
    // Só o limite inferior (conservador) paga. Sem ele o incremento não é calculável: retida, nunca 0.
    if (inc.conservador_kg === undefined) return retida_((inc.avisos && inc.avisos[0]) || 'incremento não calculável', { situacao: sit.situacao });
    var rate = Number(base.rate_centavos);
    var bruto = sit.situacao === 'perda_total' ? 0 : CurrencyUtil.divMeioCima(Number(inc.conservador_kg) * rate, 1000);
    var teto = aplicaTeto_(bruto, area, acumulado);
    var rep = repartir_(teto.direito);
    var explicacao = decimal_(Number(inc.conservador_kg) / 1000, 3) + ' tCO₂e (limite inferior) × ' + reais_(rate) + '/tCO₂e = ' + reais_(bruto) +
      (teto.aplicado ? '; limitado ao teto da família: ' + reais_(teto.direito) : '') +
      '; reserva de ' + rep.pct + '% = ' + reais_(rep.reserva) + '; a pagar agora ' + reais_(rep.parcela);
    return {
      status: 'apurada', hold_reason: '', situacao: sit.situacao, elegivel_m2: Math.round(Number(sit.elegivel_m2)),
      tco2e_conservador_kg: Number(inc.conservador_kg), direito_centavos: teto.direito, parcela_centavos: rep.parcela,
      reserva_centavos: rep.reserva, teto_aplicado: teto.aplicado,
      calc: { base_type: 'tco2e_incremento', rate_centavos: rate, inventario_inicial: inv1.inventory_date, inventario_final: inv2.inventory_date,
        direito_bruto_centavos: bruto, reserva_pct: rep.pct, explicacao: explicacao }
    };
  }

  function calcularApuracao_(programa, adesao, regras, periodo, acumulado) {
    var s = situacaoAdesao(adesao);
    if (s.status !== 'ativa') return retida_(s.hold_reason || ('adesão ' + s.status));
    var area = NativeAreaRepository.getById(adesao.area_id);
    if (!area) return retida_('gleba não encontrada');
    if (area.status !== 'ativa') return retida_('gleba não está ativa');
    if (area.geo_status !== 'valida') return retida_('gleba em quarentena');
    var sit = StandingCheckService.situacao(area.id, { ano: Number(periodo) });
    if (sit.situacao === 'sem_verificacao') return retida_('aguardando visita', { situacao: 'sem_verificacao' });
    if (sit.situacao === 'desconhecido') return retida_('situação de permanência desconhecida', { situacao: 'desconhecido' });
    if (area.area_type === 'restauracao') return restauracao_(area, sit, regras, acumulado, Number(periodo));
    return conservacao_(area, sit, regras, acumulado);
  }

  function hashDaApuracao_(c, base) {
    return CurrencyUtil.sha256(CurrencyUtil.canonico({
      program_id: String(base.program_id), area_id: String(base.area_id), period: String(base.period), status: c.status,
      hold_reason: c.hold_reason, situacao: c.situacao, elegivel_m2: c.elegivel_m2, tco2e_conservador_kg: c.tco2e_conservador_kg,
      direito_centavos: c.direito_centavos, parcela_centavos: c.parcela_centavos, reserva_centavos: c.reserva_centavos,
      teto_aplicado: c.teto_aplicado, calc: c.calc
    }));
  }

  /**
   * Apura o período (ano, "2026") para as adesões do programa que o usuário atende. Idempotente por (programa, gleba, período):
   * apuração retida ou apurada é recalculada; conferida, aprovada ou paga não muda.
   */
  function apurar(programId, periodo, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var per = texto_(periodo);
    if (!/^\d{4}$/.test(per)) throw erro('VALIDATION', 'Informe o período como ano com 4 dígitos (ex.: 2026).');
    var programa = programa_(programId);
    if (programa.status !== 'aberto') throw erro('VALIDATION', 'Só programa aberto é apurado.');
    var ano = Number(per);
    if (ano < Number(String(programa.period_start).slice(0, 4)) || ano > Number(String(programa.period_end).slice(0, 4))) {
      throw erro('VALIDATION', 'O período está fora da vigência do programa.');
    }
    return UnitOfWorkService.run(function(uow) {
      var adesoes = uow.list(RewardEnrollmentRepository, { program_id: programa.id }).filter(function(e) { return e.status !== 'encerrada'; })
        .sort(function(a, b) { return String(a.area_id) < String(b.area_id) ? -1 : 1; });
      var permitidas = adesoes.filter(function(e) { return podeApurar_(user, e.group_id); });
      if (adesoes.length && !permitidas.length) throw erro('FORBIDDEN', 'Só o Conselho ou o técnico do grupo apura.');
      var existentes = uow.list(RewardClaimRepository, { program_id: programa.id }).filter(function(c) { return String(c.period) === per; });
      var regras = regrasAtuais_(programa.id);
      var acumulado = {};
      var processadas = {};
      permitidas.forEach(function(e) { processadas[String(e.area_id)] = true; });
      // Apurações fora desta rodada (de outro grupo, ou de adesão encerrada) entram no teto como valores fixos.
      existentes.forEach(function(c) {
        if (c.status === 'estornada') return;
        var fixa =!processadas[String(c.area_id)] || ESTADOS_RECALCULAVEIS.indexOf(c.status) === -1;
        var a = NativeAreaRepository.getById(c.area_id);
        if (fixa && a && !CurrencyUtil.vazio(c.direito_centavos)) acumulado[String(a.property_id)] = (acumulado[String(a.property_id)] || 0) + Number(c.direito_centavos);
      });
      var resumo = { periodo: per, criadas: 0, atualizadas: 0, inalteradas: 0, retidas: 0, ignoradas: adesoes.length - permitidas.length, apuracoes: [] };
      permitidas.forEach(function(e) {
        // Apuração estornada não conta: depois do estorno uma nova apuração pode ser feita.
        var atual = existentes.filter(function(c) { return String(c.area_id) === String(e.area_id) && c.status !== 'estornada'; })[0];
        if (atual && ESTADOS_RECALCULAVEIS.indexOf(atual.status) === -1) {
          resumo.inalteradas++;
          resumo.apuracoes.push(visaoApuracao_(atual));
          return;
        }
        var c = calcularApuracao_(programa, e, regras, per, acumulado);
        var campos = {
          program_id: programa.id, area_id: e.area_id, member_id: e.member_id, group_id: e.group_id, period: per,
          situacao: c.situacao, elegivel_m2: c.elegivel_m2, tco2e_conservador_kg: c.tco2e_conservador_kg,
          direito_centavos: c.direito_centavos, parcela_centavos: c.parcela_centavos, reserva_centavos: c.reserva_centavos,
          teto_aplicado: c.teto_aplicado, calc_json: CurrencyUtil.canonico(c.calc), status: c.status, hold_reason: c.hold_reason
        };
        campos.content_hash = hashDaApuracao_(c, campos);
        var gravada;
        if (atual) {
          if (atual.content_hash === campos.content_hash) { resumo.inalteradas++; gravada = atual; }
          else { gravada = uow.update(RewardClaimRepository, atual.id, campos); resumo.atualizadas++; }
        } else {
          gravada = uow.create(RewardClaimRepository, Object.assign({ checked_by: '', checked_at: '', approved_by: '', approved_at: '',
            payment_ref: '', paid_at: '', paid_recorded_by: '', contest_until: '' }, campos));
          resumo.criadas++;
          AuditService.record('INSERT', 'RewardClaims', gravada.id, { program_id: programa.id, area_id: e.area_id, period: per, status: c.status }, user.id);
        }
        if (c.status === 'retida') resumo.retidas++;
        resumo.apuracoes.push(visaoApuracao_(gravada));
      });
      return resumo;
    });
  }

  function visaoApuracao_(c) {
    return Object.assign({}, c, { explicacao: (json_(c.calc_json, {}) || {}).explicacao || '' });
  }

  function apuracao_(claimId) {
    var c = RewardClaimRepository.getById(claimId);
    if (!c) throw erro('NOT_FOUND', 'Apuração não encontrada: ' + claimId);
    return c;
  }

  /** A adesão da gleba no programa precisa continuar ativa (termos iguais, embargo conferido) para a apuração andar. */
  function exigeAdesaoAtiva_(c) {
    var adesao = RewardEnrollmentRepository.list({ program_id: c.program_id, area_id: c.area_id }).filter(function(e) { return e.status !== 'encerrada'; })[0];
    if (!adesao || situacaoAdesao(adesao).status !== 'ativa') throw erro('VALIDATION', 'A adesão da gleba não está ativa; apure de novo.');
  }

  function exigeHash_(c, contentHash) {
    if (texto_(contentHash) !== String(c.content_hash)) throw erro('VALIDATION', 'A apuração mudou ou o hash não confere. Leia de novo e confirme.');
  }

  /** Técnico ou verificador do grupo, que não é parte, confere o que viu (assina o content_hash). */
  function conferir(claimId, contentHash, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    return locked_(function() {
      var c = apuracao_(claimId);
      if (c.status !== 'apurada') throw erro('VALIDATION', 'Só apuração no estado apurada é conferida (agora: ' + c.status + ').');
      var area = NativeAreaRepository.getById(c.area_id);
      if (!ehTecnicoOuVerificador_(user, c.group_id)) throw erro('FORBIDDEN', 'Só o técnico do grupo ou o verificador confere.');
      if (area && ehParte_(user, area)) throw erro('FORBIDDEN', 'Quem é parte da gleba não confere a própria apuração.');
      exigeHash_(c, contentHash);
      exigeAdesaoAtiva_(c);
      var nova = RewardClaimRepository.update(claimId, { status: 'conferida', checked_by: user.id, checked_at: agoraIso_() });
      AuditService.record('UPDATE', 'RewardClaims', claimId, { action: 'CONFERIR', content_hash: c.content_hash }, user.id);
      return visaoApuracao_(nova);
    });
  }

  /**
   * Quanto do orçamento já está comprometido: direitos aprovados, pagos e contestados (a contestação suspende, não devolve a verba
   * até a assembleia decidir). Retida, apurada e estornada não contam.
   */
  function orcamentoGasto(programId) {
    return RewardClaimRepository.list({ program_id: programId }).filter(function(o) {
      return o.status === 'aprovada' || o.status === 'paga' || o.status === 'contestada';
    }).reduce(function(soma, o) { return soma + (Number(o.direito_centavos) || 0); }, 0);
  }

  /**
   * Conselho (outra pessoa que não quem conferiu, e que não é parte) aprova. Dentro do lock, a soma dos direitos aprovados e pagos do
   * programa mais este não passa o orçamento; senão ORCAMENTO_INSUFICIENTE e nada é gravado. Nunca há rateio silencioso.
   */
  function aprovar(claimId, contentHash, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    return locked_(function() {
      var c = apuracao_(claimId);
      if (c.status !== 'conferida') throw erro('VALIDATION', 'Só apuração conferida é aprovada (agora: ' + c.status + ').');
      var area = NativeAreaRepository.getById(c.area_id);
      if (!ehConselho_(user, c.group_id)) throw erro('FORBIDDEN', 'Só o Conselho do grupo aprova.');
      if (String(c.checked_by) === String(user.id)) throw erro('FORBIDDEN', 'Quatro olhos: quem conferiu não aprova.');
      if (area && ehParte_(user, area)) throw erro('FORBIDDEN', 'Quem é parte da gleba não aprova a própria apuração.');
      exigeHash_(c, contentHash);
      exigeAdesaoAtiva_(c);
      var programa = programa_(c.program_id);
      var comprometido = orcamentoGasto(c.program_id);
      if (comprometido + Number(c.direito_centavos) > Number(programa.budget_centavos)) {
        throw erro('ORCAMENTO_INSUFICIENTE', 'O orçamento do programa (' + reais_(programa.budget_centavos) + ') não cobre esta apuração: já comprometido ' +
          reais_(comprometido) + ' e esta apuração ' + reais_(c.direito_centavos) + '. Rateio é decisão da assembleia.');
      }
      // A aprovação e o lançamento do direito no livro valem juntos ou não valem.
      var nova = UnitOfWorkService.run(function(uow) {
        var gravada = uow.update(RewardClaimRepository, claimId, { status: 'aprovada', approved_by: user.id, approved_at: agoraIso_() });
        RewardLedgerService.lancar(uow, {
          claim_id: c.id, program_id: c.program_id, entry_type: 'direito', member_id: c.member_id, value_centavos: Number(c.direito_centavos),
          details: { area_id: c.area_id, period: String(c.period), content_hash: c.content_hash, checked_by: c.checked_by, approved_by: user.id },
          user_id: user.id
        });
        return gravada;
      });
      AuditService.record('UPDATE', 'RewardClaims', claimId, { action: 'APROVAR', direito_centavos: c.direito_centavos }, user.id);
      return visaoApuracao_(nova);
    });
  }

  /** Tesouraria registra o pagamento feito fora do app. O valor tem de ser igual à parcela; payment_ref é o número do comprovante. */
  function registrarPagamento(claimId, dados, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var d = dados || {};
    return locked_(function() {
      var c = apuracao_(claimId);
      if (c.status !== 'aprovada') throw erro('VALIDATION', 'Só apuração aprovada recebe pagamento (agora: ' + c.status + ').');
      var area = NativeAreaRepository.getById(c.area_id);
      if (!ehTesouraria_(user, c.group_id)) throw erro('FORBIDDEN', 'Só a tesouraria do programa registra pagamento.');
      if (String(c.approved_by) === String(user.id) || String(c.checked_by) === String(user.id)) {
        throw erro('FORBIDDEN', 'Quatro olhos: conferente, aprovador e quem registra o pagamento são pessoas diferentes.');
      }
      if (area && ehParte_(user, area)) throw erro('FORBIDDEN', 'Quem é parte da gleba não registra o próprio pagamento.');
      var ref = exigeTexto_(d.payment_ref, 'payment_ref');
      var pago = inteiro_(d.value_centavos, 'value_centavos', { min: 0 });
      if (pago === null || pago !== Number(c.parcela_centavos)) {
        throw erro('VALIDATION', 'O valor pago tem de ser igual à parcela da apuração (' + reais_(c.parcela_centavos) + ').');
      }
      var quando = d.paid_at ? data_(d.paid_at, 'paid_at') : agoraIso_();
      var nova = UnitOfWorkService.run(function(uow) {
        var gravada = uow.update(RewardClaimRepository, claimId, { status: 'paga', payment_ref: ref, paid_at: quando, paid_recorded_by: user.id });
        RewardLedgerService.lancar(uow, {
          claim_id: c.id, program_id: c.program_id, entry_type: 'pagamento', member_id: c.member_id, value_centavos: pago, payment_ref: ref,
          details: { area_id: c.area_id, period: String(c.period), paid_at: quando, approved_by: c.approved_by, recorded_by: user.id },
          user_id: user.id
        });
        return gravada;
      });
      AuditService.record('UPDATE', 'RewardClaims', claimId, { action: 'PAGAMENTO', payment_ref: ref, value_centavos: pago }, user.id);
      return visaoApuracao_(nova);
    });
  }

  /** Conselho de algum grupo (ou ADMIN): quem confere a cadeia e os invariantes da rede toda. */
  function ehConselhoDeAlgumGrupo_(user) {
    if (!user) return false;
    if (user.role_code === 'ADMIN') return true;
    return (user.groupIds || []).some(function(g) { return ehConselho_(user, g); });
  }

  /**
   * Encerra o programa. Para cada apuração paga, a reserva de permanência é dividida pela área que continua em pé: libera
   * reserva × elegível final ÷ elegível apurado (meio-para-cima) e consome o resto (volta ao fundo). Perda depois do pagamento
   * não cobra a família de volta: a reserva cobre. O elegível final vem da verificação mais recente da gleba desde o período.
   * Só o Conselho de cada grupo envolvido encerra, e apuração conferida ou aprovada sem pagamento impede o encerramento.
   * O repasse da reserva liberada é registrado depois, por registrarPagamentoReserva.
   */
  function encerrarPrograma(programId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    return locked_(function() {
      var programa = programa_(programId);
      if (programa.status !== 'aberto') throw erro('VALIDATION', 'Só programa aberto é encerrado.');
      var claims = RewardClaimRepository.list({ program_id: programa.id }).sort(function(a, b) { return String(a.id) < String(b.id) ? -1 : 1; });
      var grupos = {};
      claims.concat(RewardEnrollmentRepository.list({ program_id: programa.id })).forEach(function(x) { grupos[String(x.group_id)] = true; });
      var lista = Object.keys(grupos);
      var permitido = lista.length ? lista.every(function(g) { return ehConselho_(user, g); }) : ehConselhoDeAlgumGrupo_(user) && user.role_code !== 'ADMIN';
      if (!permitido) throw erro('FORBIDDEN', 'Só o Conselho de cada grupo do programa encerra.');
      var andamento = claims.filter(function(c) { return c.status === 'conferida' || c.status === 'aprovada'; });
      if (andamento.length) throw erro('VALIDATION', 'Há ' + andamento.length + ' apuração(ões) conferida(s) ou aprovada(s) sem pagamento. Pague ou estorne antes de encerrar.');
      return UnitOfWorkService.run(function(uow) {
        var itens = [];
        claims.filter(function(c) { return c.status === 'paga'; }).forEach(function(c) {
          var reserva = Number(c.reserva_centavos);
          var apurado = Number(c.elegivel_m2);
          var sit = StandingCheckService.situacao(c.area_id, { inicio: String(c.period) + '-01-01', fim: '9999-12-31' });
          var final = sit.situacao === 'sem_verificacao' || sit.situacao === 'desconhecido' ? 0 : Math.min(apurado, Number(sit.elegivel_m2));
          var liberada = apurado > 0 ? CurrencyUtil.divMeioCima(reserva * final, apurado) : 0;
          var consumida = reserva - liberada;
          var detalhes = { area_id: c.area_id, period: String(c.period), elegivel_apurado_m2: apurado, elegivel_final_m2: final, reserva_centavos: reserva };
          var base = { claim_id: c.id, program_id: programa.id, member_id: c.member_id, details: detalhes, user_id: user.id };
          RewardLedgerService.lancar(uow, Object.assign({ entry_type: 'reserva_liberada', value_centavos: liberada }, base));
          RewardLedgerService.lancar(uow, Object.assign({ entry_type: 'reserva_consumida', value_centavos: consumida }, base));
          itens.push({ claim_id: c.id, area_id: c.area_id, reserva_centavos: reserva, elegivel_apurado_m2: apurado, elegivel_final_m2: final,
            liberada_centavos: liberada, consumida_centavos: consumida });
        });
        uow.update(RewardProgramRepository, programa.id, { status: 'encerrado' });
        AuditService.record('UPDATE', 'RewardPrograms', programa.id, { action: 'ENCERRAR', apuracoes: itens.length }, user.id);
        return {
          program_id: programa.id, status: 'encerrado', itens: itens,
          liberada_total_centavos: itens.reduce(function(s, i) { return s + i.liberada_centavos; }, 0),
          consumida_total_centavos: itens.reduce(function(s, i) { return s + i.consumida_centavos; }, 0)
        };
      });
    });
  }

  /**
   * Repasse da reserva liberada no encerramento. A tesouraria paga fora do app e registra o comprovante: lança `pagamento_reserva` no
   * valor liberado, uma única vez. Pessoa diferente de quem conferiu e de quem aprovou, e que não é parte da gleba.
   */
  function registrarPagamentoReserva(claimId, dados, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var d = dados || {};
    return locked_(function() {
      var c = apuracao_(claimId);
      var programa = programa_(c.program_id);
      if (programa.status !== 'encerrado' || c.status !== 'paga') throw erro('VALIDATION', 'Só a reserva de apuração paga, de programa encerrado, é repassada.');
      var area = NativeAreaRepository.getById(c.area_id);
      if (!ehTesouraria_(user, c.group_id)) throw erro('FORBIDDEN', 'Só a tesouraria do programa registra o repasse da reserva.');
      if (String(c.approved_by) === String(user.id) || String(c.checked_by) === String(user.id)) {
        throw erro('FORBIDDEN', 'Quatro olhos: quem conferiu ou aprovou não registra o repasse da reserva.');
      }
      if (area && ehParte_(user, area)) throw erro('FORBIDDEN', 'Quem é parte da gleba não registra o próprio repasse.');
      var ref = exigeTexto_(d.payment_ref, 'payment_ref');
      var quando = d.paid_at ? data_(d.paid_at, 'paid_at') : agoraIso_();
      var pago = inteiro_(d.value_centavos, 'value_centavos', { min: 0 });
      return UnitOfWorkService.run(function(uow) {
        var dela = uow.list(RewardLedgerRepository, { claim_id: c.id });
        var soma = function(tipo) {
          return dela.filter(function(l) { return l.entry_type === tipo; }).reduce(function(s, l) { return s + Number(l.value_centavos); }, 0);
        };
        var liberada = soma('reserva_liberada');
        var repassada = soma('pagamento_reserva');
        if (repassada > 0) throw erro('VALIDATION', 'O repasse da reserva desta apuração já foi registrado.');
        if (liberada <= 0) throw erro('VALIDATION', 'Não há reserva liberada para repassar nesta apuração.');
        if (pago === null || pago !== liberada) {
          throw erro('VALIDATION', 'O valor repassado tem de ser igual à reserva liberada (' + reais_(liberada) + ').');
        }
        var elo = RewardLedgerService.lancar(uow, {
          claim_id: c.id, program_id: c.program_id, entry_type: 'pagamento_reserva', member_id: c.member_id, value_centavos: pago, payment_ref: ref,
          details: { area_id: c.area_id, period: String(c.period), paid_at: quando, approved_by: c.approved_by, recorded_by: user.id }, user_id: user.id
        });
        AuditService.record('UPDATE', 'RewardClaims', c.id, { action: 'REPASSE_RESERVA', payment_ref: ref, value_centavos: pago }, user.id);
        return { claim_id: c.id, seq: Number(elo.seq), entry_type: 'pagamento_reserva', value_centavos: pago, payment_ref: ref, paid_at: quando, recorded_by: user.id };
      });
    });
  }

  /**
   * Passos que ESTE usuário pode dar nesta apuração agora (a tela mostra só esses botões; o servidor continua conferindo na hora):
   * conferir (técnico do grupo ou verificador, não parte), aprovar (Conselho, outra pessoa que não quem conferiu, não parte) e
   * pagar (tesouraria, outra pessoa que não quem conferiu nem aprovou, não parte). ADMIN não tem passo: não substitui ninguém.
   */
  function acoesDaApuracao_(user, c) {
    var acoes = [];
    var area = NativeAreaRepository.getById(c.area_id);
    if (!user || !area || ehParte_(user, area)) return acoes;
    var eu = String(user.id);
    if (c.status === 'apurada' && ehTecnicoOuVerificador_(user, c.group_id) && AuthorizationService.hasPermission('cerrado.verify', user)) acoes.push('conferir');
    if (c.status === 'conferida' && ehConselho_(user, c.group_id) && String(c.checked_by) !== eu) acoes.push('aprovar');
    if (c.status === 'aprovada' && ehTesouraria_(user, c.group_id) && String(c.checked_by) !== eu && String(c.approved_by) !== eu) acoes.push('pagar');
    return acoes;
  }

  /** Apurações visíveis: ADMIN todas; técnico, Conselho e tesouraria do grupo as do grupo; a família as próprias. */
  function listarApuracoes(user, filtros) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var f = {};
    ['program_id', 'area_id', 'period', 'status'].forEach(function(k) { if (filtros && filtros[k]) f[k] = filtros[k]; });
    var meus = MemberRepository.list({ user_id: user.id }).map(function(m) { return String(m.id); });
    return RewardClaimRepository.list(f).filter(function(c) {
      if (user.role_code === 'ADMIN') return true;
      if (CurrencyAccountService.atendeGrupo(user, c.group_id) || funcoes_(user.id, c.group_id).some(function(p) { return p === PAPEL_CONSELHO || p === PAPEL_TESOURARIA || p === 'verificador'; })) return true;
      return meus.indexOf(String(c.member_id)) !== -1;
    }).map(function(c) {
      var v = visaoApuracao_(c);
      v.acoes = acoesDaApuracao_(user, c);
      return v;
    });
  }

  function contestarApuracao(claimId, motivo, user) {
    if (typeof CerradoGovernanceService !== 'undefined' && CerradoGovernanceService.contestarApuracao) {
      return CerradoGovernanceService.contestarApuracao(claimId, motivo, user);
    }
    throw erro('VALIDATION', 'CerradoGovernanceService indisponível.');
  }

  function manterApuracao(claimId, decisionId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    exigeDecisao_(decisionId);
    return locked_(function() {
      var claim = RewardClaimRepository.getById(claimId);
      if (!claim) throw erro('NOT_FOUND', 'Apuração não encontrada: ' + claimId);
      if (claim.status !== 'contestada') throw erro('VALIDATION', 'Só uma apuração contestada pode ser mantida (situação: ' + claim.status + ').');
      var area = NativeAreaRepository.getById(claim.area_id);
      if (area && ehParte_(user, area)) throw erro('FORBIDDEN', 'Quem é parte da gleba contestada não decide sobre ela.');
      var novo = RewardClaimRepository.update(claimId, { status: 'aprovada', hold_reason: '' });
      AuditService.record('UPDATE', 'RewardClaims', claimId, { action: 'MANTER', decision_id: decisionId }, user.id);
      return visaoApuracao_(novo);
    });
  }

  function aplicarDecisaoRegra(ruleId, mudancas, decisionId, validFrom) {
    var regra = RewardRuleRepository.getById(ruleId);
    if (!regra) throw erro('NOT_FOUND', 'Regra não encontrada: ' + ruleId);
    var payload = Object.assign({}, regra, mudancas, {
      program_id: regra.program_id,
      code: regra.code,
      valid_from: validFrom || mudancas.valid_from
    });
    delete payload.id;
    delete payload.created_at;
    delete payload.version;
    return criarRegra(payload, decisionId, { id: 'DECISAO_' + decisionId, role_code: 'ADMIN' });
  }

  function aplicarDecisaoPrograma(programId, mudancas, decisionId) {
    var prog = programa_(programId);
    var update = { decision_id: decisionId };
    // A situação do programa muda por abrirPrograma e encerrarPrograma (termos completos, reserva e livro), nunca por decisão avulsa.
    if (mudancas.status !== undefined) throw erro('VALIDATION', 'A situação do programa não muda por decisão: use abrir ou encerrar o programa.');
    if (prog.status === 'encerrado') throw erro('VALIDATION', 'Programa encerrado não muda por decisão.');
    if (mudancas.budget_centavos !== undefined) {
      update.budget_centavos = inteiro_(mudancas.budget_centavos, 'budget_centavos', { positive: true });
      if (update.budget_centavos < orcamentoGasto(programId)) {
        throw erro('VALIDATION', 'O novo orçamento é menor que o já comprometido (' + reais_(orcamentoGasto(programId)) + ').');
      }
    }
    if (mudancas.period_start !== undefined) update.period_start = data_(mudancas.period_start, 'period_start');
    if (mudancas.period_end !== undefined) update.period_end = data_(mudancas.period_end, 'period_end');
    if (mudancas.terms_text !== undefined) update.terms_text = texto_(mudancas.terms_text);
    var novo = RewardProgramRepository.update(programId, update);
    AuditService.record('UPDATE', 'RewardPrograms', programId, { action: 'DECISAO_PROGRAMA', decision_id: decisionId }, 'SISTEMA');
    return visaoPrograma_(novo);
  }

  return {
    apurar: apurar,
    conferir: conferir,
    aprovar: aprovar,
    registrarPagamento: registrarPagamento,
    orcamentoGasto: orcamentoGasto,
    listarApuracoes: listarApuracoes,
    encerrarPrograma: encerrarPrograma,
    registrarPagamentoReserva: registrarPagamentoReserva,
    ehConselhoDeAlgumGrupo: ehConselhoDeAlgumGrupo_,
    CLAUSULAS: CLAUSULAS.concat([CLAUSULA_RECURSO_PUBLICO]),
    criarPrograma: criarPrograma,
    atualizarTermos: atualizarTermos,
    abrirPrograma: abrirPrograma,
    listarProgramas: listarProgramas,
    hashDosTermos: hashDosTermos_,
    criarRegra: criarRegra,
    listarRegras: listarRegras,
    aderir: aderir,
    conferirEmbargo: conferirEmbargo,
    situacaoAdesao: situacaoAdesao,
    listarAdesoes: listarAdesoes,
    contestarApuracao: contestarApuracao,
    manterApuracao: manterApuracao,
    aplicarDecisaoRegra: aplicarDecisaoRegra,
    aplicarDecisaoPrograma: aplicarDecisaoPrograma
  };
})();

function componentContract_RewardService() {
  return {
    file: 'RewardService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
