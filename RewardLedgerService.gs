/**
 * @file RewardLedgerService.gs
 * @description Livro de pagamentos de recompensa (CP-04): cadeia SHA-256, estorno, verificação, selo, cópia pública e invariantes.
 * @responsibilities (tipos: direito, pagamento, reserva_liberada, reserva_consumida, pagamento_reserva, estorno) lancar (dentro de uma transação), estornar, verificarCadeia, selo, ledgerPublico, hashDoEloPublico, invariante.
 * @integrations RewardLedgerRepository, RewardClaimRepository, RewardProgramRepository, UnitOfWorkService, AppLockService, CerradoConfigService, CurrencyUtil (sha256, canonico, pseudo).
 * @data RewardLedger. Valores em centavos inteiros e nunca negativos; correção só por estorno com reverses_seq.
 * @security Só este serviço grava no RewardLedger. O hash usa posted_ms (número), nunca created_at. A cópia pública não tem detalhes, nomes nem coordenadas.
 * @extension Mesmo formato de hash do livro da moeda, mas outro livro e outra cadeia: não chama nem lê Currency*.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var RewardLedgerService = (function() {

  var GENESIS = '0000000000000000000000000000000000000000000000000000000000000000';
  var TIPOS = ['direito', 'pagamento', 'reserva_liberada', 'reserva_consumida', 'pagamento_reserva', 'estorno'];

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  function txt_(v) { return v === undefined || v === null ? '' : String(v); }

  /** Texto que entra no hash: prev_hash|seq|posted_ms|entry_type|beneficiary_ref|value_centavos|claim_id|details_hash. */
  function textoDoElo_(e) {
    return [txt_(e.prev_hash), txt_(e.seq), txt_(e.posted_ms), txt_(e.entry_type), txt_(e.beneficiary_ref),
      txt_(e.value_centavos), txt_(e.claim_id), txt_(e.details_hash)].join('|');
  }

  function hashDoElo_(e) { return CurrencyUtil.sha256(textoDoElo_(e)); }

  function ordenado_(linhas) {
    return linhas.slice().sort(function(a, b) { return Number(a.seq) - Number(b.seq); });
  }

  function proximoElo_(linhas) {
    var ultimo = ordenado_(linhas).pop();
    return { seq: ultimo ? Number(ultimo.seq) + 1 : 1, prev_hash: ultimo ? txt_(ultimo.hash) : GENESIS };
  }

  /**
   * Acrescenta um elo ao livro dentro da transação (uow). O seq e o prev_hash são lidos na mesma transação que grava, sob o lock
   * do script: duas chamadas simultâneas não geram o mesmo seq. Devolve a linha gravada.
   * campos: { claim_id, program_id, entry_type, member_id, value_centavos, payment_ref, details, reverses_seq, decision_id, user_id }.
   */
  function lancar(uow, campos) {
    var c = campos || {};
    if (TIPOS.indexOf(c.entry_type) === -1) throw erro('VALIDATION', 'Tipo de lançamento inválido: ' + c.entry_type + '.');
    if (!c.claim_id || !c.program_id) throw erro('VALIDATION', 'Lançamento sem apuração ou programa.');
    var valor = Number(c.value_centavos);
    if (!isFinite(valor) || Math.floor(valor) !== valor || valor < 0) throw erro('VALIDATION', 'O valor do lançamento deve ser inteiro e não negativo (centavos).');
    var elo = proximoElo_(uow.list(RewardLedgerRepository, {}));
    // posted_ms (número) é o instante que entra no hash: created_at é texto ISO e a planilha pode convertê-lo em data.
    var instante = CerradoConfigService.agora();
    var linha = {
      seq: elo.seq, prev_hash: elo.prev_hash, posted_ms: instante, created_at: CurrencyUtil.iso(instante),
      claim_id: c.claim_id, program_id: c.program_id, entry_type: c.entry_type,
      beneficiary_ref: CurrencyUtil.pseudo(c.member_id), value_centavos: valor, payment_ref: txt_(c.payment_ref),
      details_json: CurrencyUtil.canonico(c.details || {}), reverses_seq: txt_(c.reverses_seq), decision_id: txt_(c.decision_id),
      created_by: txt_(c.user_id)
    };
    linha.details_hash = CurrencyUtil.sha256(linha.details_json);
    linha.hash = hashDoElo_(linha);
    return uow.create(RewardLedgerRepository, linha);
  }

  /**
   * Estorno de um lançamento `direito` ainda não pago: lança `estorno` com reverses_seq e decision_id e a apuração vira `estornada`
   * (uma nova apuração pode ser feita). Devolução de valor já pago só existe por decisão de fraude (CP-07). Quem chama confere a
   * decisão da assembleia; aqui só se exige o decision_id.
   */
  function estornar(seq, decisionId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    if (!txt_(decisionId).trim()) throw erro('VALIDATION', 'Estorno exige decision_id (decisão registrada).');
    return AppLockService.withScriptLock(function() {
      return UnitOfWorkService.run(function(uow) {
        var linhas = uow.list(RewardLedgerRepository, {});
        var original = linhas.filter(function(l) {
          if (Number(l.seq) === Number(seq)) return true;
          return l.claim_id === String(seq) && l.entry_type === 'direito';
        })[0];
        if (!original) {
          original = linhas.filter(function(l) { return l.claim_id === String(seq); })[0];
        }
        if (!original) throw erro('NOT_FOUND', 'Lançamento não encontrado: ' + seq);
        if (original.entry_type !== 'direito') throw erro('VALIDATION', 'Só se estorna lançamento de direito (devolução de valor pago é decisão de fraude, CP-07).');
        if (linhas.some(function(l) { return l.entry_type === 'estorno' && Number(l.reverses_seq) === Number(original.seq); })) {
          throw erro('VALIDATION', 'Este lançamento já foi estornado.');
        }
        if (linhas.some(function(l) { return l.entry_type === 'pagamento' && l.claim_id === original.claim_id; })) {
          throw erro('VALIDATION', 'A apuração já tem pagamento; o direito pago não se estorna aqui.');
        }
        var claim = uow.getById(RewardClaimRepository, original.claim_id);
        if (!claim) throw erro('NOT_FOUND', 'Apuração não encontrada: ' + original.claim_id);
        var elo = lancar(uow, {
          claim_id: original.claim_id, program_id: original.program_id, entry_type: 'estorno', member_id: claim.member_id,
          value_centavos: Number(original.value_centavos), reverses_seq: Number(original.seq), decision_id: decisionId,
          details: { estorna_seq: Number(original.seq) }, user_id: user.id
        });
        uow.update(RewardClaimRepository, claim.id, { status: 'estornada' });
        AuditService.record('UPDATE', 'RewardLedger', elo.id, { action: 'ESTORNO', reverses_seq: Number(original.seq), decision_id: decisionId }, user.id);
        return elo;
      });
    });
  }

  /**
   * Estorno de valor já pago (cp_fraude): devolução decidida em ata. Lança estorno do valor pago com reverses_seq
   * e decision_id. A apuração vira estornada.
   */
  function estornarPago(alvo, decisionId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    if (!txt_(decisionId).trim()) throw erro('VALIDATION', 'Estorno exige decision_id (decisão registrada).');
    return AppLockService.withScriptLock(function() {
      return UnitOfWorkService.run(function(uow) {
        var linhas = uow.list(RewardLedgerRepository, {});
        var pagamento = linhas.filter(function(l) {
          return (Number(l.seq) === Number(alvo) || l.claim_id === String(alvo)) && l.entry_type === 'pagamento';
        })[0];
        if (!pagamento) {
          var direito = linhas.filter(function(l) {
            return (Number(l.seq) === Number(alvo) || l.claim_id === String(alvo)) && l.entry_type === 'direito';
          })[0];
          if (direito) {
            pagamento = linhas.filter(function(l) { return l.claim_id === direito.claim_id && l.entry_type === 'pagamento'; })[0];
          }
        }
        if (!pagamento) throw erro('NOT_FOUND', 'Lançamento de pagamento não encontrado para: ' + alvo);
        if (linhas.some(function(l) { return l.entry_type === 'estorno' && Number(l.reverses_seq) === Number(pagamento.seq); })) {
          throw erro('VALIDATION', 'Este pagamento já foi estornado.');
        }
        var claim = uow.getById(RewardClaimRepository, pagamento.claim_id);
        if (!claim) throw erro('NOT_FOUND', 'Apuração não encontrada: ' + pagamento.claim_id);
        var elo = lancar(uow, {
          claim_id: pagamento.claim_id, program_id: pagamento.program_id, entry_type: 'estorno', member_id: claim.member_id,
          value_centavos: Number(pagamento.value_centavos), reverses_seq: Number(pagamento.seq), decision_id: decisionId,
          details: { estorno_fraude: true, estorna_seq: Number(pagamento.seq) }, user_id: user.id
        });
        uow.update(RewardClaimRepository, claim.id, { status: 'estornada', hold_reason: 'estorno por fraude (decisão ' + decisionId + ')' });
        AuditService.record('UPDATE', 'RewardLedger', elo.id, { action: 'ESTORNO_FRAUDE', reverses_seq: Number(pagamento.seq), decision_id: decisionId }, user.id);
        return elo;
      });
    });
  }

  /** Confere a cadeia inteira: numeração, encadeamento, hashes e hash dos detalhes. Aponta o primeiro seq quebrado. */
  function verificarCadeia() {
    var linhas = ordenado_(RewardLedgerRepository.list({}));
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
    var ultimo = ordenado_(RewardLedgerRepository.list({})).pop();
    return ultimo ? { seq: Number(ultimo.seq), hash: txt_(ultimo.hash) } : { seq: 0, hash: GENESIS };
  }

  /** Cópia pública: sem detalhes, sem nomes, sem coordenadas, sem comprovante. Dá para recalcular a cadeia inteira. */
  function ledgerPublico(options) {
    var o = options && typeof options === 'object' ? options : {};
    var desde = Number(o.desde_seq) || 0;
    var linhas = ordenado_(RewardLedgerRepository.list({})).filter(function(l) { return Number(l.seq) > desde; });
    return {
      genesis: GENESIS, total: linhas.length,
      rows: linhas.map(function(l) {
        return {
          seq: Number(l.seq), created_at: l.created_at, posted_ms: Number(l.posted_ms), entry_type: l.entry_type,
          beneficiary_ref: txt_(l.beneficiary_ref), value_centavos: Number(l.value_centavos), claim_id: txt_(l.claim_id),
          program_id: txt_(l.program_id), details_hash: txt_(l.details_hash), reverses_seq: txt_(l.reverses_seq),
          decision_id: txt_(l.decision_id), prev_hash: txt_(l.prev_hash), hash: txt_(l.hash)
        };
      })
    };
  }

  /** Recalcula o hash de um elo no formato da cópia pública. Usado pelo teste e pelo conferidor da tela. */
  function hashDoEloPublico(e) { return hashDoElo_(e); }

  function soma_(linhas, tipo) {
    return linhas.filter(function(l) { return l.entry_type === tipo; }).reduce(function(s, l) { return s + Number(l.value_centavos); }, 0);
  }

  /**
   * Invariantes do programa. Por apuração: Σ pagamento ≤ parcela e liberada + consumida ≤ reserva. Por programa: Σ direito
   * (menos os estornos) ≤ orçamento. Em todo o livro: nenhum valor negativo. Devolve as violações, com a regra e a apuração.
   */
  function invariante(programId) {
    var programa = RewardProgramRepository.getById(programId);
    if (!programa) throw erro('NOT_FOUND', 'Programa não encontrado: ' + programId);
    var linhas = RewardLedgerRepository.list({ program_id: programId });
    var violacoes = [];
    linhas.forEach(function(l) {
      var v = Number(l.value_centavos);
      if (!isFinite(v) || v < 0 || Math.floor(v) !== v) violacoes.push({ regra: 'valor_negativo', seq: Number(l.seq), claim_id: l.claim_id, detalhe: 'valor ' + l.value_centavos });
    });
    RewardClaimRepository.list({ program_id: programId }).forEach(function(c) {
      var dela = linhas.filter(function(l) { return l.claim_id === c.id; });
      if (!dela.length) return;
      var pago = soma_(dela, 'pagamento');
      if (pago > Number(c.parcela_centavos)) violacoes.push({ regra: 'pagamento_acima_da_parcela', claim_id: c.id, detalhe: pago + ' > ' + c.parcela_centavos });
      var reserva = soma_(dela, 'reserva_liberada') + soma_(dela, 'reserva_consumida');
      if (reserva > Number(c.reserva_centavos)) violacoes.push({ regra: 'reserva_acima_do_reservado', claim_id: c.id, detalhe: reserva + ' > ' + c.reserva_centavos });
      // O repasse da reserva só cobre o que foi liberado no encerramento.
      var repassado = soma_(dela, 'pagamento_reserva');
      if (repassado > soma_(dela, 'reserva_liberada')) {
        violacoes.push({ regra: 'repasse_acima_da_reserva_liberada', claim_id: c.id, detalhe: repassado + ' > ' + soma_(dela, 'reserva_liberada') });
      }
    });
    var direito = soma_(linhas, 'direito') - soma_(linhas, 'estorno');
    if (direito > Number(programa.budget_centavos)) {
      violacoes.push({ regra: 'direito_acima_do_orcamento', claim_id: '', detalhe: direito + ' > ' + programa.budget_centavos });
    }
    return {
      ok: violacoes.length === 0, program_id: programId, violacoes: violacoes,
      totais: { direito: soma_(linhas, 'direito'), pagamento: soma_(linhas, 'pagamento'), reserva_liberada: soma_(linhas, 'reserva_liberada'),
        reserva_consumida: soma_(linhas, 'reserva_consumida'), pagamento_reserva: soma_(linhas, 'pagamento_reserva'), estorno: soma_(linhas, 'estorno'), orcamento: Number(programa.budget_centavos) }
    };
  }

  return {
    GENESIS: GENESIS, TIPOS: TIPOS, lancar: lancar, estornar: estornar, estornarPago: estornarPago, verificarCadeia: verificarCadeia, selo: selo,
    ledgerPublico: ledgerPublico, hashDoEloPublico: hashDoEloPublico, invariante: invariante
  };
})();

function componentContract_RewardLedgerService() {
  return {
    file: 'RewardLedgerService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
