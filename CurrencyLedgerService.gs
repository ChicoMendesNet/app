/**
 * @file CurrencyLedgerService.gs
 * @description Trocas assinadas da moeda social HR e o livro-razão encadeado por hash (proposta → assinatura → verificação → lançamento).
 * @responsibilities Propõe, assina, recusa, cancela e verifica trocas; lança no livro-razão sob lock com desfazer; estorna por decisão;
 *   mostra extrato, pendências, selo e a cópia pública pseudônima; confere a cadeia de hashes.
 * @integrations CurrencyValuationService, CurrencyAccountService, WaterCircuitService, UnitOfWorkService, CurrencyUtil, AuditService.
 * @data CurrencyExchanges, CurrencyLedger, CurrencyVerifications (escrita só aqui).
 * @security O valor vem sempre do catálogo, nunca do cliente. A contraparte assina o content_hash que viu. O livro-razão só cresce:
 *   nenhum lançamento é editado ou apagado (correção = estorno). Cada lançamento guarda o hash do anterior (cadeia única da rede).
 *   O limite de débito é conferido de novo dentro da transação, para duas assinaturas simultâneas não estourarem o limite.
 * @extension Estorno e "manter lançamento" são chamados pela CurrencyGovernanceService com a decisão aplicada.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var CurrencyLedgerService = (function() {

  var GENESIS = '0000000000000000000000000000000000000000000000000000000000000000';
  /** Itens cujo serviço só vale com um circuito de água cadastrado (mapa da água). */
  var ITENS_COM_CIRCUITO = ['ralo_direcionado', 'manut_filtro_cinza'];
  /** Categorias em que o circuito de água precisa estar conforme no momento do lançamento. */
  var CATEGORIAS_DO_PORTAO = ['reuso_agua', 'saneamento_ecologico', 'manutencao_preventiva'];
  var RESULTADOS_VERIFICACAO = ['aprovado', 'reprovado', 'pendente_ajuste'];
  var METODOS = ['foto', 'visita', 'assinatura'];
  var UNIDADES_PRODUTO = ['kg', 'litro', 'L', 'muda', 'saco', 'm³', 'unid'];

  function erro(code, message) { return CurrencyUtil.erro(code, message); }
  function txt_(valor) { return CurrencyUtil.vazio(valor) ? '' : String(valor); }
  function agoraIso_() { return CurrencyUtil.iso(CurrencyConfigService.agora()); }

  // ---------- partes e permissões

  function donoDaConta_(conta) {
    if (!conta || conta.account_type !== 'membro') return '';
    var membro = MemberRepository.getById(conta.member_id);
    return membro && membro.user_id ? String(membro.user_id) : '';
  }

  function contasDaTroca_(ex) {
    return { credor: CurrencyAccountRepository.getById(ex.creditor_account_id), devedor: CurrencyAccountRepository.getById(ex.debtor_account_id) };
  }

  /** Usuários que são parte da troca: donos das contas de membro, quem propôs e quem confirmou. */
  function usuariosDaTroca_(ex, contas) {
    var c = contas || contasDaTroca_(ex);
    return [donoDaConta_(c.credor), donoDaConta_(c.devedor), txt_(ex.proposed_by), txt_(ex.confirmed_by)].filter(Boolean);
  }

  function podeAssinarPelaConta_(user, conta, ex, contas) {
    if (!conta) return false;
    if (conta.account_type === 'membro') return donoDaConta_(conta) === String(user.id);
    var outra = conta.id === ex.creditor_account_id ? contas.devedor : contas.credor;
    return CurrencyAccountService.ehConselho(user, conta.group_id) && donoDaConta_(outra) !== String(user.id);
  }

  function podeVerificar_(user, groupId) {
    if (!AuthorizationService.hasPermission('moeda.verify', user)) return false;
    var papel = CurrencyAccountService.papelNoGrupo(user.id, groupId);
    return papel === 'verificador' || papel === 'conselho_moeda' || !!CurrencyAccountService.atendeGrupo(user, groupId);
  }

  // ---------- livro-razão: hash e cadeia

  function textoDoElo_(e) {
    return [txt_(e.prev_hash), txt_(e.seq), txt_(e.posted_ms), txt_(e.entry_type), CurrencyUtil.pseudo(e.creditor_account_id),
      CurrencyUtil.pseudo(e.debtor_account_id), CurrencyUtil.centi(e.value_hr), txt_(e.item_code), txt_(e.catalog_version),
      txt_(e.details_hash), txt_(e.reverses_seq)].join('|');
  }

  function hashDoElo_(e) { return CurrencyUtil.sha256(textoDoElo_(e)); }

  function ordenado_(linhas) {
    return linhas.slice().sort(function(a, b) { return Number(a.seq) - Number(b.seq); });
  }

  function proximoElo_(linhas) {
    var ultimo = ordenado_(linhas).pop();
    return { seq: ultimo ? Number(ultimo.seq) + 1 : 1, prev_hash: ultimo ? txt_(ultimo.hash) : GENESIS };
  }

  /** Acrescenta um elo à cadeia dentro da transação (uow). Devolve a linha gravada. */
  function acrescentaElo_(uow, campos) {
    var elo = proximoElo_(uow.list(CurrencyLedgerRepository, {}));
    // posted_ms (número) é o instante que entra no hash: created_at é texto ISO e a planilha pode convertê-lo em data.
    var instante = CurrencyConfigService.agora();
    var linha = Object.assign({
      seq: elo.seq, prev_hash: elo.prev_hash, posted_ms: instante, created_at: CurrencyUtil.iso(instante), reverses_seq: '', decision_id: ''
    }, campos);
    linha.details_hash = CurrencyUtil.sha256(linha.details_json);
    linha.hash = hashDoElo_(linha);
    return uow.create(CurrencyLedgerRepository, linha);
  }

  function saldoNaTransacao_(uow, accountId) {
    var s = 0;
    uow.list(CurrencyLedgerRepository, {}).forEach(function(l) {
      if (l.creditor_account_id === accountId) s += CurrencyUtil.centi(l.value_hr);
      if (l.debtor_account_id === accountId) s -= CurrencyUtil.centi(l.value_hr);
    });
    return s;
  }

  function assertLimite_(saldo, devedor, valorCenti) {
    if (saldo - valorCenti < -CurrencyAccountService.limiteCenti(devedor)) {
      throw erro('LIMITE_DEBITO', 'O saldo disponível de quem recebe não cobre esta troca. Combine um valor menor ou espere a rede devolver valor a essa conta.');
    }
  }

  // ---------- trocas

  function carrega_(exchangeId) {
    var ex = exchangeId ? CurrencyExchangeRepository.getById(exchangeId) : null;
    if (!ex) throw erro('NOT_FOUND', 'Troca inexistente.');
    return ex;
  }

  /** Proposta vencida vira "expirada" quando alguém a lê ou tenta assinar. */
  function expirar_(ex) {
    if (ex.status === 'proposta' && !CurrencyUtil.vazio(ex.expires_at) && CurrencyConfigService.agora() > CurrencyUtil.ms(ex.expires_at)) {
      return CurrencyExchangeRepository.update(ex.id, { status: 'expirada', hold_reason: 'A proposta venceu sem assinatura.' });
    }
    return ex;
  }

  /** Hash do conteúdo que as partes assinam; recalculável a partir da linha gravada. */
  function hashDoConteudo_(ex) {
    return CurrencyUtil.sha256(CurrencyUtil.canonico({
      credor: txt_(ex.creditor_account_id), devedor: txt_(ex.debtor_account_id), item: txt_(ex.item_code),
      versao: Number(ex.catalog_version), quantidade_milli: Math.round(Number(ex.quantity) * 1000),
      bonus: CurrencyUtil.lista(ex.bonus_codes).sort(), valor_centi: CurrencyUtil.centi(ex.value_hr),
      destino: txt_(ex.destination), descricao: txt_(ex.description), circuito: txt_(ex.water_circuit_id),
      agua_l_mes: Number(ex.water_l_month) || 0
    }));
  }

  function evidencia_(bruto) {
    var e = bruto && typeof bruto === 'object' ? bruto : {};
    var fotos = CurrencyUtil.lista(e.fotos).filter(function(u) { return /^https?:\/\//i.test(u); }).slice(0, 10);
    var saida = { fotos: fotos, notas: txt_(e.notas).slice(0, 1000) };
    if (e.standing_check_id) saida.standing_check_id = txt_(e.standing_check_id);
    return saida;
  }

  function tipoDaTroca_(unit) {
    if (unit === 'hora') return 'hora';
    return UNIDADES_PRODUTO.indexOf(unit) !== -1 ? 'produto' : 'servico';
  }

  function nomeDaConta_(contaId, cache) {
    if (!cache[contaId]) {
      var c = CurrencyAccountRepository.getById(contaId);
      cache[contaId] = c ? c.label : '';
    }
    return cache[contaId];
  }

  function visao_(ex, user, cache) {
    var calc = CurrencyUtil.json(ex.calc_json, {});
    var nomes = cache || {};
    return {
      id: ex.id, status: ex.status, hold_reason: txt_(ex.hold_reason), exchange_type: ex.exchange_type,
      item_code: ex.item_code, item_name: calc.name || ex.item_code, catalog_version: Number(ex.catalog_version),
      quantity: Number(ex.quantity), unit: ex.unit, base_hr: Number(ex.base_hr), bonus: calc.bonus || [], bonus_pct: Number(ex.bonus_pct) || 0,
      value_hr: Number(ex.value_hr), explicacao: calc.explicacao || '', safety_checklist: calc.safety_checklist || '', description: txt_(ex.description), destination: txt_(ex.destination),
      water_circuit_id: txt_(ex.water_circuit_id), water_l_month: Number(ex.water_l_month) || 0,
      creditor_account_id: ex.creditor_account_id, debtor_account_id: ex.debtor_account_id,
      credor: nomeDaConta_(ex.creditor_account_id, nomes), devedor: nomeDaConta_(ex.debtor_account_id, nomes),
      i_am_proposer: !!user && String(ex.proposed_by) === String(user.id), content_hash: ex.content_hash,
      requires_verification: CurrencyUtil.verdade(ex.requires_verification), evidence: CurrencyUtil.json(ex.evidence_json, {}),
      proposed_at: ex.proposed_at, expires_at: txt_(ex.expires_at), ledger_seq: CurrencyUtil.vazio(ex.ledger_seq) ? null : Number(ex.ledger_seq),
      contest_until: txt_(ex.contest_until), contest_reason: txt_(ex.contest_reason)
    };
  }

  /**
   * Propõe uma troca. O valor vem do catálogo; item, versão, fator e bônus ficam congelados na proposta.
   * @param {{contraparte_conta_id:string, item_code:string, quantity:*, bonus_codes?:*, meu_papel?:string, pelo_fundo_comum?:boolean,
   *   description?:string, destination?:string, water_circuit_id?:string, water_l_month?:*, evidence?:Object}} payload
   */
  function propor(payload, user) {
    var p = payload && typeof payload === 'object' ? payload : {};
    if (CurrencyUtil.vazio(p.contraparte_conta_id)) throw erro('VALIDATION', 'Escolha com quem é a troca.');
    var contra = CurrencyAccountRepository.getById(p.contraparte_conta_id);
    if (!contra) throw erro('VALIDATION', 'Conta da contraparte inexistente.');

    var proponente;
    if (p.pelo_fundo_comum === true) {
      if (!CurrencyAccountService.ehConselho(user, contra.group_id)) throw erro('FORBIDDEN', 'Só o Conselho da Moeda age em nome do Fundo Comum.');
      if (contra.account_type === 'fundo_comum') throw erro('VALIDATION', 'O Fundo Comum não troca consigo mesmo.');
      if (donoDaConta_(contra) === String(user.id)) throw erro('FORBIDDEN', 'Quem é a outra parte da troca não age pelo Fundo Comum.');
      proponente = CurrencyAccountService.fundoComumDoGrupo(contra.group_id);
      if (!proponente) throw erro('VALIDATION', 'O grupo ainda não tem Fundo Comum.');
    } else {
      proponente = CurrencyAccountService.contaDoUsuario(user).conta;
    }
    var barraProponente = CurrencyAccountService.impedimentoDaConta(proponente);
    if (barraProponente) throw erro('VALIDATION', 'Conta de quem propõe: ' + barraProponente);
    var barraContra = CurrencyAccountService.impedimentoDaConta(contra);
    if (barraContra) throw erro('VALIDATION', 'Conta da contraparte: ' + barraContra);
    if (proponente.id === contra.id) throw erro('VALIDATION', 'Credor e devedor não podem ser a mesma conta.');
    if (String(proponente.group_id) !== String(contra.group_id)) throw erro('VALIDATION', 'A troca precisa ser entre contas do mesmo grupo.');

    var papel = CurrencyUtil.vazio(p.meu_papel) ? 'credor' : p.meu_papel;
    if (papel !== 'credor' && papel !== 'devedor') throw erro('VALIDATION', 'meu_papel deve ser "credor" (entreguei) ou "devedor" (recebi).');
    var credor = papel === 'credor' ? proponente : contra;
    var devedor = papel === 'credor' ? contra : proponente;

    var calc = CurrencyValuationService.calcular({ item_code: p.item_code, quantity: p.quantity, bonus_codes: p.bonus_codes });
    var evidencia = evidencia_(p.evidence);
    calc.bonus.forEach(function(b) {
      if (b.evidence === 'foto' && !evidencia.fotos.length) {
        throw erro('VALIDATION', 'O bônus "' + b.code + '" exige foto como evidência (link http ou https).');
      }
    });

    var standingCheckId = p.standing_check_id || (p.evidence && p.evidence.standing_check_id) || evidencia.standing_check_id;
    if (standingCheckId && typeof CerradoIntegrationService !== 'undefined') {
      if (CerradoIntegrationService.standingCheckJaRemunerado(standingCheckId)) {
        throw erro('VALIDATION', 'Não dupla remuneração: este serviço (standing_check_id ' + standingCheckId + ') já foi remunerado no programa de recompensa e não pode gerar crédito em HR.');
      }
    }

    var agua = 0;
    if (!CurrencyUtil.vazio(p.water_l_month)) agua = CurrencyUtil.numero(p.water_l_month, 'litros por mês', { min: 0, max: 10000000 });
    var circuito = null;
    if (!CurrencyUtil.vazio(p.water_circuit_id)) {
      circuito = WaterCircuitRepository.getById(p.water_circuit_id);
      if (!circuito) throw erro('VALIDATION', 'Circuito de água inexistente.');
      if (String(circuito.group_id) !== String(proponente.group_id)) throw erro('VALIDATION', 'O circuito de água precisa ser do mesmo grupo da troca.');
    } else if (ITENS_COM_CIRCUITO.indexOf(calc.item_code) !== -1) {
      throw erro('VALIDATION', 'Este serviço exige o circuito de água cadastrado no Mapa da água.');
    }
    var impacto = Object.assign({}, calc.impact);
    if (calc.impact_metric === 'litros_reaproveitados_mes' && agua > 0) impacto.litros_reaproveitados_mes = agua;

    var agora = CurrencyConfigService.agora();
    var ex = {
      exchange_type: tipoDaTroca_(calc.unit), catalog_item_id: calc.catalog_item_id, item_code: calc.item_code, catalog_version: calc.version,
      quantity: calc.quantity, unit: calc.unit, base_hr: calc.base_hr, bonus_codes: calc.bonus.map(function(b) { return b.code; }).join(','),
      bonus_pct: calc.bonus_pct, value_hr: calc.value_hr,
      calc_json: JSON.stringify({ name: calc.name, category: calc.category, explicacao: calc.explicacao, bonus: calc.bonus, teto_aplicado: calc.teto_aplicado,
        hr_per_unit: calc.hr_per_unit, safety_checklist: calc.safety_checklist, impact_metric: calc.impact_metric, impact: impacto }),
      creditor_account_id: credor.id, debtor_account_id: devedor.id, proposer_account_id: proponente.id, group_id: proponente.group_id,
      description: txt_(p.description).slice(0, 500), destination: txt_(p.destination).slice(0, 300),
      water_circuit_id: circuito ? circuito.id : '', water_l_month: agua || '',
      evidence_json: JSON.stringify(evidencia), requires_verification: calc.requires_verification, status: 'proposta', hold_reason: '',
      proposed_by: user.id, proposed_at: CurrencyUtil.iso(agora),
      expires_at: CurrencyUtil.iso(agora + CurrencyUtil.dias(CurrencyConfigService.get('PRAZO_PROPOSTA_DIAS')))
    };
    ex.content_hash = hashDoConteudo_(ex);
    var gravada = CurrencyExchangeRepository.create(ex);
    AuditService.record('EXCHANGE_PROPOSE', 'CurrencyExchanges', gravada.id, { item_code: ex.item_code, value_hr: ex.value_hr, group_id: ex.group_id }, user.id);
    return visao_(gravada, user);
  }

  /** O que impede o lançamento agora (verificação em campo pendente ou circuito de água fora das regras). Vazio = pode lançar. */
  function impedimento_(ex, aprovada) {
    var calc = CurrencyUtil.json(ex.calc_json, {});
    if (CurrencyUtil.verdade(ex.requires_verification) && !aprovada) return 'Aguarda a verificação em campo.';
    var codigoExige = ITENS_COM_CIRCUITO.indexOf(ex.item_code) !== -1;
    if (CurrencyUtil.vazio(ex.water_circuit_id)) return codigoExige ? 'Esta troca exige o circuito de água cadastrado.' : '';
    var sit = WaterCircuitService.situacao(ex.water_circuit_id);
    if (!sit) return 'O circuito de água da troca não existe mais.';
    if (CATEGORIAS_DO_PORTAO.indexOf(calc.category) === -1) return '';
    if (String(sit.circuito.group_id) !== String(ex.group_id)) return 'O circuito de água não é do grupo da troca.';
    if (!sit.conforme) {
      var codigos = sit.issues.filter(function(i) { return i.tipo === 'bloqueio'; }).map(function(i) { return i.regra; });
      return 'Circuito de água não conforme' + (codigos.length ? ' (' + codigos.join(', ') + ')' : sit.circuito.status === 'inativo' ? ' (inativo)' : '') + ': corrija o Mapa da água e peça nova verificação.';
    }
    return '';
  }

  /** Lança no livro-razão (ou segura a troca em "aguardando_verificacao" com o motivo). Devolve a troca atualizada. */
  function avancar_(ex, aprovada, user) {
    var motivo = impedimento_(ex, aprovada);
    if (motivo) return CurrencyExchangeRepository.update(ex.id, { status: 'aguardando_verificacao', hold_reason: motivo });
    return lancar_(ex.id, user);
  }

  function ultimaVerificacaoAprovada_(exchangeId) {
    var lista = CurrencyVerificationRepository.list({ exchange_id: exchangeId, result: 'aprovado' });
    return lista.length ? lista[lista.length - 1] : null;
  }

  /** Lançamento: relê tudo e confere o limite DENTRO da transação. Em erro, nada fica gravado. */
  function lancar_(exchangeId, user) {
    var resultado = UnitOfWorkService.run(function(uow) {
      var ex = uow.getById(CurrencyExchangeRepository, exchangeId);
      if (!ex || (ex.status !== 'confirmada' && ex.status !== 'aguardando_verificacao')) {
        throw erro('VALIDATION', 'A troca não está pronta para lançamento.');
      }
      var credor = uow.getById(CurrencyAccountRepository, ex.creditor_account_id);
      var devedor = uow.getById(CurrencyAccountRepository, ex.debtor_account_id);
      var barra = CurrencyAccountService.impedimentoDaConta(credor) || CurrencyAccountService.impedimentoDaConta(devedor);
      if (barra) throw erro('VALIDATION', 'Não dá para lançar: ' + barra);
      var valor = CurrencyUtil.centi(ex.value_hr);
      assertLimite_(saldoNaTransacao_(uow, devedor.id), devedor, valor);

      var verificacao = ultimaVerificacaoAprovada_(ex.id);
      var assinaturas = [
        { papel: 'proponente', user_id: ex.proposed_by, at: ex.proposed_at, content_hash: ex.content_hash },
        { papel: 'contraparte', user_id: ex.confirmed_by, at: ex.confirmed_at, content_hash: ex.content_hash }
      ];
      var metodos = ['assinatura'];
      if (verificacao) {
        assinaturas.push({ papel: 'verificador', user_id: verificacao.verifier_user_id, at: verificacao.created_at, checklist: (CurrencyUtil.json(ex.calc_json, {}).safety_checklist || '') });
        CurrencyUtil.lista(verificacao.methods).forEach(function(m) { if (metodos.indexOf(m) === -1) metodos.push(m); });
      }
      var calc = CurrencyUtil.json(ex.calc_json, {});
      var detalhes = {
        tipo: ex.exchange_type === 'servico' ? 'servico_regenerativo' : (ex.exchange_type === 'hora' ? 'hora_regenerativa' : 'produto_regenerativo'),
        item_code: ex.item_code, catalog_version: Number(ex.catalog_version), descricao: txt_(ex.description), destino: txt_(ex.destination),
        water_circuit_id: txt_(ex.water_circuit_id), agua_estimada_reutilizada_litros_mes: Number(ex.water_l_month) || 0,
        quantidade: Number(ex.quantity), unidade: ex.unit, valor_hr: Number(ex.value_hr), explicacao: calc.explicacao || '',
        verificacao: metodos, evidencias: CurrencyUtil.json(ex.evidence_json, {}), assinaturas: assinaturas
      };
      var linha = acrescentaElo_(uow, {
        exchange_id: ex.id, entry_type: 'troca', creditor_account_id: credor.id, debtor_account_id: devedor.id, value_hr: CurrencyUtil.hr(valor),
        item_code: ex.item_code, catalog_version: Number(ex.catalog_version), impact_json: JSON.stringify(calc.impact || {}),
        details_json: CurrencyUtil.canonico(detalhes), created_by: user ? user.id : ''
      });
      var atualizada = uow.update(CurrencyExchangeRepository, ex.id, {
        status: 'lancada', ledger_seq: linha.seq, hold_reason: '',
        contest_until: CurrencyUtil.iso(CurrencyConfigService.agora() + CurrencyUtil.dias(CurrencyConfigService.get('PRAZO_CONTESTACAO_DIAS')))
      });
      return { exchange: atualizada, seq: linha.seq };
    });
    AuditService.record('LEDGER_POST', 'CurrencyLedger', String(resultado.seq), { exchange_id: exchangeId, seq: resultado.seq }, user ? user.id : '');
    return resultado.exchange;
  }

  /** A contraparte assina o conteúdo que viu (content_hash). Se tudo estiver em ordem, lança ou segura para verificação. */
  function assinar(exchangeId, contentHash, user) {
    var ex = expirar_(carrega_(exchangeId));
    if (ex.status !== 'proposta') throw erro('VALIDATION', 'Esta proposta não está mais aberta (situação: ' + ex.status + ').');
    if (String(ex.proposed_by) === String(user.id)) throw erro('FORBIDDEN', 'Quem propôs não assina a própria proposta.');
    var contas = contasDaTroca_(ex);
    if (!contas.credor || !contas.devedor) throw erro('VALIDATION', 'Conta da troca inexistente.');
    var contraConta = ex.proposer_account_id === ex.creditor_account_id ? contas.devedor : contas.credor;
    if (!podeAssinarPelaConta_(user, contraConta, ex, contas)) throw erro('FORBIDDEN', 'Só a outra parte da troca pode assiná-la.');
    var barra = CurrencyAccountService.impedimentoDaConta(contas.credor) || CurrencyAccountService.impedimentoDaConta(contas.devedor);
    if (barra) throw erro('VALIDATION', barra);
    if (hashDoConteudo_(ex) !== String(ex.content_hash)) throw erro('CONTEUDO_ALTERADO', 'O conteúdo da proposta foi alterado depois de proposto. Peça uma nova proposta.');
    if (String(contentHash) !== String(ex.content_hash)) throw erro('CONTEUDO_DIFERENTE', 'O conteúdo que você viu não é o da proposta atual. Abra a proposta de novo antes de assinar.');
    assertLimite_(CurrencyAccountService.saldoCenti(contas.devedor.id), contas.devedor, CurrencyUtil.centi(ex.value_hr));

    var confirmada = CurrencyExchangeRepository.update(ex.id, { status: 'confirmada', confirmed_by: user.id, confirmed_at: agoraIso_() });
    var avancada;
    try {
      avancada = avancar_(confirmada, false, user);
    } catch (falha) {
      // O lançamento falhou (limite estourado na corrida, erro de gravação): a assinatura não valeu e a proposta continua aberta.
      // Só desfaz se a troca ainda está como este usuário a deixou: uma troca já lançada nunca volta para proposta.
      var agora = CurrencyExchangeRepository.getById(ex.id);
      if (agora && agora.status === 'confirmada' && String(agora.confirmed_by) === String(user.id)) {
        CurrencyExchangeRepository.update(ex.id, { status: 'proposta', confirmed_by: '', confirmed_at: '' });
      }
      throw falha;
    }
    AuditService.record('EXCHANGE_SIGN', 'CurrencyExchanges', ex.id, { value_hr: ex.value_hr }, user.id);
    return visao_(avancada, user);
  }

  function recusar(exchangeId, motivo, user) {
    var ex = expirar_(carrega_(exchangeId));
    if (ex.status !== 'proposta') throw erro('VALIDATION', 'Esta proposta não está mais aberta (situação: ' + ex.status + ').');
    if (String(ex.proposed_by) === String(user.id)) throw erro('FORBIDDEN', 'Quem propôs cancela; só a outra parte recusa.');
    var contas = contasDaTroca_(ex);
    var contraConta = ex.proposer_account_id === ex.creditor_account_id ? contas.devedor : contas.credor;
    if (!podeAssinarPelaConta_(user, contraConta, ex, contas)) throw erro('FORBIDDEN', 'Só a outra parte da troca pode recusá-la.');
    var nova = CurrencyExchangeRepository.update(ex.id, { status: 'recusada', hold_reason: txt_(motivo).slice(0, 300) });
    AuditService.record('EXCHANGE_REFUSE', 'CurrencyExchanges', ex.id, {}, user.id);
    return visao_(nova, user);
  }

  function cancelar(exchangeId, user) {
    var ex = expirar_(carrega_(exchangeId));
    if (ex.status !== 'proposta') throw erro('VALIDATION', 'Só dá para cancelar uma proposta aberta (situação: ' + ex.status + ').');
    if (String(ex.proposed_by) !== String(user.id)) throw erro('FORBIDDEN', 'Só quem propôs cancela a proposta.');
    var nova = CurrencyExchangeRepository.update(ex.id, { status: 'cancelada', hold_reason: 'Cancelada por quem propôs.' });
    AuditService.record('EXCHANGE_CANCEL', 'CurrencyExchanges', ex.id, {}, user.id);
    return visao_(nova, user);
  }

  /** Verificação em campo: o verificador não é parte da troca. Aprovada e sem impedimento, lança. */
  function registrarVerificacao(exchangeId, payload, user) {
    var p = payload && typeof payload === 'object' ? payload : {};
    var ex = carrega_(exchangeId);
    if (ex.status !== 'aguardando_verificacao') throw erro('VALIDATION', 'Esta troca não espera verificação (situação: ' + ex.status + ').');
    var contas = contasDaTroca_(ex);
    if (usuariosDaTroca_(ex, contas).indexOf(String(user.id)) !== -1) throw erro('FORBIDDEN', 'Quem é parte da troca não pode verificá-la.');
    if (!podeVerificar_(user, ex.group_id)) throw erro('FORBIDDEN', 'Só verificador ou Conselho do grupo (ou técnico que atende o grupo) registra a verificação.');
    if (RESULTADOS_VERIFICACAO.indexOf(p.result) === -1) throw erro('VALIDATION', 'Resultado deve ser: ' + RESULTADOS_VERIFICACAO.join(', ') + '.');
    var metodos = CurrencyUtil.lista(p.methods);
    metodos.forEach(function(m) { if (METODOS.indexOf(m) === -1) throw erro('VALIDATION', 'Método de verificação inválido: ' + m); });
    var checklist = p.checklist && typeof p.checklist === 'object' ? p.checklist : {};
    var calc = CurrencyUtil.json(ex.calc_json, {});
    var itens = calc.safety_checklist ? (WaterCircuitService.CHECKLISTS[calc.safety_checklist] || []) : [];
    if (p.result === 'aprovado') {
      var negados = itens.filter(function(i) { return checklist[i.id] !== true; });
      if (negados.length) throw erro('VALIDATION', 'Não dá para aprovar com itens do checklist não confirmados: ' + negados.map(function(i) { return i.id; }).join(', ') + '.');
    }
    var visita = CurrencyUtil.vazio(p.visit_date) ? agoraIso_() : DateService.toIso(p.visit_date);
    if (!visita) throw erro('VALIDATION', 'Data da visita inválida.');
    var foto = txt_(p.photo_url);
    if (foto && !/^https?:\/\//i.test(foto)) throw erro('VALIDATION', 'A foto deve ser um link http ou https.');
    CurrencyVerificationRepository.create({
      exchange_id: ex.id, verifier_user_id: user.id, visit_date: visita, methods: metodos.join(','),
      checklist_json: JSON.stringify(checklist), result: p.result, notes: txt_(p.notes).slice(0, 500), photo_url: foto
    });
    AuditService.record('EXCHANGE_VERIFY', 'CurrencyVerifications', ex.id, { result: p.result }, user.id);
    var atual = ex;
    if (p.result === 'reprovado') atual = CurrencyExchangeRepository.update(ex.id, { status: 'recusada', hold_reason: 'Reprovada na verificação em campo.' });
    else if (p.result === 'pendente_ajuste') atual = CurrencyExchangeRepository.update(ex.id, { hold_reason: 'Pendente de ajuste: ' + txt_(p.notes).slice(0, 200) });
    else atual = avancar_(ex, true, user);
    return visao_(atual, user);
  }

  // ---------- contestação e estorno (a decisão é da CurrencyGovernanceService)

  function contestar(exchangeId, motivo, user) {
    var ex = carrega_(exchangeId);
    if (ex.status !== 'lancada') throw erro('VALIDATION', 'Só uma troca lançada pode ser contestada (situação: ' + ex.status + ').');
    var contas = contasDaTroca_(ex);
    var partes = [donoDaConta_(contas.credor), donoDaConta_(contas.devedor)].filter(Boolean);
    if (partes.indexOf(String(user.id)) === -1) throw erro('FORBIDDEN', 'Só as partes da troca podem contestá-la.');
    if (CurrencyUtil.vazio(ex.contest_until) || CurrencyConfigService.agora() >= CurrencyUtil.ms(ex.contest_until)) {
      throw erro('VALIDATION', 'O prazo de contestação desta troca já passou.');
    }
    if (CurrencyUtil.vazio(motivo) || String(motivo).trim().length < 5) throw erro('VALIDATION', 'Explique o motivo da contestação.');
    var nova = CurrencyExchangeRepository.update(ex.id, { status: 'contestada', contest_reason: txt_(motivo).trim().slice(0, 500), contested_by: user.id });
    AuditService.record('EXCHANGE_CONTEST', 'CurrencyExchanges', ex.id, { by: user.id }, user.id);
    return visao_(nova, user);
  }

  /** Partes da troca (donos das contas de membro): quem é parte não vota nem aplica decisão sobre ela. */
  function partesDaTroca(exchangeId) {
    var ex = carrega_(exchangeId);
    return usuariosDaTroca_(ex);
  }

  /** Estorno por decisão: novo elo com credor e devedor invertidos. Não confere limite, porque desfaz um lançamento indevido. */
  function estornar(exchangeId, decisionId, user) {
    var resultado = UnitOfWorkService.run(function(uow) {
      var ex = uow.getById(CurrencyExchangeRepository, exchangeId);
      if (!ex || ex.status !== 'contestada') throw erro('VALIDATION', 'Só uma troca contestada pode ser estornada.');
      var original = uow.list(CurrencyLedgerRepository, { seq: ex.ledger_seq })[0];
      if (!original) throw erro('VALIDATION', 'Lançamento original não encontrado.');
      var linha = acrescentaElo_(uow, {
        exchange_id: ex.id, entry_type: 'estorno', creditor_account_id: original.debtor_account_id, debtor_account_id: original.creditor_account_id,
        value_hr: original.value_hr, item_code: original.item_code, catalog_version: original.catalog_version,
        impact_json: original.impact_json, reverses_seq: original.seq, decision_id: decisionId,
        details_json: CurrencyUtil.canonico({ estorno_de: Number(original.seq), motivo: txt_(ex.contest_reason), decisao: decisionId }),
        created_by: user ? user.id : ''
      });
      uow.update(CurrencyExchangeRepository, ex.id, { status: 'estornada', hold_reason: 'Estornada por decisão da assembleia.' });
      return linha;
    });
    AuditService.record('LEDGER_REVERSE', 'CurrencyLedger', String(resultado.seq), { exchange_id: exchangeId, decision_id: decisionId }, user ? user.id : '');
    return resultado;
  }

  /**
   * Encerramento de conta por decisão: se houver saldo, um elo "ajuste" o leva para o Fundo Comum do grupo da conta
   * (crédito do membro vira crédito do Fundo; débito do membro vira débito do Fundo). A soma da rede continua zero.
   * Devolve o elo gravado, ou null quando o saldo já era zero.
   */
  function acertarComFundo(accountId, decisionId, user) {
    var resultado = UnitOfWorkService.run(function(uow) {
      var conta = uow.getById(CurrencyAccountRepository, accountId);
      if (!conta || conta.account_type !== 'membro') throw erro('VALIDATION', 'Só conta de membro é encerrada por decisão.');
      var fundo = uow.list(CurrencyAccountRepository, { group_id: conta.group_id, account_type: 'fundo_comum' }).filter(function(c) { return c.status === 'ativa'; })[0];
      var saldo = saldoNaTransacao_(uow, conta.id);
      if (saldo === 0) return null;
      if (!fundo) throw erro('VALIDATION', 'O grupo não tem Fundo Comum ativo para receber o saldo da conta encerrada.');
      return acrescentaElo_(uow, {
        exchange_id: '', entry_type: 'ajuste',
        creditor_account_id: saldo < 0 ? conta.id : fundo.id, debtor_account_id: saldo < 0 ? fundo.id : conta.id,
        value_hr: CurrencyUtil.hr(Math.abs(saldo)), item_code: 'encerramento_conta', catalog_version: '', impact_json: '{}',
        decision_id: decisionId, details_json: CurrencyUtil.canonico({ encerramento: conta.id, saldo_hr: CurrencyUtil.hr(saldo), decisao: decisionId }),
        created_by: user ? user.id : ''
      });
    });
    if (resultado) AuditService.record('LEDGER_ADJUST', 'CurrencyLedger', String(resultado.seq), { account_id: accountId, decision_id: decisionId }, user ? user.id : '');
    return resultado;
  }

  function manterLancamento(exchangeId, decisionId, user) {
    var ex = carrega_(exchangeId);
    if (ex.status !== 'contestada') throw erro('VALIDATION', 'Só uma troca contestada pode ser mantida por decisão.');
    var nova = CurrencyExchangeRepository.update(ex.id, { status: 'lancada', contest_until: agoraIso_(), hold_reason: 'Mantida por decisão da assembleia.' });
    AuditService.record('EXCHANGE_KEEP', 'CurrencyExchanges', ex.id, { decision_id: decisionId }, user ? user.id : '');
    return nova;
  }

  // ---------- leitura

  function extrato(accountId, options, user) {
    var conta = accountId ? CurrencyAccountRepository.getById(accountId) : null;
    if (!conta) throw erro('NOT_FOUND', 'Conta inexistente.');
    var propria = conta.account_type === 'membro' && donoDaConta_(conta) === String(user.id);
    if (!propria) CurrencyAccountService.assertVerGrupo(user, conta.group_id);
    var o = options && typeof options === 'object' ? options : {};
    var cache = {};
    var linhas = ordenado_(CurrencyLedgerRepository.list({}).filter(function(l) {
      return l.creditor_account_id === conta.id || l.debtor_account_id === conta.id;
    })).reverse();
    var paginado = PaginationService.apply(linhas, o.page, o.pageSize);
    var rows = paginado.rows.map(function(l) {
      var credito = l.creditor_account_id === conta.id;
      var detalhes = CurrencyUtil.json(l.details_json, {});
      var calc = l.exchange_id ? CurrencyUtil.json((CurrencyExchangeRepository.getById(l.exchange_id) || {}).calc_json, {}) : {};
      return {
        seq: Number(l.seq), created_at: l.created_at, entry_type: l.entry_type, direcao: credito ? 'credito' : 'debito',
        value_hr: credito ? Number(l.value_hr) : -Number(l.value_hr),
        contraparte: nomeDaConta_(credito ? l.debtor_account_id : l.creditor_account_id, cache),
        item_code: l.item_code, item_name: calc.name || l.item_code, descricao: txt_(detalhes.descricao), exchange_id: l.exchange_id,
        hash: String(l.hash).slice(0, 10)
      };
    });
    return { account_id: conta.id, rows: rows, total: paginado.total, page: paginado.page, pageSize: paginado.pageSize, hasNext: paginado.hasNext };
  }

  /** Pendências do usuário: o que espera a minha assinatura, as minhas propostas abertas e as verificações que posso fazer. */
  function pendencias(user) {
    var saida = { conta: null, aguardam_minha_assinatura: [], minhas_propostas: [], para_verificar: [], contestadas: [], contestaveis: [] };
    var minha = null;
    try { minha = CurrencyAccountService.contaDoUsuario(user).conta; } catch (e) { minha = null; }
    if (minha) saida.conta = CurrencyAccountService.minhaConta(user);
    var cache = {};
    CurrencyExchangeRepository.list({}).forEach(function(bruta) {
      var ex = expirar_(bruta);
      var v = null;
      function visao() { if (!v) v = visao_(ex, user, cache); return v; }
      var contas = contasDaTroca_(ex);
      if (ex.status === 'proposta') {
        if (String(ex.proposed_by) === String(user.id)) saida.minhas_propostas.push(visao());
        else {
          var contra = ex.proposer_account_id === ex.creditor_account_id ? contas.devedor : contas.credor;
          if (podeAssinarPelaConta_(user, contra, ex, contas)) saida.aguardam_minha_assinatura.push(visao());
        }
      } else if (ex.status === 'aguardando_verificacao') {
        if (usuariosDaTroca_(ex, contas).indexOf(String(user.id)) === -1 && podeVerificar_(user, ex.group_id)) saida.para_verificar.push(visao());
      } else if (ex.status === 'contestada') {
        if (CurrencyAccountService.ehConselho(user, ex.group_id) && usuariosDaTroca_(ex, contas).indexOf(String(user.id)) === -1) saida.contestadas.push(visao());
      } else if (ex.status === 'lancada' && !CurrencyUtil.vazio(ex.contest_until) && CurrencyConfigService.agora() < CurrencyUtil.ms(ex.contest_until)) {
        if ([donoDaConta_(contas.credor), donoDaConta_(contas.devedor)].indexOf(String(user.id)) !== -1) saida.contestaveis.push(visao());
      }
    });
    return saida;
  }

  /** Confere a cadeia inteira: numeração, encadeamento, hashes e hash dos detalhes. */
  function verificarCadeia() {
    var linhas = ordenado_(CurrencyLedgerRepository.list({}));
    var esperadoPrev = GENESIS;
    for (var i = 0; i < linhas.length; i++) {
      var l = linhas[i];
      var motivo = '';
      if (Number(l.seq) !== i + 1) motivo = 'numeração fora de sequência';
      else if (txt_(l.prev_hash) !== esperadoPrev) motivo = 'encadeamento quebrado';
      else if (hashDoElo_(l) !== txt_(l.hash)) motivo = 'hash não confere com o conteúdo';
      else if (!CurrencyUtil.vazio(l.details_json) && CurrencyUtil.sha256(l.details_json) !== txt_(l.details_hash)) motivo = 'detalhes alterados';
      if (motivo) return { ok: false, total: linhas.length, primeiro_seq_quebrado: Number(l.seq), motivo: motivo };
      esperadoPrev = txt_(l.hash);
    }
    return { ok: true, total: linhas.length, primeiro_seq_quebrado: null, motivo: '' };
  }

  /** {seq, hash} do último lançamento: a comunidade anota e compara depois. */
  function selo() {
    var ultimo = ordenado_(CurrencyLedgerRepository.list({})).pop();
    return ultimo ? { seq: Number(ultimo.seq), hash: txt_(ultimo.hash) } : { seq: 0, hash: GENESIS };
  }

  /** Cópia pseudônima: sem detalhes, sem nomes, com ids de conta opacos. Dá para recalcular a cadeia inteira. */
  function ledgerPublico(options) {
    var o = options && typeof options === 'object' ? options : {};
    var desde = Number(o.desde_seq) || 0;
    var linhas = ordenado_(CurrencyLedgerRepository.list({})).filter(function(l) { return Number(l.seq) > desde; });
    return {
      genesis: GENESIS, total: linhas.length,
      rows: linhas.map(function(l) {
        return {
          seq: Number(l.seq), created_at: l.created_at, posted_ms: Number(l.posted_ms), entry_type: l.entry_type,
          creditor_account_id: CurrencyUtil.pseudo(l.creditor_account_id), debtor_account_id: CurrencyUtil.pseudo(l.debtor_account_id),
          value_hr: Number(l.value_hr), item_code: txt_(l.item_code), catalog_version: txt_(l.catalog_version),
          details_hash: txt_(l.details_hash), reverses_seq: txt_(l.reverses_seq), decision_id: txt_(l.decision_id),
          prev_hash: txt_(l.prev_hash), hash: txt_(l.hash)
        };
      })
    };
  }

  /** Recalcula o hash de um elo no formato da cópia pública (ids já opacos). Usado pelo teste e pelo conferidor da tela. */
  function hashDoEloPublico(e) {
    return CurrencyUtil.sha256([txt_(e.prev_hash), txt_(e.seq), txt_(e.posted_ms), txt_(e.entry_type), txt_(e.creditor_account_id),
      txt_(e.debtor_account_id), CurrencyUtil.centi(e.value_hr), txt_(e.item_code), txt_(e.catalog_version), txt_(e.details_hash), txt_(e.reverses_seq)].join('|'));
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
    GENESIS: GENESIS, ITENS_COM_CIRCUITO: ITENS_COM_CIRCUITO, CATEGORIAS_DO_PORTAO: CATEGORIAS_DO_PORTAO,
    propor: propor, assinar: sobLock_(assinar), recusar: sobLock_(recusar), cancelar: sobLock_(cancelar),
    registrarVerificacao: sobLock_(registrarVerificacao),
    contestar: sobLock_(contestar), estornar: estornar, manterLancamento: manterLancamento, acertarComFundo: acertarComFundo, partesDaTroca: partesDaTroca,
    extrato: extrato, pendencias: pendencias, verificarCadeia: verificarCadeia, selo: selo, ledgerPublico: ledgerPublico,
    hashDoEloPublico: hashDoEloPublico, hashDoConteudo: hashDoConteudo_, visaoDaTroca: visao_
  };
})();

function componentContract_CurrencyLedgerService() {
  return {
    file: 'CurrencyLedgerService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
