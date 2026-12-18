/**
 * @file CarbonService.gs
 * @description Motor de estimativa de carbono: fatores versionados com fonte, inventários, estoque, incremento e SOC.
 * @responsibilities semearFatores, novaVersaoFator, registrarInventario, estoque, incremento, socDaAmostra; kgCO₂e = kgC × 44/12; incerteza por quadratura de valores absolutos (IPCC Abordagem 1).
 * @integrations CarbonFactorRepository, CarbonInventoryRepository, NativeAreaRepository, CerradoAccessService, CerradoConfigService, CurrencyDecisionRepository, TaskRepository, AuditService.
 * @data CarbonFactors, CarbonInventories, NativeAreas, SoilSamples, ChemicalAnalyses, PhysicalAnalyses.
 * @security Fator vigente EXIGE fonte_id e decisão aprovada; só árvore viva entra na biomassa; árvore cortada gera alerta; SOC sem bulk_density é null (nunca 0); o SOC nunca entra no incremento pago; quem mede não é parte da gleba.
 * @extension Módulo Cerrado em Pé (aprimorar.md CP-02). Fator novo: acrescente o parâmetro em PARAMETROS_SEMEADOS e use fatorNaData_.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var CarbonService = (function() {

  var FITOFISIONOMIAS = ['mata_ciliar', 'mata_de_galeria', 'mata_seca', 'cerradao', 'cerrado_sentido_restrito',
    'parque_de_cerrado', 'campo_de_murundu', 'palmeiral', 'vereda', 'campo_sujo', 'campo_limpo', 'campo_rupestre'];
  var METODOS_INVENTARIO = ['parcelas_arvores', 'agb_informado'];
  var SITUACOES_ARVORE = ['viva', 'morta', 'cortada'];
  var DIA_MS = 24 * 60 * 60 * 1000;

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  function vazio_(v) { return v === undefined || v === null || v === ''; }

  /** Número com separador brasileiro: 3.368,75. */
  function br_(n, casas) {
    var partes = Number(n).toFixed(casas).split('.');
    var inteiro = partes[0];
    var sinal = '';
    if (inteiro.charAt(0) === '-') { sinal = '-'; inteiro = inteiro.slice(1); }
    var milhar = '';
    while (inteiro.length > 3) { milhar = '.' + inteiro.slice(-3) + milhar; inteiro = inteiro.slice(0, -3); }
    return sinal + inteiro + milhar + (partes[1] ? ',' + partes[1] : '');
  }

  /** kg inteiro -> t com 2 casas (meio-para-cima, uma vez, só na exibição). */
  function toneladas_(kg) { return CurrencyUtil.divMeioCima(Math.round(kg), 10) / 100; }

  /** Produto grande em BigInt: área (m²) × kg/ha × ‰ × ‰ passa de 2^53 em glebas grandes. */
  function divMeioCimaBig_(numerador, denominador) {
    return Number((numerador + denominador / BigInt(2)) / denominador);
  }

  function semAcento_(texto) {
    return String(texto === undefined || texto === null ? '' : texto).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  }

  /** Espécie tombada no DF (CerradoConfigService ESPECIES_TOMBADAS), com ou sem acento, por palavra inteira. */
  function ehTombada_(especie) {
    var nome = semAcento_(especie);
    if (!nome) return false;
    return (CerradoConfigService.get('ESPECIES_TOMBADAS') || []).some(function(t) {
      var alvo = semAcento_(t).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return !!alvo && new RegExp('(^|[^a-z])' + alvo + '([^a-z]|$)').test(nome);
    });
  }

  /**
   * Semeia fatores pendentes: agb_kg_ha e razao_raiz_parte_aerea por fitofisionomia, e uma fracao_carbono para todas.
   * Valor vazio e status pendente_fonte; a fonte candidata fica nas notas (Apêndice B). Sem número aqui: quem marca vigente
   * confere o valor na tabela da fonte e registra a decisão. Idempotente por code.
   */
  function semearFatores() {
    var porFito = [
      { parameter: 'agb_kg_ha', unit: 'kg/ha', notes: 'Biomassa aérea por hectare. Fontes: Rezende et al. 2006, Ribeiro et al. 2011, Bustamante et al. 2012.' },
      { parameter: 'razao_raiz_parte_aerea', unit: 'milésimos', notes: 'Razão raízes/parte aérea (R:S ratio), em milésimos. Fontes: IPCC 2019 Tabela 2.2, Schenk & Jackson 2002.' }
    ];
    var geral = { parameter: 'fracao_carbono', unit: 'milésimos', applies_to: 'todas',
      notes: 'Fração de carbono da biomassa seca, em milésimos. Conferir na tabela da fonte: IPCC 2006 Vol. 4 cap. 4.' };
    var existentes = {};
    CarbonFactorRepository.list({}).forEach(function(f) { existentes[f.code] = true; });
    var criados = [];
    function cria(code, base) {
      if (existentes[code]) return;
      var id = CarbonFactorRepository.create(Object.assign({
        code: code, value: null, uncertainty_pct: null, coefficients_json: null, fonte_id: null, version: 1,
        valid_from: null, valid_to: null, decision_id: null, status: 'pendente_fonte'
      }, base)).id;
      criados.push(id);
    }
    FITOFISIONOMIAS.forEach(function(fito) {
      porFito.forEach(function(p) {
        cria('CF_' + fito.toUpperCase() + '_' + p.parameter.toUpperCase(), { parameter: p.parameter, applies_to: fito, unit: p.unit, notes: p.notes });
      });
    });
    cria('CF_TODAS_' + geral.parameter.toUpperCase(), { parameter: geral.parameter, applies_to: geral.applies_to, unit: geral.unit, notes: geral.notes });
    return { criados: criados.length, fatores: criados };
  }

  /**
   * Decisão que sustenta uma versão vigente: precisa existir e estar aprovada (ou já aplicada) em assembleia.
   * Sem atalho para decisão "de teste": os testes gravam a decisão aprovada.
   */
  function exigeDecisaoAprovada_(decisionId) {
    var d = CurrencyDecisionRepository.getById(decisionId);
    if (!d) throw erro('FORBIDDEN', 'Decisão inexistente ou não aprovada: ' + decisionId);
    if (d.status !== 'aprovada' && d.status !== 'aplicada') {
      throw erro('FORBIDDEN', 'Fator vigente exige decisão aprovada em assembleia (situação: ' + d.status + ').');
    }
  }

  /**
   * Cria nova versão de fator (a linha antiga continua, marcada substituida com valid_to). Regra dura: vigente exige
   * fonte_id e decisão aprovada. Quem chama (ADMIN com decisão, ou a assembleia pelo CP-07) responde pela autorização.
   */
  function novaVersaoFator(code, mudancas, decisionId, validFrom) {
    var m = mudancas || {};
    var fatores = CarbonFactorRepository.list({ code: code });
    if (!fatores.length) throw erro('NOT_FOUND', 'Fator não encontrado: ' + code);
    var anterior = fatores.sort(function(a, b) { return (b.version || 0) - (a.version || 0); })[0];
    var desde = validFrom || CurrencyUtil.iso(CerradoConfigService.agora());
    var nova = {
      code: code,
      parameter: anterior.parameter,
      applies_to: anterior.applies_to,
      value: m.value !== undefined ? m.value : anterior.value,
      unit: anterior.unit,
      uncertainty_pct: m.uncertainty_pct !== undefined ? m.uncertainty_pct : anterior.uncertainty_pct,
      coefficients_json: m.coefficients_json !== undefined ? CurrencyUtil.canonico(m.coefficients_json) : anterior.coefficients_json,
      fonte_id: m.fonte_id !== undefined ? m.fonte_id : anterior.fonte_id,
      version: (anterior.version || 0) + 1,
      valid_from: desde,
      valid_to: null,
      decision_id: decisionId || null,
      status: m.status || 'pendente_fonte',
      notes: m.notes || anterior.notes
    };
    if (nova.status === 'vigente') {
      if (!nova.fonte_id || !nova.decision_id) throw erro('VALIDATION', 'Fator vigente exige fonte_id e decision_id.');
      exigeDecisaoAprovada_(nova.decision_id);
    }
    var novoId = CarbonFactorRepository.create(nova).id;
    if (anterior.status !== 'substituido') {
      CarbonFactorRepository.update(anterior.id, { status: 'substituido', valid_to: nova.valid_from });
    }
    return novoId;
  }

  /**
   * Fator em vigor numa data. Considera a versão vigente e as substituídas cuja janela (valid_from a valid_to) cobre a data:
   * data antiga usa a versão antiga, data atual usa a nova. Só vale fator com fonte. Prefere a fitofisionomia ao "todas".
   * @param {string} parametro
   * @param {string} fito - fitofisionomia da gleba
   * @param {number} dataMs
   * @param {string=} code - para equacao_alometrica: o equation_code do inventário
   */
  function fatorNaData_(parametro, fito, dataMs, code) {
    var candidatos = CarbonFactorRepository.list({ parameter: parametro }).filter(function(f) {
      if (f.status !== 'vigente' && f.status !== 'substituido') return false;
      if (!f.fonte_id) return false;
      if (code && String(f.code) !== String(code)) return false;
      if (f.applies_to !== fito && f.applies_to !== 'todas') return false;
      var de = vazio_(f.valid_from) ? NaN : CurrencyUtil.ms(f.valid_from);
      var ate = vazio_(f.valid_to) ? NaN : CurrencyUtil.ms(f.valid_to);
      if (!isNaN(de) && dataMs < de) return false;
      if (!isNaN(ate) && dataMs >= ate) return false;
      return true;
    });
    candidatos.sort(function(a, b) {
      var espec = (b.applies_to === fito ? 1 : 0) - (a.applies_to === fito ? 1 : 0);
      return espec || (Number(b.version) || 0) - (Number(a.version) || 0);
    });
    return candidatos[0] || null;
  }

  function refFator_(f) { return { code: f.code, version: f.version, parameter: f.parameter, value: f.value, fonte_id: f.fonte_id }; }

  // ---------- solo

  /**
   * SOC de uma camada: SOC (kg/ha) = C(%) × Ds(g/cm³) × espessura(cm) × 1000.
   * Sem bulk_density: null com aviso (nunca 0). Sem organic_carbon e com organic_matter: C = MO / 1,724 com aviso.
   */
  function socDaAmostra(sampleId) {
    var sample = SpreadsheetGateway.getById('SoilSamples', sampleId);
    if (!sample) return { soc_kgC_ha: null, aviso: 'Amostra não encontrada: ' + sampleId };

    var chem = SpreadsheetGateway.list('ChemicalAnalyses', { sample_id: sampleId })[0];
    var phys = SpreadsheetGateway.list('PhysicalAnalyses', { sample_id: sampleId })[0];
    if (!chem || !phys) return { soc_kgC_ha: null, aviso: 'Análises químicas ou físicas ausentes para amostra ' + sampleId };

    var c_pct = chem.organic_carbon;
    var aviso = null;
    if (!c_pct && chem.organic_matter) {
      c_pct = Number(chem.organic_matter) / 1.724;
      aviso = 'C estimado pela matéria orgânica (MO / 1,724) na amostra ' + sampleId + '.';
    }
    if (!c_pct) return { soc_kgC_ha: null, aviso: 'organic_carbon ausente na amostra ' + sampleId };

    var ds = phys.bulk_density;
    if (!ds) return { soc_kgC_ha: null, aviso: 'bulk_density ausente na amostra ' + sampleId + ' (densidade do solo ausente)' };

    var de = Number(sample.depth_from_cm) || 0;
    var ate = vazio_(sample.depth_to_cm) ? 30 : Number(sample.depth_to_cm);
    var espessura = ate - de;
    var soc_kg_ha = Number(c_pct) * Number(ds) * espessura * 1000;
    return { soc_kgC_ha: Math.round(soc_kg_ha), aviso: aviso, profundidade_cm: ate, de_cm: de, ate_cm: ate, plot_id: sample.plot_id || '', sample_date: sample.sample_date || '' };
  }

  /**
   * SOC por hectare de um conjunto de amostras. Camadas do mesmo perfil (mesmo talhão e data) somam por espessura; réplicas
   * da mesma faixa de profundidade fazem média; perfis diferentes fazem média. Amostra sem dado não entra na média (e avisa).
   * @returns {{soc_kgC_ha: (number|null), profundidade_cm: number, avisos: string[]}}
   */
  function socDasAmostras_(ids) {
    var avisos = [];
    var perfis = {};
    ids.forEach(function(sid) {
      var s = socDaAmostra(sid);
      if (s.aviso) avisos.push(s.aviso);
      if (s.soc_kgC_ha === null) return;
      var chavePerfil = String(s.plot_id) + '|' + String(s.sample_date);
      var faixa = s.de_cm + '-' + s.ate_cm;
      perfis[chavePerfil] = perfis[chavePerfil] || {};
      perfis[chavePerfil][faixa] = perfis[chavePerfil][faixa] || { valores: [], ate: s.ate_cm };
      perfis[chavePerfil][faixa].valores.push(s.soc_kgC_ha);
    });
    var totais = [];
    var profundidade = 0;
    Object.keys(perfis).forEach(function(p) {
      var soma = 0;
      var fundo = 0;
      Object.keys(perfis[p]).forEach(function(faixa) {
        var v = perfis[p][faixa].valores;
        soma += v.reduce(function(a, b) { return a + b; }, 0) / v.length;
        fundo = Math.max(fundo, perfis[p][faixa].ate);
      });
      totais.push(soma);
      profundidade = Math.max(profundidade, fundo);
    });
    if (!totais.length) return { soc_kgC_ha: null, profundidade_cm: 0, avisos: avisos };
    var media = totais.reduce(function(a, b) { return a + b; }, 0) / totais.length;
    return { soc_kgC_ha: Math.round(media), profundidade_cm: profundidade, avisos: avisos };
  }

  // ---------- inventário

  /**
   * Biomassa aérea por hectare a partir das árvores. Só árvore viva entra (L14). Cada árvore vira kg inteiro na hora:
   * a única zona em ponto flutuante é o exp/log da equação, e o resultado é arredondado meio-para-cima para kg.
   * Devolve as árvores com kg e tombada, o alerta de corte e a equação usada.
   */
  function biomassaDasArvores_(arvores, equationCode, plotCount, plotAreaM2, fito, dataMs) {
    var eq = fatorNaData_('equacao_alometrica', fito, dataMs, equationCode);
    if (!eq) throw erro('VALIDATION', 'Equação alométrica ' + equationCode + ' sem fonte ou fora da vigência na data do inventário.');
    var coef = CurrencyUtil.json(eq.coefficients_json, null);
    if (!coef || [coef.a, coef.b, coef.c].some(function(x) { return typeof x !== 'number' || !isFinite(x); })) {
      throw erro('VALIDATION', 'A equação ' + equationCode + ' não tem os coeficientes a, b e c.');
    }
    var somaKg = 0;
    var lista = arvores.map(function(t, i) {
      var situacao = String(t.situacao || '').trim();
      if (SITUACOES_ARVORE.indexOf(situacao) === -1) throw erro('VALIDATION', 'Árvore ' + (i + 1) + ': situacao deve ser ' + SITUACOES_ARVORE.join(', ') + '.');
      var dap = Number(t.dap_cm);
      var alt = Number(t.altura_m);
      if (!(dap > 0) || !(alt > 0)) throw erro('VALIDATION', 'Árvore ' + (i + 1) + ': dap_cm e altura_m devem ser maiores que zero.');
      var kg = situacao === 'viva' ? Math.round(Math.exp(coef.a + coef.b * Math.log(dap) + coef.c * Math.log(alt))) : 0;
      somaKg += kg;
      return { especie: String(t.especie || '').trim(), dap_cm: dap, altura_m: alt, situacao: situacao, tombada: ehTombada_(t.especie), kg: kg };
    });
    var agbKgHa = CurrencyUtil.divMeioCima(somaKg * 10000, plotCount * plotAreaM2);
    return { arvores: lista, agb_kg_ha: agbKgHa, equation: refFator_(eq), uncertainty_pct: eq.uncertainty_pct };
  }

  /** Alerta de corte (CP-03): trilha de auditoria e uma visita para o verificador. Cortar árvore nativa é perda, nunca produção. */
  function alertaDeCorte_(area, inventarioId, cortadas, user) {
    var itens = cortadas.map(function(t) { return { especie: t.especie, tombada: t.tombada }; });
    var alerta = { tipo: 'corte_de_arvore', mensagem: 'Corte de árvore na gleba ' + (area.name || area.id) + ': ' + cortadas.length +
      ' árvore(s) cortada(s)' + (cortadas.some(function(t) { return t.tombada; }) ? ', com espécie tombada no DF' : '') + '.', arvores: itens };
    AuditService.record('UPDATE', 'CarbonInventories', inventarioId, { action: 'CORTE_ARVORE', gleba: area.id, cortadas: cortadas.length }, user.id);
    try {
      var taskId = 'task_corte_' + CurrencyUtil.sha256(inventarioId).substring(0, 16);
      if (!TaskRepository.getById(taskId)) {
        TaskRepository.create({
          id: taskId, group_id: area.group_id, plot_id: area.plot_id || null, task_type: 'verificacao_cerrado',
          planned_date: CurrencyUtil.iso(CerradoConfigService.agora() + 15 * DIA_MS).split('T')[0], status: 'pendente', responsible: '',
          notes: alerta.mensagem + ' Verificar a permanência da gleba.'
        });
      }
    } catch (e) {
      LoggingService.warn('registrarInventario: não foi possível criar a visita pelo corte', e);
    }
    return alerta;
  }

  /**
   * Registra o inventário de uma gleba. Quem mede é técnico do grupo ou verificador, e não é parte da gleba.
   * parcelas_arvores: o agb_kg_ha vem da equação alométrica vigente (só árvore viva). agb_informado: valor de laudo, com incerteza.
   * Idempotente por content_hash: o mesmo conteúdo devolve o registro existente com duplicado = true.
   * @returns {{id: string, duplicado: boolean, agb_kg_ha: number, alertas: Object[], arvores: (Object[]|undefined)}}
   */
  function registrarInventario(payload, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    var p = payload || {};
    var area = vazio_(p.area_id) ? null : NativeAreaRepository.getById(p.area_id);
    if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada.');
    CerradoAccessService.exigeVerificadorNaoParte(user, area, 'registrar inventário');

    var metodo = String(p.method || '');
    if (METODOS_INVENTARIO.indexOf(metodo) === -1) throw erro('VALIDATION', 'method inválido. Use: ' + METODOS_INVENTARIO.join(', ') + '.');
    var dataMs = vazio_(p.inventory_date) ? NaN : CurrencyUtil.ms(p.inventory_date);
    if (isNaN(dataMs)) throw erro('VALIDATION', 'inventory_date é obrigatório e deve ser uma data válida.');
    if (dataMs > CerradoConfigService.agora() + DIA_MS) throw erro('VALIDATION', 'inventory_date não pode estar no futuro.');

    var dados = {
      area_id: area.id, inventory_date: p.inventory_date, method: metodo, plot_count: p.plot_count, plot_area_m2: p.plot_area_m2,
      equation_code: p.equation_code, trees_json: '', agb_kg_ha: p.agb_kg_ha, soil_sample_ids: p.soil_sample_ids,
      measured_by: p.measured_by, uncertainty_pct: p.uncertainty_pct
    };
    var arvores = [];
    var alertas = [];
    var calculo = null;
    if (metodo === 'parcelas_arvores') {
      var lista = Array.isArray(p.trees) ? p.trees : CurrencyUtil.json(p.trees, []);
      var nParcelas = Number(p.plot_count);
      var areaParcela = Number(p.plot_area_m2);
      if (!lista.length) throw erro('VALIDATION', 'parcelas_arvores exige a lista de árvores (trees).');
      if (!(nParcelas > 0) || Math.floor(nParcelas) !== nParcelas) throw erro('VALIDATION', 'plot_count deve ser um inteiro maior que zero.');
      if (!(areaParcela > 0) || Math.floor(areaParcela) !== areaParcela) throw erro('VALIDATION', 'plot_area_m2 deve ser um inteiro (m²) maior que zero.');
      if (vazio_(p.equation_code)) throw erro('VALIDATION', 'parcelas_arvores exige o equation_code.');
      calculo = biomassaDasArvores_(lista, String(p.equation_code), nParcelas, areaParcela, area.phytophysiognomy, dataMs);
      arvores = calculo.arvores;
      dados.agb_kg_ha = calculo.agb_kg_ha;
      if (vazio_(dados.uncertainty_pct)) dados.uncertainty_pct = calculo.uncertainty_pct;
      if (vazio_(dados.uncertainty_pct)) throw erro('VALIDATION', 'uncertainty_pct é obrigatório (a equação não traz incerteza).');
      dados.trees_json = CurrencyUtil.canonico(arvores);
    } else {
      var agb = Number(p.agb_kg_ha);
      if (vazio_(p.agb_kg_ha) || !(agb > 0)) throw erro('VALIDATION', 'agb_informado exige agb_kg_ha maior que zero.');
      if (vazio_(p.uncertainty_pct)) throw erro('VALIDATION', 'agb_informado exige uncertainty_pct.');
    }
    var incerteza = Number(dados.uncertainty_pct);
    if (!isFinite(incerteza) || incerteza < 0 || incerteza > 100) throw erro('VALIDATION', 'uncertainty_pct deve estar entre 0 e 100.');

    var contentHash = CurrencyUtil.sha256(CurrencyUtil.canonico(dados));
    var existente = CarbonInventoryRepository.list({ content_hash: contentHash })[0];
    if (existente) return { id: existente.id, duplicado: true, agb_kg_ha: Number(existente.agb_kg_ha), alertas: [] };

    dados.content_hash = contentHash;
    dados.group_id = area.group_id;
    dados.status = 'valido';
    dados.created_by = user.id;
    var criado = CarbonInventoryRepository.create(dados);
    AuditService.record('INSERT', 'CarbonInventories', criado.id, dados, user.id);

    var cortadas = arvores.filter(function(t) { return t.situacao === 'cortada'; });
    if (cortadas.length) alertas.push(alertaDeCorte_(area, criado.id, cortadas, user));
    var saida = { id: criado.id, duplicado: false, agb_kg_ha: Number(dados.agb_kg_ha), alertas: alertas };
    if (calculo) { saida.arvores = arvores; saida.equacao = calculo.equation; }
    return saida;
  }

  // ---------- estoque

  function semEstimativa_(areaId, area, data, metodo, motivo, avisos, fatores) {
    avisos.push(motivo);
    return {
      area_id: areaId, data: data, metodo: metodo, area_ha: area.area_ha, area_m2: Math.round((area.area_ha || 0) * 10000),
      componentes: { agb_kgC: 0, bgb_kgC: 0, soc_kgC: null }, total_kgC: 0, tco2e: 0, tco2e_kg: 0, faixa: { min: 0, max: 0 }, conservador: 0,
      participacao_solo_pct: 0, fatores: fatores, avisos: avisos, estimativa: null, motivo: motivo, explicacao: 'Sem estimativa: ' + motivo
    };
  }

  /**
   * Estoque de carbono de uma gleba.
   * Usa o inventário válido mais recente (até opcoes.data) ou o agb_kg_ha vigente da fitofisionomia na data.
   * agb = área × agb_kg_ha × fc / 10⁷; bgb = agb × R / 1000; fc e R em milésimos, do catálogo (nunca fixos no código).
   * kgCO₂e = kgC × 44 / 12, meio-para-cima, uma vez por componente e uma vez no total.
   * Incerteza (IPCC 2006, Vol. 1, cap. 3, Abordagem 1): σ_biomassa = CO₂e da biomassa × u_AGB; σ_solo = CO₂e do solo × u_SOC;
   * σ = √(σ_biomassa² + σ_solo²), em kg inteiro (a raiz é a única zona em ponto flutuante). faixa = total ∓ σ; conservador = total − σ, nunca negativo.
   * Gleba em quarentena ou encerrada: VALIDATION. Sem fator com fonte: estimativa null com motivo.
   * @returns {Object} { area_id, data, metodo, area_ha, componentes: {agb_kgC, bgb_kgC, soc_kgC|null}, total_kgC, tco2e, tco2e_kg, faixa: {min, max}, conservador, participacao_solo_pct, fatores, avisos, explicacao }
   */
  function estoque(areaId, opcoes) {
    var o = opcoes || {};
    var area = NativeAreaRepository.getById(areaId);
    if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada: ' + areaId);
    if (area.geo_status === 'quarentena') throw erro('VALIDATION', 'Gleba em quarentena: libere a coordenada antes de estimar o carbono.');
    if (area.status === 'encerrada') throw erro('VALIDATION', 'Gleba encerrada não tem estimativa de carbono.');

    var avisos = [];
    var fatores = [];
    var dataMs = o.data ? CurrencyUtil.ms(o.data) : CerradoConfigService.agora();
    if (isNaN(dataMs)) throw erro('VALIDATION', 'Data inválida: ' + o.data);
    var data = CurrencyUtil.iso(dataMs).slice(0, 10);
    var fito = area.phytophysiognomy;
    var area_m2 = Math.round((Number(area.area_ha) || 0) * 10000);

    var inventarios = CarbonInventoryRepository.list({ area_id: areaId, status: 'valido' }).filter(function(i) {
      return CurrencyUtil.ms(i.inventory_date) <= dataMs;
    });
    inventarios.sort(function(a, b) { return CurrencyUtil.ms(b.inventory_date) - CurrencyUtil.ms(a.inventory_date); });
    var inv = inventarios[0];

    var agbKgHa, uAgb, metodo;
    if (inv) {
      metodo = 'inventario';
      data = String(inv.inventory_date).slice(0, 10);
      agbKgHa = Number(inv.agb_kg_ha) || 0;
      uAgb = Number(inv.uncertainty_pct) || 0;
    } else {
      metodo = 'fator';
      var fatorAgb = fatorNaData_('agb_kg_ha', fito, dataMs);
      if (!fatorAgb || vazio_(fatorAgb.value)) return semEstimativa_(areaId, area, data, metodo, 'Fator agb_kg_ha sem fonte para ' + fito + '; estimativa não disponível.', avisos, fatores);
      agbKgHa = Number(fatorAgb.value);
      uAgb = Number(fatorAgb.uncertainty_pct) || 0;
      fatores.push(refFator_(fatorAgb));
    }

    var fatorFc = fatorNaData_('fracao_carbono', fito, dataMs);
    if (!fatorFc || vazio_(fatorFc.value)) return semEstimativa_(areaId, area, data, metodo, 'Fator fracao_carbono sem fonte; estimativa não disponível.', avisos, fatores);
    fatores.push(refFator_(fatorFc));
    var fc = Number(fatorFc.value);

    var agb_kgC = divMeioCimaBig_(BigInt(area_m2) * BigInt(Math.round(agbKgHa)) * BigInt(Math.round(fc)), BigInt(10000000));
    var bgb_kgC = 0;
    var fatorR = fatorNaData_('razao_raiz_parte_aerea', fito, dataMs);
    if (fatorR && !vazio_(fatorR.value)) {
      bgb_kgC = divMeioCimaBig_(BigInt(area_m2) * BigInt(Math.round(agbKgHa)) * BigInt(Math.round(Number(fatorR.value))) * BigInt(Math.round(fc)), BigInt(10000000000));
      fatores.push(refFator_(fatorR));
    } else {
      avisos.push('Fator razao_raiz_parte_aerea sem fonte para ' + fito + '; raízes não contabilizadas.');
    }

    // Solo: só com amostras no inventário. Sem dado: null (nunca 0).
    var soc_kgC = null;
    var uSoc = 0;
    var perfilSoc = null;
    if (inv && !vazio_(inv.soil_sample_ids)) {
      perfilSoc = socDasAmostras_(CurrencyUtil.lista(inv.soil_sample_ids));
      perfilSoc.avisos.forEach(function(a) { avisos.push(a); });
      if (perfilSoc.soc_kgC_ha !== null) {
        soc_kgC = Math.round(perfilSoc.soc_kgC_ha * (Number(area.area_ha) || 0));
        uSoc = Number(CerradoConfigService.get('INCERTEZA_SOC_PCT'));
        if (!isFinite(uSoc)) uSoc = 30;
      }
    }

    var total_kgC = agb_kgC + bgb_kgC + (soc_kgC || 0);
    var tco2e_biomassa_kg = CurrencyUtil.divMeioCima((agb_kgC + bgb_kgC) * 44, 12);
    var tco2e_soc_kg = soc_kgC === null ? 0 : CurrencyUtil.divMeioCima(soc_kgC * 44, 12);
    // O total vem da soma dos numeradores, não da soma dos componentes já arredondados.
    var tco2e_kg = CurrencyUtil.divMeioCima(total_kgC * 44, 12);

    var sigmaBiomassa = tco2e_biomassa_kg * uAgb / 100;
    var sigmaSolo = tco2e_soc_kg * uSoc / 100;
    var sigma_kg = Math.round(Math.sqrt(sigmaBiomassa * sigmaBiomassa + sigmaSolo * sigmaSolo));
    var min_kg = Math.max(0, tco2e_kg - sigma_kg);
    var max_kg = tco2e_kg + sigma_kg;

    var participacao_solo_pct = total_kgC && soc_kgC ? Math.round(soc_kgC * 1000 / total_kgC) / 10 : 0;

    var explicacao = (inv ? 'Inventário de ' + data + ': ' : 'Fatores vigentes para ' + fito + ' em ' + data + ': ') +
      br_(area.area_ha, 2) + ' ha × ' + br_(agbKgHa / 1000, 1) + ' t/ha de biomassa aérea × ' + br_(fc / 1000, 3) + ' = ' + br_(agb_kgC / 1000, 2) + ' t C; ' +
      (bgb_kgC ? 'raízes (' + br_(Number(fatorR.value) / 1000, 3) + ') = ' + br_(bgb_kgC / 1000, 2) + ' t C; ' : 'raízes não contabilizadas; ') +
      (soc_kgC === null ? 'solo não medido; ' : 'solo 0–' + perfilSoc.profundidade_cm + ' cm = ' + br_(soc_kgC / 1000, 2) + ' t C; ') +
      'total ' + br_(toneladas_(tco2e_kg), 2) + ' tCO₂e (faixa ' + br_(toneladas_(min_kg), 2) + ' a ' + br_(toneladas_(max_kg), 2) + ').';

    return {
      area_id: areaId,
      data: data,
      metodo: metodo,
      area_ha: area.area_ha,
      area_m2: area_m2,
      componentes: { agb_kgC: agb_kgC, bgb_kgC: bgb_kgC, soc_kgC: soc_kgC },
      total_kgC: total_kgC,
      tco2e: toneladas_(tco2e_kg),
      tco2e_kg: tco2e_kg,
      incerteza: { agb_pct: uAgb, soc_pct: uSoc, sigma_kg: sigma_kg },
      faixa: { min: toneladas_(min_kg), max: toneladas_(max_kg) },
      conservador: toneladas_(min_kg),
      participacao_solo_pct: participacao_solo_pct,
      fatores: fatores,
      avisos: avisos,
      explicacao: explicacao
    };
  }

  /**
   * Par de inventários que mede o incremento de um ano: o último inventário válido do ano (inv2) e o imediatamente anterior (inv1),
   * que pode ser do ano passado. Falta um dos dois: o campo vem null. A apuração e o painel usam o mesmo critério.
   */
  function inventariosDoIncremento(areaId, ano) {
    var inventarios = CarbonInventoryRepository.list({ area_id: areaId, status: 'valido' }).sort(function(a, b) {
      return CurrencyUtil.ms(a.inventory_date) - CurrencyUtil.ms(b.inventory_date);
    });
    var ini = CurrencyUtil.ms(ano + '-01-01');
    var fim = CurrencyUtil.ms(ano + '-12-31') + DIA_MS - 1;
    var doAno = inventarios.filter(function(i) { var t = CurrencyUtil.ms(i.inventory_date); return t >= ini && t <= fim; });
    var inv2 = doAno[doAno.length - 1] || null;
    if (!inv2) return { inv1: null, inv2: null };
    var anteriores = inventarios.filter(function(i) { return CurrencyUtil.ms(i.inventory_date) < CurrencyUtil.ms(inv2.inventory_date); });
    return { inv1: anteriores[anteriores.length - 1] || null, inv2: inv2 };
  }

  /**
   * Incremento de biomassa (parte aérea e raízes) entre dois inventários válidos, para glebas de restauração.
   * O solo NUNCA entra: comparar SOC no tempo pede massa de solo equivalente, então ele fica só no painel.
   * Intervalo menor que CP_INTERVALO_MIN_INVENTARIO_DIAS: VALIDATION. Incremento negativo: zero com aviso de perda de biomassa.
   * conservador = incremento × (1 − u), com u a maior incerteza da biomassa dos dois inventários.
   */
  function incremento(areaId, inicio, fim) {
    var area = NativeAreaRepository.getById(areaId);
    if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada: ' + areaId);
    var inventarios = CarbonInventoryRepository.list({ area_id: areaId, status: 'valido' });
    inventarios.sort(function(a, b) { return CurrencyUtil.ms(a.inventory_date) - CurrencyUtil.ms(b.inventory_date); });

    var msInicio = CurrencyUtil.ms(inicio);
    var msFim = CurrencyUtil.ms(fim);
    var inv1 = null, inv2 = null;
    inventarios.forEach(function(inv) {
      var ms = CurrencyUtil.ms(inv.inventory_date);
      if (ms >= msInicio && !inv1) inv1 = inv;
      if (ms <= msFim) inv2 = inv;
    });

    if (!inv1 || !inv2 || inv1.id === inv2.id) {
      return { incremento_tco2e: 0, conservador: 0, avisos: ['Menos de dois inventários válidos no período.'], explicacao: 'Incremento não calculável.' };
    }

    var dias = Math.round((CurrencyUtil.ms(inv2.inventory_date) - CurrencyUtil.ms(inv1.inventory_date)) / DIA_MS);
    var intervaloMin = CerradoConfigService.get('INTERVALO_MIN_INVENTARIO_DIAS') || 300;
    if (dias < intervaloMin) {
      throw erro('VALIDATION', 'Intervalo entre inventários (' + dias + ' dias) menor que o mínimo (' + intervaloMin + ' dias).');
    }

    var est1 = estoque(areaId, { data: inv1.inventory_date });
    var est2 = estoque(areaId, { data: inv2.inventory_date });
    if (est1.estimativa === null || est2.estimativa === null) {
      return { incremento_tco2e: 0, conservador: 0, avisos: [(est1.estimativa === null ? est1 : est2).motivo], explicacao: 'Incremento não calculável: falta fator com fonte.' };
    }

    var biomassa = function(e) { return e.componentes.agb_kgC + e.componentes.bgb_kgC; };
    var delta_kgC = biomassa(est2) - biomassa(est1);
    if (delta_kgC < 0) {
      return { incremento_tco2e: 0, conservador: 0, avisos: ['Perda de biomassa detectada: ' + delta_kgC + ' kgC.'], explicacao: 'Incremento negativo retorna zero.' };
    }

    var u = Math.max(est1.incerteza.agb_pct, est2.incerteza.agb_pct);
    var delta_tco2e_kg = CurrencyUtil.divMeioCima(delta_kgC * 44, 12);
    var conservador_kg = CurrencyUtil.divMeioCima(delta_tco2e_kg * Math.round(100 - u), 100);

    return {
      incremento_tco2e: toneladas_(delta_tco2e_kg),
      incremento_tco2e_kg: delta_tco2e_kg,
      conservador: toneladas_(conservador_kg),
      conservador_kg: conservador_kg,
      incerteza_pct: u,
      dias: dias,
      inv1_date: inv1.inventory_date,
      inv2_date: inv2.inventory_date,
      avisos: [],
      explicacao: 'Incremento de biomassa (sem o solo) entre ' + inv1.inventory_date + ' e ' + inv2.inventory_date + ' (' + dias + ' dias): ' +
        br_(delta_tco2e_kg / 1000, 2) + ' tCO₂e; limite inferior (−' + u + '%) ' + br_(conservador_kg / 1000, 3) + ' tCO₂e.'
    };
  }

  /**
   * Validador de escrita para CarbonFactors (CRUD genérico).
   * Regra dura: vigente exige fonte_id e decision_id, também para o ADMIN.
   */
  function validarEscrita(data, antes) {
    if (data.status === 'vigente' && (!data.fonte_id || !data.decision_id)) {
      throw erro('VALIDATION', 'Fator vigente exige fonte_id e decision_id.');
    }
  }

  /**
   * Validador de escrita para CarbonInventories (CRUD genérico). O inventário é evidência do pagamento: nasce só por
   * registrarInventario (equação, incerteza, árvore cortada e hash), e depois só muda de status, por quem não é parte.
   */
  function validarInventarioEscrita(data, antes, user) {
    if (!antes) throw erro('FORBIDDEN', 'Inventário de carbono só se registra por apiCerradoInventarioRegistrar.');
    var area = NativeAreaRepository.getById(antes.area_id);
    CerradoAccessService.exigeVerificadorNaoParte(user, area, 'alterar inventário');
    Object.keys(data || {}).forEach(function(campo) {
      if (campo === 'status' || campo === 'updated_at') return;
      if (String(data[campo] === undefined || data[campo] === null ? '' : data[campo]) !== String(antes[campo] === undefined || antes[campo] === null ? '' : antes[campo])) {
        throw erro('VALIDATION', 'Inventário registrado só muda de status; registre outro inventário para corrigir ' + campo + '.');
      }
    });
  }

  return {
    semearFatores: semearFatores,
    novaVersaoFator: novaVersaoFator,
    registrarInventario: registrarInventario,
    estoque: estoque,
    incremento: incremento,
    inventariosDoIncremento: inventariosDoIncremento,
    socDaAmostra: socDaAmostra,
    validarEscrita: validarEscrita,
    validarInventarioEscrita: validarInventarioEscrita
  };
})();

function componentContract_CarbonService() {
  return {
    file: 'CarbonService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
