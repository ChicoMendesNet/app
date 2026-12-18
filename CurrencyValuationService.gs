/**
 * @file CurrencyValuationService.gs
 * @description Catálogo regenerativo versionado, regras de bônus e o motor de valoração da moeda social HR.
 * @responsibilities Converte quantidade de produto ou serviço em HR com memória de cálculo; abre versão nova de fator ou bônus
 *   (só com decisão de assembleia aprovada); semeia os fatores e bônus do Guia.
 * @integrations CurrencyCatalogRepository, CurrencyBonusRuleRepository, CurrencyDecisionRepository, UnitOfWorkService, ValidationService.
 * @data CurrencyCatalog, CurrencyBonusRules (escrita só aqui).
 * @security Todo cálculo é em inteiros: quantidade em milésimos, fator em centésimos de HR, bônus em pontos percentuais inteiros,
 *   arredondamento meio-para-cima UMA vez no fim. Item sem resultado regenerativo é recusado (princípio central do Guia).
 *   Nunca se altera o valor de uma versão antiga: abre-se outra versão.
 * @extension Item novo entra por decisão tipo "fator"; os itens do Guia sem fator ficam em pendente_decisao até a assembleia fixar.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var CurrencyValuationService = (function() {

  var CATEGORIAS = ['producao_agroflorestal', 'implantacao_saf', 'manejo_recuperacao', 'saneamento_ecologico',
    'reuso_agua', 'manutencao_preventiva', 'educacao_organizacao'];
  var RESULTADOS = ['producao_saf', 'recuperacao', 'reducao_agua_potavel', 'tratamento_aguas', 'saneamento_ecologico'];
  var EVIDENCIAS = ['declaracao', 'foto', 'visita'];
  var DECISAO_FUNDADORA = 'DEC_FUNDADORA';
  var DESDE_SEMPRE = '1970-01-01T00:00:00.000Z';
  var MAX_QUANTIDADE = 1000000;

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  /**
   * Fatores do Guia (Guia.txt, "Como a moeda registra esse valor"). Só estes têm valor: os demais exemplos do Guia
   * não trazem fator e entram em PENDENTES, sem inventar número.
   */
  var FUNDADORES = [
    { code: 'banana_saf', name: 'Banana produzida em SAF', category: 'producao_agroflorestal', unit: 'kg', hr: 0.4,
      outcomes: ['producao_saf'], metric: 'kg_produzidos', per: 1, verify: false, checklist: '' },
    { code: 'mandioca_saf', name: 'Mandioca produzida em SAF', category: 'producao_agroflorestal', unit: 'kg', hr: 0.4,
      outcomes: ['producao_saf'], metric: 'kg_produzidos', per: 1, verify: false, checklist: '' },
    { code: 'manut_filtro_cinza', name: 'Visita de manutenção de filtro de água cinza', category: 'manutencao_preventiva', unit: 'visita', hr: 1.5,
      outcomes: ['tratamento_aguas'], metric: '', per: '', verify: true, checklist: 'reuso_cinza' },
    { code: 'ralo_direcionado', name: 'Instalação de ralo direcionado (lavatório → bananeiras/canteiro, com filtro)', category: 'reuso_agua', unit: 'instalação', hr: 6,
      outcomes: ['tratamento_aguas', 'reducao_agua_potavel'], metric: 'litros_reaproveitados_mes', per: '', verify: true, checklist: 'reuso_cinza' },
    { code: 'agua_chuva_coletiva', name: 'Água de chuva captada e disponibilizada para uso coletivo', category: 'reuso_agua', unit: 'm³', hr: 0.5,
      outcomes: ['reducao_agua_potavel'], metric: 'litros_reaproveitados', per: 1000, verify: true, checklist: '' },
    { code: 'composto', name: 'Composto de resíduos orgânicos tratados', category: 'manejo_recuperacao', unit: 'kg', hr: 0.2,
      outcomes: ['recuperacao'], metric: 'kg_residuos_transformados', per: 1, verify: false, checklist: '' },
    { code: 'oficina_saneamento', name: 'Oficina de saneamento ecológico (por facilitador)', category: 'educacao_organizacao', unit: 'oficina', hr: 3,
      outcomes: ['saneamento_ecologico'], metric: 'horas_formacao', per: 3, verify: false, checklist: '' }
  ];

  /** Exemplos do Guia que ainda não têm fator: ficam pendente_decisao e não podem ser usados em troca. */
  var PENDENTES = [
    ['muda_saf', 'Muda de espécie de SAF', 'producao_agroflorestal', 'muda', 'producao_saf'],
    ['mel_saf', 'Mel de sistema agroflorestal', 'producao_agroflorestal', 'kg', 'producao_saf'],
    ['sementes_saf', 'Sementes de sistema agroflorestal', 'producao_agroflorestal', 'kg', 'producao_saf'],
    ['frutas_saf', 'Frutas de sistema agroflorestal', 'producao_agroflorestal', 'kg', 'producao_saf'],
    ['ervas_folhas_saf', 'Ervas e folhas de sistema agroflorestal', 'producao_agroflorestal', 'kg', 'producao_saf'],
    ['bacia_plantio', 'Cavar bacias de plantio', 'implantacao_saf', 'tarefa', 'producao_saf'],
    ['plantio_arvores', 'Plantar árvores', 'implantacao_saf', 'hora', 'producao_saf'],
    ['cobertura_morta', 'Cobertura morta', 'implantacao_saf', 'tarefa', 'recuperacao'],
    ['cerca_viva', 'Instalar cerca viva', 'implantacao_saf', 'tarefa', 'recuperacao'],
    ['poda_enxertia', 'Poda e enxertia', 'implantacao_saf', 'hora', 'producao_saf'],
    ['biofertilizante', 'Biofertilizante', 'manejo_recuperacao', 'litro', 'recuperacao'],
    ['biochar', 'Biochar', 'manejo_recuperacao', 'kg', 'recuperacao'],
    ['adubo_verde', 'Plantio de adubo verde', 'manejo_recuperacao', 'tarefa', 'recuperacao'],
    ['caixa_gordura', 'Instalação de caixa de gordura', 'saneamento_ecologico', 'instalação', 'tratamento_aguas'],
    ['filtro_areia', 'Instalação de filtro de areia', 'saneamento_ecologico', 'instalação', 'tratamento_aguas'],
    ['banheiro_seco', 'Instalação de banheiro seco', 'saneamento_ecologico', 'instalação', 'saneamento_ecologico'],
    ['divisao_aguas', 'Divisão de águas cinzas e negras', 'saneamento_ecologico', 'instalação', 'tratamento_aguas'],
    ['cisterna', 'Instalação de cisterna', 'reuso_agua', 'instalação', 'reducao_agua_potavel'],
    ['calhas_filtros', 'Instalação de calhas e filtros', 'reuso_agua', 'instalação', 'reducao_agua_potavel'],
    ['vala_infiltracao', 'Vala de infiltração', 'reuso_agua', 'instalação', 'tratamento_aguas'],
    ['irrigacao_subsuperficial', 'Irrigação subsuperficial', 'reuso_agua', 'instalação', 'tratamento_aguas'],
    ['limpeza_filtros', 'Limpeza de filtros', 'manutencao_preventiva', 'visita', 'tratamento_aguas'],
    ['inspecao_tubulacoes', 'Inspeção de tubulações', 'manutencao_preventiva', 'visita', 'tratamento_aguas'],
    ['rotacao_canteiros', 'Rotação de canteiros receptores', 'manutencao_preventiva', 'tarefa', 'tratamento_aguas'],
    ['monitoramento_odor_infiltracao', 'Monitoramento de odor e infiltração', 'manutencao_preventiva', 'visita', 'tratamento_aguas'],
    ['mapeamento_agua', 'Mapeamento comunitário da água', 'educacao_organizacao', 'hora', 'tratamento_aguas'],
    // Serviços entre famílias que mantêm o Cerrado em pé (aprimorar.md, CP-07, item 6). O valor em HR é da assembleia; nunca convertem em R$.
    ['aceiro_manutencao', 'Manutenção de aceiro (faixa limpa que segura o fogo)', 'manejo_recuperacao', 'tarefa', 'recuperacao'],
    ['brigada_voluntaria_hora', 'Hora de brigada voluntária contra incêndio', 'manejo_recuperacao', 'hora', 'recuperacao'],
    ['coleta_sementes_nativas', 'Coleta de sementes de espécies nativas', 'manejo_recuperacao', 'kg', 'recuperacao'],
    ['viveiro_mudas_nativas', 'Muda de espécie nativa produzida em viveiro', 'manejo_recuperacao', 'muda', 'recuperacao']
  ];

  /** Bônus do Guia (Guia.txt, "Fatores de bônus"). */
  var BONUS_FUNDADORES = [
    { code: 'agroecologico', description: 'Produção sem agrotóxicos ou com manejo agroecológico comprovado', pct: 20,
      categorias: ['producao_agroflorestal', 'manejo_recuperacao'], evidencia: 'visita' },
    { code: 'reduz_agua_potavel', description: 'Sistema que reduz o consumo de água potável', pct: 20,
      categorias: ['reuso_agua', 'saneamento_ecologico'], evidencia: 'visita' },
    { code: 'semente_crioula', description: 'Sementes crioulas, variedades locais ou espécies nativas', pct: 15,
      categorias: ['producao_agroflorestal', 'implantacao_saf'], evidencia: 'declaracao' },
    { code: 'embalagem_retornavel', description: 'Embalagem retornável, compostável ou reutilizada', pct: 10,
      categorias: ['producao_agroflorestal'], evidencia: 'foto' },
    { code: 'multi_residencia', description: 'Serviço que beneficia mais de uma residência (vala coletiva, cisterna compartilhada, filtro comunitário)', pct: 10,
      categorias: ['saneamento_ecologico', 'reuso_agua', 'manutencao_preventiva', 'implantacao_saf'], evidencia: 'visita' },
    { code: 'recuperacao_degradada', description: 'Recuperação de área degradada, nascente, mata ciliar ou solo severamente erodido', pct: 25,
      categorias: ['implantacao_saf', 'manejo_recuperacao'], evidencia: 'visita' }
  ];

  var CARTA_FUNDADORA = {
    titulo: 'Carta de princípios da Hora Regenerativa (HR)',
    texto: [
      '1 HR é uma hora de trabalho regenerativo. A HR é uma unidade de conta de crédito mútuo: nasce na troca, ninguém a emite, e a soma de todos os saldos é sempre zero.',
      'Saldo negativo não é dívida em dinheiro: é o compromisso de devolver valor à rede com produção, serviço ou horas regenerativas.',
      'A HR não é dinheiro: não tem lastro, não se converte em reais, não rende juros e não se saca.',
      'Toda atividade lançada precisa produzir alimento em SAF, recuperar solo, água, biodiversidade ou paisagem, reduzir o consumo de água potável, tratar águas com segurança ou ensinar saneamento ecológico.',
      'O reúso só é regenerativo se for seguro: água cinza bruta só vai abaixo da superfície, sem contato com pessoas, animais ou partes comestíveis, e não fica armazenada por mais de 24 horas.',
      'Fatores, bônus, limites e prazos mudam só por decisão de assembleia registrada em ata, e a mudança não vale para trás.'
    ]
  };

  function resultadosValidos_(lista) {
    var itens = CurrencyUtil.lista(lista);
    if (!itens.length) return false;
    return itens.every(function(r) { return RESULTADOS.indexOf(r) !== -1; });
  }

  /** Item sem pelo menos um resultado regenerativo reconhecido é recusado (Guia, "Princípio central"). */
  function assertPrincipio_(codigo, resultados) {
    if (!resultadosValidos_(resultados)) {
      throw erro('VALIDATION', 'O item ' + codigo + ' precisa gerar pelo menos um resultado regenerativo: ' + RESULTADOS.join(', ') + '.');
    }
  }

  /**
   * Nada de madeira no catálogo (L14): árvore nativa fica em pé, corte conta como perda e nenhum item valoriza madeira, lenha,
   * mourão ou tora, nem unidade de volume de madeira. Vale para a carga inicial e para qualquer versão nova.
   */
  var RE_MADEIRA = /madeir|lenha|mour[aã]o|\btora|serraria/i;
  function assertSemMadeira_(item) {
    var texto = [item.code, item.name, item.unit, item.notes].join(' | ');
    if (RE_MADEIRA.test(texto)) {
      throw erro('VALIDATION', 'O item ' + item.code + ' valoriza madeira, lenha ou corte de árvore: o Cerrado fica em pé, e corte é perda, nunca produção.');
    }
  }

  function centiFator_(valor, campo) {
    var n = CurrencyUtil.numero(valor, campo, { required: true, min: 0.01, max: 100000 });
    var c = Math.round(n * 100);
    if (Math.abs(c - n * 100) > 1e-6) throw erro('VALIDATION', campo + ' aceita no máximo duas casas decimais.');
    return c;
  }

  /** Quantidade em milésimos inteiros (no máximo 3 casas decimais). */
  function milesimos_(valor) {
    var n = CurrencyUtil.numero(valor, 'quantidade', { required: true });
    if (!(n > 0)) throw erro('VALIDATION', 'A quantidade deve ser maior que zero.');
    if (n > MAX_QUANTIDADE) throw erro('VALIDATION', 'Quantidade acima do limite aceito.');
    var m = Math.round(n * 1000);
    if (Math.abs(m - n * 1000) > 1e-6) throw erro('VALIDATION', 'A quantidade aceita no máximo três casas decimais.');
    return m;
  }

  function dataMs_(data) {
    if (CurrencyUtil.vazio(data)) return CurrencyConfigService.agora();
    var t = typeof data === 'number' ? data : CurrencyUtil.ms(data);
    if (isNaN(t)) throw erro('VALIDATION', 'Data inválida.');
    return t;
  }

  function cobre_(linha, t) {
    var de = CurrencyUtil.vazio(linha.valid_from) ? 0 : CurrencyUtil.ms(linha.valid_from);
    var ate = CurrencyUtil.vazio(linha.valid_to) ? Infinity : CurrencyUtil.ms(linha.valid_to);
    return t >= de && t < ate;
  }

  function maisNova_(linhas) {
    return linhas.reduce(function(a, l) { return !a || Number(l.version) > Number(a.version) ? l : a; }, null);
  }

  /** Versão do item vigente na data. Pendente de decisão ou inexistente: VALIDATION. */
  function itemVigente(code, t) {
    var linhas = CurrencyCatalogRepository.list({ code: code });
    if (!linhas.length) throw erro('VALIDATION', 'Item inexistente no catálogo: ' + code);
    var validas = linhas.filter(function(l) {
      return (l.status === 'vigente' || l.status === 'substituido') && !CurrencyUtil.vazio(l.hr_per_unit) && cobre_(l, t);
    });
    if (!validas.length) {
      if (linhas.some(function(l) { return l.status === 'pendente_decisao'; }) && !linhas.some(function(l) { return l.status === 'vigente'; })) {
        throw erro('VALIDATION', 'O item "' + code + '" ainda aguarda a assembleia fixar o fator em HR. Não pode ser usado em troca.');
      }
      throw erro('VALIDATION', 'O item "' + code + '" não tem fator vigente nesta data.');
    }
    return maisNova_(validas);
  }

  function regraVigente_(code, t) {
    var linhas = CurrencyBonusRuleRepository.list({ code: code }).filter(function(l) {
      return (l.status === 'vigente' || l.status === 'substituido') && cobre_(l, t);
    });
    if (!linhas.length) throw erro('VALIDATION', 'Bônus inexistente ou fora de vigência: ' + code);
    return maisNova_(linhas);
  }

  function arred3_(n) { return Math.round(n * 1000) / 1000; }

  function frase_(item, q, bonusAplicados, baseCenti, valorCenti, teto) {
    var txt = String(q).replace('.', ',') + ' ' + item.unit + ' × ' + String(item.hr_per_unit).replace('.', ',') + ' HR/' + item.unit + ' = ' + formata_(baseCenti) + ' HR';
    bonusAplicados.forEach(function(b) { txt += '; +' + b.pct + '% ' + b.code; });
    if (bonusAplicados.length) txt += ' = ' + formata_(valorCenti) + ' HR';
    if (teto) txt += ' (bônus limitado ao teto)';
    return txt;
  }

  function formata_(centi) {
    var negativo = centi < 0;
    var c = Math.abs(centi);
    var texto = Math.floor(c / 100) + ',' + ('0' + (c % 100)).slice(-2);
    return (negativo ? '-' : '') + texto;
  }

  /**
   * Valor em HR de uma quantidade de um item, com bônus. Só calcula: não grava nada.
   * @param {{item_code:string, quantity:*, bonus_codes?:(string[]|string), data?:(string|number)}} p
   */
  function calcular(p) {
    var params = p && typeof p === 'object' ? p : {};
    if (CurrencyUtil.vazio(params.item_code)) throw erro('VALIDATION', 'Informe o item do catálogo.');
    var t = dataMs_(params.data);
    var item = itemVigente(String(params.item_code), t);
    var qMilli = milesimos_(params.quantity);
    var fatorCenti = Math.round(Number(item.hr_per_unit) * 100);

    var bonus = [];
    var visita = false;
    CurrencyUtil.lista(params.bonus_codes).forEach(function(codigo) {
      var regra = regraVigente_(codigo, t);
      var categorias = CurrencyUtil.lista(regra.applies_to_categories);
      if (categorias.indexOf(item.category) === -1) {
        throw erro('VALIDATION', 'O bônus "' + codigo + '" não se aplica à categoria deste item (' + item.category + ').');
      }
      bonus.push({ code: codigo, pct: Math.round(Number(regra.bonus_pct)), evidence: regra.evidence_required || 'declaracao', version: Number(regra.version) });
      if (regra.evidence_required === 'visita') visita = true;
    });
    var soma = bonus.reduce(function(s, b) { return s + b.pct; }, 0);
    var teto = CurrencyConfigService.get('TETO_BONUS_PCT');
    var limitado = soma > teto;
    var pct = limitado ? teto : soma;

    // qMilli (1e-3) × fatorCenti (1e-2) = 1e-5 HR; × (100 + pct) = 1e-7 HR; centésimos = 1e-2 HR = 1e5 unidades.
    var baseCenti = CurrencyUtil.divMeioCima(qMilli * fatorCenti, 1000);
    var valorCenti = CurrencyUtil.divMeioCima(qMilli * fatorCenti * (100 + pct), 100000);
    var q = qMilli / 1000;

    var impacto = {};
    if (item.impact_metric && !CurrencyUtil.vazio(item.impact_per_unit)) impacto[item.impact_metric] = arred3_(q * Number(item.impact_per_unit));

    return {
      item_code: item.code, name: item.name, category: item.category, version: Number(item.version),
      catalog_item_id: item.id, quantity: q, unit: item.unit, hr_per_unit: Number(item.hr_per_unit),
      base_hr: CurrencyUtil.hr(baseCenti),
      bonus: bonus.map(function(b) { return { code: b.code, pct: b.pct, evidence: b.evidence }; }),
      bonus_pct: pct, teto_aplicado: limitado,
      value_hr: CurrencyUtil.hr(valorCenti),
      requires_verification: CurrencyUtil.verdade(item.requires_verification) || visita,
      safety_checklist: item.safety_checklist || '',
      impact_metric: item.impact_metric || '',
      impact: impacto,
      explicacao: frase_(item, q, bonus, baseCenti, valorCenti, limitado)
    };
  }

  function catalogo(filtros) {
    var f = filtros && typeof filtros === 'object' ? filtros : {};
    var criterios = {};
    ['category', 'status', 'code'].forEach(function(c) { if (!CurrencyUtil.vazio(f[c])) criterios[c] = f[c]; });
    var t = CurrencyConfigService.agora();
    return CurrencyCatalogRepository.list(criterios).filter(function(l) {
      return f.todas_versoes === true || l.status === 'pendente_decisao' || cobre_(l, t);
    }).map(function(l) {
      return {
        code: l.code, name: l.name, category: l.category, unit: l.unit, hr_per_unit: CurrencyUtil.vazio(l.hr_per_unit) ? '' : Number(l.hr_per_unit),
        regenerative_outcomes: CurrencyUtil.lista(l.regenerative_outcomes), impact_metric: l.impact_metric || '',
        requires_verification: CurrencyUtil.verdade(l.requires_verification), safety_checklist: l.safety_checklist || '',
        version: Number(l.version), valid_from: l.valid_from, valid_to: l.valid_to || '', status: l.status, decision_id: l.decision_id || ''
      };
    });
  }

  function regrasBonus() {
    var t = CurrencyConfigService.agora();
    return CurrencyBonusRuleRepository.list({}).filter(function(l) { return cobre_(l, t); }).map(function(l) {
      return { code: l.code, description: l.description, bonus_pct: Number(l.bonus_pct), applies_to_categories: CurrencyUtil.lista(l.applies_to_categories),
        evidence_required: l.evidence_required, version: Number(l.version), status: l.status };
    });
  }

  /** Carga inicial, idempotente: fatores e bônus do Guia + a decisão fundadora (carta de princípios, aguardando ratificação). */
  function semearCatalogo() {
    var criados = { itens: 0, pendentes: 0, bonus: 0, decisao: 0 };
    if (!CurrencyDecisionRepository.getById(DECISAO_FUNDADORA)) {
      CurrencyDecisionRepository.create({
        id: DECISAO_FUNDADORA, decision_type: 'carta_principios', subject_ref: 'carta', proposal_json: JSON.stringify(CARTA_FUNDADORA),
        status: 'proposta', proposed_by: 'sistema'
      });
      criados.decisao = 1;
    }
    var existentes = {};
    CurrencyCatalogRepository.list({}).forEach(function(l) { existentes[l.code] = true; });
    FUNDADORES.forEach(function(f) {
      if (existentes[f.code]) return;
      assertPrincipio_(f.code, f.outcomes);
      assertSemMadeira_(f);
      CurrencyCatalogRepository.create({
        code: f.code, name: f.name, category: f.category, unit: f.unit, hr_per_unit: f.hr, regenerative_outcomes: f.outcomes.join(','),
        impact_metric: f.metric, impact_per_unit: f.per, requires_verification: f.verify, safety_checklist: f.checklist,
        version: 1, valid_from: DESDE_SEMPRE, valid_to: '', decision_id: DECISAO_FUNDADORA, status: 'vigente',
        notes: 'Fator do Guia, aguardando ratificação da assembleia.'
      });
      criados.itens++;
    });
    PENDENTES.forEach(function(p) {
      if (existentes[p[0]]) return;
      assertPrincipio_(p[0], [p[4]]);
      assertSemMadeira_({ code: p[0], name: p[1], unit: p[3] });
      CurrencyCatalogRepository.create({
        code: p[0], name: p[1], category: p[2], unit: p[3], hr_per_unit: '', regenerative_outcomes: p[4],
        impact_metric: '', impact_per_unit: '', requires_verification: false, safety_checklist: '',
        version: 1, valid_from: '', valid_to: '', decision_id: DECISAO_FUNDADORA, status: 'pendente_decisao',
        notes: 'Exemplo do Guia sem fator definido: a assembleia fixa o valor antes do uso.'
      });
      criados.pendentes++;
    });
    var bonusExistentes = {};
    CurrencyBonusRuleRepository.list({}).forEach(function(l) { bonusExistentes[l.code] = true; });
    BONUS_FUNDADORES.forEach(function(b) {
      if (bonusExistentes[b.code]) return;
      CurrencyBonusRuleRepository.create({
        code: b.code, description: b.description, bonus_pct: b.pct, applies_to_categories: b.categorias.join(','),
        evidence_required: b.evidencia, version: 1, valid_from: DESDE_SEMPRE, valid_to: '', decision_id: DECISAO_FUNDADORA, status: 'vigente'
      });
      criados.bonus++;
    });
    return criados;
  }

  /** Decisão de assembleia que autoriza mexer em fator ou bônus (aprovada ou já aplicada, do tipo e do assunto certos). */
  function assertDecisao_(decisionId, tipo, assunto) {
    var d = decisionId ? CurrencyDecisionRepository.getById(decisionId) : null;
    var proposta = d ? CurrencyUtil.json(d.proposal_json, {}) : {};
    var ok = d && d.decision_type === tipo && (d.status === 'aprovada' || d.status === 'aplicada') &&
      (String(proposta.item_code || proposta.code || d.subject_ref) === String(assunto));
    if (!ok) throw erro('FORBIDDEN', 'Mudança de ' + (tipo === 'fator' ? 'fator' : 'bônus') + ' exige decisão de assembleia aprovada para "' + assunto + '".');
    return d;
  }

  function validFrom_(d, validFromIso) {
    var bruto = validFromIso || d.assembly_date;
    if (CurrencyUtil.vazio(bruto)) return CurrencyUtil.iso(CurrencyConfigService.agora());
    var t = CurrencyUtil.ms(bruto);
    if (isNaN(t)) throw erro('VALIDATION', 'Data de início inválida.');
    return CurrencyUtil.iso(t);
  }

  /**
   * Abre a versão seguinte do item: fecha a vigente (valid_to, substituido) e cria a nova. A linha antiga não muda no resto.
   * Exige decisão tipo "fator" aprovada (inclusive para o ADMIN). Vale a partir de valid_from (data da assembleia), sem retroatividade.
   */
  function novaVersao(code, mudancas, decisionId, validFromIso) {
    var d = assertDecisao_(decisionId, 'fator', code);
    var linhas = CurrencyCatalogRepository.list({ code: code });
    if (!linhas.length) throw erro('VALIDATION', 'Item inexistente no catálogo: ' + code);
    var atual = maisNova_(linhas);
    var m = mudancas && typeof mudancas === 'object' ? mudancas : {};
    var novo = {
      code: code, name: atual.name, category: atual.category, unit: atual.unit, hr_per_unit: atual.hr_per_unit,
      regenerative_outcomes: atual.regenerative_outcomes, impact_metric: atual.impact_metric, impact_per_unit: atual.impact_per_unit,
      requires_verification: atual.requires_verification, safety_checklist: atual.safety_checklist, notes: atual.notes
    };
    ['name', 'unit', 'regenerative_outcomes', 'impact_metric', 'impact_per_unit', 'requires_verification', 'safety_checklist', 'notes'].forEach(function(c) {
      if (m[c] !== undefined) novo[c] = Array.isArray(m[c]) ? m[c].join(',') : m[c];
    });
    if (m.category !== undefined) {
      if (CATEGORIAS.indexOf(m.category) === -1) throw erro('VALIDATION', 'Categoria desconhecida: ' + m.category);
      novo.category = m.category;
    }
    if (m.hr_per_unit !== undefined) novo.hr_per_unit = centiFator_(m.hr_per_unit, 'hr_per_unit') / 100;
    if (CurrencyUtil.vazio(novo.hr_per_unit)) throw erro('VALIDATION', 'Informe o fator em HR por unidade.');
    assertPrincipio_(code, novo.regenerative_outcomes);
    assertSemMadeira_({ code: code, name: novo.name, unit: novo.unit, notes: novo.notes });
    var inicio = validFrom_(d, validFromIso);
    if (atual.status === 'vigente' && !CurrencyUtil.vazio(atual.valid_from) && CurrencyUtil.ms(inicio) < CurrencyUtil.ms(atual.valid_from)) {
      throw erro('VALIDATION', 'A nova versão não pode começar antes da versão atual.');
    }
    return UnitOfWorkService.run(function(uow) {
      if (atual.status === 'vigente') uow.update(CurrencyCatalogRepository, atual.id, { valid_to: inicio, status: 'substituido' });
      return uow.create(CurrencyCatalogRepository, Object.assign(novo, {
        version: Number(atual.version) + 1, valid_from: inicio, valid_to: '', decision_id: decisionId, status: 'vigente'
      }));
    });
  }

  /** Versão nova de um bônus, com a mesma regra (decisão tipo "bonus"). */
  function novaVersaoBonus(code, mudancas, decisionId, validFromIso) {
    var d = assertDecisao_(decisionId, 'bonus', code);
    var linhas = CurrencyBonusRuleRepository.list({ code: code });
    if (!linhas.length) throw erro('VALIDATION', 'Bônus inexistente: ' + code);
    var atual = maisNova_(linhas);
    var m = mudancas && typeof mudancas === 'object' ? mudancas : {};
    var novo = { code: code, description: atual.description, bonus_pct: atual.bonus_pct, applies_to_categories: atual.applies_to_categories, evidence_required: atual.evidence_required };
    if (m.description !== undefined) novo.description = m.description;
    if (m.bonus_pct !== undefined) {
      var pct = CurrencyUtil.numero(m.bonus_pct, 'bonus_pct', { required: true, min: 0, max: 1000, integer: true });
      novo.bonus_pct = pct;
    }
    if (m.applies_to_categories !== undefined) {
      var cats = CurrencyUtil.lista(m.applies_to_categories);
      if (!cats.length || cats.some(function(c) { return CATEGORIAS.indexOf(c) === -1; })) throw erro('VALIDATION', 'Categorias do bônus inválidas.');
      novo.applies_to_categories = cats.join(',');
    }
    if (m.evidence_required !== undefined) {
      if (EVIDENCIAS.indexOf(m.evidence_required) === -1) throw erro('VALIDATION', 'Evidência inválida: ' + m.evidence_required);
      novo.evidence_required = m.evidence_required;
    }
    var inicio = validFrom_(d, validFromIso);
    return UnitOfWorkService.run(function(uow) {
      if (atual.status === 'vigente') uow.update(CurrencyBonusRuleRepository, atual.id, { valid_to: inicio, status: 'substituido' });
      return uow.create(CurrencyBonusRuleRepository, Object.assign(novo, {
        version: Number(atual.version) + 1, valid_from: inicio, valid_to: '', decision_id: decisionId, status: 'vigente'
      }));
    });
  }

  return {
    CATEGORIAS: CATEGORIAS, RESULTADOS: RESULTADOS, EVIDENCIAS: EVIDENCIAS, DECISAO_FUNDADORA: DECISAO_FUNDADORA,
    CARTA_FUNDADORA: CARTA_FUNDADORA, calcular: calcular, catalogo: catalogo, regrasBonus: regrasBonus,
    semearCatalogo: semearCatalogo, novaVersao: novaVersao, novaVersaoBonus: novaVersaoBonus, itemVigente: itemVigente
  };
})();

function componentContract_CurrencyValuationService() {
  return {
    file: 'CurrencyValuationService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
