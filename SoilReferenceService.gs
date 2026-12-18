/**
 * @file SoilReferenceService.gs
 * @description Interpretação química do solo para o Cerrado: classes de referência, fósforo por classe textural,
 *   derivados do complexo sortivo (S, T, t, V%, m%) e parecer por contexto de uso (conservação/SAF ou lavoura anual).
 * @responsibilities Classifica sem lacunas (limite inferior inclusivo), trata vazio como ausente e zero como valor
 *   medido, separa "abaixo do limite de quantificação" de ausente. Só calcula; não grava nada.
 * @data Unidades em SchemaService (SCHEMA_UNITS): P e K em mg/dm³; Ca, Mg, Al, H+Al, CTC em cmolc/dm³; MO e V% em %.
 * @security Referências de literatura do Cerrado (Embrapa Cerrados). A tabela de fósforo é PROVISÓRIA: ver TABELA_P.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */

var SoilReferenceService = (function() {

  /** 1 cmolc/dm³ de K⁺ = 391 mg/dm³ de K. Converte o potássio de mg/dm³ para cmolc/dm³ (D-09). */
  var MG_K_POR_CMOLC = 391;

  /**
   * Cortes das classes: valor ≤ limites[0] → 'baixo'; ≤ limites[1] → 'médio'; senão 'alto'.
   * Um corte único por fronteira: todo valor cai em uma classe, sem faixa perdida entre dois intervalos (D-06).
   * Os cortes são os de sempre (V% 70 continua 'médio'): só a conversão do texto mudou.
   */
  var LIMITES = {
    pH: [5.4, 6.2],
    organic_matter: [1.5, 2.5],
    base_saturation: [40, 70],
    ctc: [4, 8],
    ca: [1.5, 3.0],
    mg: [0.5, 1.0],
    al: [0.3, 1.0]
  };

  /**
   * Fósforo disponível (mg/dm³, camada de 0 a 20 cm, culturas anuais em geral no Cerrado).
   * Fonte conferida: SOUSA, D. M. G. de; NUNES, R. de S.; REIN, T. A.; SANTOS JÚNIOR, J. de D. G. dos. Manejo da adubação
   * fosfatada para culturas anuais no Cerrado. Planaltina, DF: Embrapa Cerrados, 2016. (Circular Técnica, 33), Tabela 1,
   * p. 2, que adapta Sousa et al. (2004). Handle: infoteca.cnptia.embrapa.br/infoteca/bitstream/doc/1061419/1/CT33.pdf.
   * Seis classes: muito baixa, baixa, média, adequada, alta e muito alta. Cada linha traz os 5 limites SUPERIORES
   * INCLUSIVOS das cinco primeiras classes; acima do último limite a classe é "muito alto".
   * Intervalos (P em mg/dm³): [0, L1], (L1, L2], (L2, L3], (L3, L4], (L4, L5], (L5, ∞).
   * Argila (%), semiaberta pela direita: [0, 15], (15, 35], (35, 60], (60, 100]. A fonte rotula as faixas como
   * "≤15%", "16% a 35%", "36% a 60%" e ">60%" (inteiros); aqui a argila é contínua, e 15,5% cai em "16% a 35%".
   * Mehlich-1 e resina são sistemas separados: a resina não depende da argila e tem tabela própria (resina).
   * status: 'validada' só enquanto a tabela bate com a fonte acima. Qualquer outro valor faz a interpretação sair com
   * aviso de referência provisória e rebaixa a recomendação de fosfatagem (RecommendationService).
   */
  var TABELA_P = {
    status: 'validada',
    fonte_id: 'EMBRAPA_CT33_2016',
    referencia: 'Sousa et al., Embrapa Cerrados, Circular Técnica 33 (2016), Tabela 1, p. 2 (adaptada de Sousa et al., 2004)',
    extrator: 'Mehlich-1',
    unidade: 'mg/dm³',
    profundidade_cm: [0, 20],
    cultivo: 'culturas anuais em geral (Cerrado)',
    ressalvas: [
      'Conferida na Circular Técnica 33 (2016), que adapta o livro de 2004; o capítulo original de 2004 não foi consultado diretamente.',
      'O limite de "muito alta" para argila > 60% aparece impresso como "6-1-9,0" na Tabela 1 e foi lido como 6,1–9,0 (a linha seguinte confirma >9,0).'
    ],
    classes: [
      { argila_ate: 15, limites: [6.0, 12.0, 18.0, 25.0, 40.0] },
      { argila_ate: 35, limites: [5.0, 10.0, 15.0, 20.0, 35.0] },
      { argila_ate: 60, limites: [3.0, 5.0, 8.0, 12.0, 18.0] },
      { argila_ate: Infinity, limites: [2.0, 3.0, 4.0, 6.0, 9.0] }
    ],
    resina: { extrator: 'Resina trocadora de íons', limites: [5.0, 8.0, 14.0, 20.0, 35.0] }
  };
  var CLASSES_P = ['muito baixo', 'baixo', 'médio', 'adequado', 'alto', 'muito alto'];

  /** Contextos de uso aceitos. 'saf' é lido com o mesmo critério ecológico de 'conservacao'. */
  var CONTEXTOS = ['conservacao', 'saf', 'lavoura_anual'];

  function invalido_(mensagem) {
    var erro = new Error(mensagem);
    erro.code = 'VALIDATION';
    return erro;
  }

  function arredonda_(valor, casas) {
    if (valor === null) return null;
    var f = Math.pow(10, casas);
    return Math.round(valor * f) / f;
  }

  /**
   * Número de um valor de laboratório. Aceita 5,9 / 5.9 / ' 6,1 ' / 1.234,5 (pt-BR e en).
   * Vazio, texto ('n/d', '—') e marcações de limite ('<0,1') viram null: nunca zero.
   */
  function numero_(valor) {
    if (valor === null || valor === undefined) return null;
    if (typeof valor === 'number') return isFinite(valor) ? valor : null;
    var texto = String(valor).trim();
    if (texto === '' || /^[<>]/.test(texto)) return null;
    if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(texto)) texto = texto.replace(/\./g, '');
    texto = texto.replace(',', '.');
    return /^-?\d+(\.\d+)?$/.test(texto) ? Number(texto) : null;
  }

  /**
   * Leitura com marcação de limite de quantificação: '<0,1' não é zero nem ausente, e fica marcado (T2.13).
   * @returns {{valor: number|null, abaixo_lq: boolean, lq: number|null}}
   */
  function leitura(valor) {
    var texto = valor === null || valor === undefined ? '' : String(valor).trim();
    var abaixo = /^<\s*/.test(texto);
    var n = numero_(abaixo ? texto.replace(/^<\s*/, '') : valor);
    return { valor: abaixo ? null : n, abaixo_lq: abaixo, lq: abaixo ? n : null };
  }

  /** Classe de um parâmetro numérico. Valor ausente ou não numérico devolve null (nunca 'alto'). */
  function classifyValue(parameter, value) {
    if (!LIMITES[parameter]) return 'desconhecido';
    var n = numero_(value);
    if (n === null) return null;
    if (n <= LIMITES[parameter][0]) return 'baixo';
    if (n <= LIMITES[parameter][1]) return 'médio';
    return 'alto';
  }

  /**
   * Classe do fósforo disponível pela classe textural (argila em %). Sem argila, devolve 'sem_referencia_textural':
   * não há classe padrão silenciosa (D-08). Sem P, devolve null.
   */
  function classifyP(p, argila) {
    return interpretaP(p, argila).classe;
  }

  /** Extrator declarado → 'mehlich1', 'resina', 'outro' ou null (não informado). */
  function extrator_(metodo) {
    var t = String(metodo === null || metodo === undefined ? '' : metodo).trim().toLowerCase();
    if (t === '') return null;
    if (/mehlich/.test(t)) return 'mehlich1';
    if (/resin/.test(t)) return 'resina';
    return 'outro';
  }

  function classePorLimites_(valor, limites) {
    var indice = limites.findIndex(function(limite) { return valor <= limite; });
    return indice === -1 ? CLASSES_P[CLASSES_P.length - 1] : CLASSES_P[indice];
  }

  /**
   * Interpretação do fósforo com o contexto que a torna legível: classe, status da referência, extrator, unidade,
   * profundidade, fonte e avisos. opcoes: { metodo, profundidade_de_cm, profundidade_ate_cm }.
   * classe: null (sem P medido, ou P negativo/não numérico), 'sem_referencia_textural' (Mehlich-1 sem argila),
   * 'sem_referencia_extrator' (extrator sem tabela) ou uma das seis classes. P = 0 é medido e dá "muito baixo".
   */
  function interpretaP(p, argila, opcoes) {
    var o = opcoes || {};
    var metodo = extrator_(o.metodo);
    var avisos = [];
    var saida = {
      classe: null,
      status_referencia: TABELA_P.status,
      fonte_id: TABELA_P.fonte_id,
      extrator: metodo === 'resina' ? TABELA_P.resina.extrator : metodo === null ? TABELA_P.extrator + ' (assumido: extrator não informado)' : TABELA_P.extrator,
      unidade: TABELA_P.unidade,
      profundidade_cm: TABELA_P.profundidade_cm.slice(),
      avisos: avisos
    };
    var valor = numero_(p);
    if (valor === null) return saida;
    if (valor < 0) {
      avisos.push('Fósforo negativo (' + valor + ') é inválido: sem classe.');
      return saida;
    }
    if (TABELA_P.status !== 'validada') {
      avisos.push('Referência de fósforo provisória (não confirmada na fonte): usar só como demonstração, não como recomendação.');
    }
    if (metodo === null) avisos.push('Extrator de P não informado: interpretado como Mehlich-1.');
    var de = numero_(o.profundidade_de_cm);
    var ate = numero_(o.profundidade_ate_cm);
    if ((ate !== null && ate > TABELA_P.profundidade_cm[1]) || (de !== null && de >= TABELA_P.profundidade_cm[1])) {
      avisos.push('A tabela vale para a camada de 0 a 20 cm; esta amostra é de ' + (de === null ? '?' : de) + ' a ' + (ate === null ? '?' : ate) + ' cm.');
    }
    if (metodo === 'outro') {
      saida.classe = 'sem_referencia_extrator';
      saida.extrator = String(o.metodo).trim();
      avisos.push('Sem tabela para o extrator "' + String(o.metodo).trim() + '": só Mehlich-1 e resina têm referência.');
      return saida;
    }
    if (metodo === 'resina') {
      saida.classe = classePorLimites_(valor, TABELA_P.resina.limites);
      return saida;
    }
    var teor = numero_(argila);
    if (teor === null) {
      saida.classe = 'sem_referencia_textural';
      return saida;
    }
    var linha = TABELA_P.classes.find(function(c) { return teor <= c.argila_ate; });
    saida.classe = classePorLimites_(valor, linha.limites);
    return saida;
  }

  /**
   * Derivados do complexo sortivo (cmolc/dm³, exceto V% e m%):
   * S = Ca + Mg + K; T = S + (H+Al) (CTC a pH 7,0); t = S + Al (CTC efetiva); V% = 100·S/T; m% = 100·Al/t.
   * Qualquer dado faltante deixa o derivado nulo. Al = 0 é válido (m% = 0).
   */
  function derivados(analise) {
    var a = analise || {};
    var ca = numero_(a.ca);
    var mg = numero_(a.mg);
    var kMg = numero_(a.k);
    var al = numero_(a.al);
    var hal = numero_(a.h_al);
    var k = kMg === null ? null : kMg / MG_K_POR_CMOLC;
    var s = (ca === null || mg === null || k === null) ? null : ca + mg + k;
    var t = (s === null || al === null) ? null : s + al;
    var T = (s === null || hal === null) ? null : s + hal;
    return {
      S: s === null ? null : arredonda_(s, 3),
      T: T === null ? null : arredonda_(T, 3),
      t: t === null ? null : arredonda_(t, 3),
      V_pct: T !== null && T > 0 ? arredonda_(100 * s / T, 1) : null,
      m_pct: t !== null && t > 0 ? arredonda_(100 * al / t, 1) : null
    };
  }

  /** Classe ou 'nao_analisado' quando o valor não existe (diferente de zero medido, que classifica normalmente). */
  function classeOuNaoAnalisado_(parametro, valor) {
    var classe = classifyValue(parametro, valor);
    return classe === null ? 'nao_analisado' : classe;
  }

  /** Textos de leitura para conservação e SAF (sem linguagem de correção de lavoura). */
  function leituraConservacao_(ph, v, m, mo) {
    var textos = [];
    if ((ph !== null && ph < 5.5) || (v !== null && v < 40)) {
      textos.push('Acidez e baixa saturação por bases são condição natural esperada para o cerrado nativo; acompanhar a tendência ao longo do tempo.');
    }
    if (m !== null && m > 30) {
      textos.push('Alumínio trocável alto: espécies nativas do Cerrado toleram; evitar cultivos sensíveis ao alumínio sem análise de manejo.');
    }
    if (mo !== null && mo < 1.5) {
      textos.push('Matéria orgânica baixa: favorecer cobertura morta e serrapilheira para recuperar o solo.');
    }
    return textos.length ? textos : ['Indicadores compatíveis com conservação e sistemas agroflorestais.'];
  }

  /** Textos de leitura para lavoura anual exigente (calagem para V% 50–60%). */
  function leituraLavoura_(ph, v, m, mo, fosforo) {
    var textos = [];
    if ((ph !== null && ph < 6.0) || (v !== null && v < 50)) {
      textos.push('Correção indicada (calagem) para V% alvo de 50–60% e pH de 6,0–6,5.');
    }
    if (m !== null && m > 30) {
      textos.push('Alumínio tóxico (m% acima de 30%): corrigir com calagem antes da implantação da cultura.');
    }
    if (mo !== null && mo < 1.5) {
      textos.push('Matéria orgânica baixa: adubação verde e compostagem antes da lavoura.');
    }
    if (fosforo === 'muito baixo' || fosforo === 'baixo') {
      textos.push('Fósforo ' + fosforo + ' para a classe textural: aplicar fosfatagem conforme a recomendação de adubação.');
    }
    return textos.length ? textos : ['Sem restrições de fertilidade para culturas anuais nos indicadores analisados.'];
  }

  /**
   * Interpretação química. Sem contexto, devolve as duas leituras rotuladas (conservação e lavoura) e não dá parecer
   * único, para que um cerrado nativo não receba recomendação de lavoura por padrão (D-07).
   * @param {Object} analise linha de ChemicalAnalyses (com h_al, se houver)
   * @param {{contexto?: 'conservacao'|'saf'|'lavoura_anual', argila_pct?: number}} [opcoes]
   */
  function interpretChemical(analise, opcoes) {
    var a = analise || {};
    var opts = opcoes || {};
    var contexto = opts.contexto || null;
    if (contexto && CONTEXTOS.indexOf(contexto) === -1) {
      throw invalido_('Contexto de uso desconhecido: ' + contexto + '. Use conservacao, saf ou lavoura_anual.');
    }

    var ph = numero_(a.ph);
    var mo = numero_(a.organic_matter);
    var v = numero_(a.base_saturation);
    var ctc = numero_(a.ctc);
    var al = numero_(a.al);
    var d = derivados(a);
    var m = d.m_pct;
    var fosforoRef = interpretaP(a.p, opts.argila_pct, { metodo: a.method, profundidade_de_cm: opts.profundidade_de_cm, profundidade_ate_cm: opts.profundidade_ate_cm });
    var fosforo = fosforoRef.classe;

    var avisos = fosforoRef.avisos.slice();
    if (v !== null && d.V_pct !== null && Math.abs(v - d.V_pct) > 2) {
      avisos.push('V% informado (' + v + '%) diverge do calculado (' + d.V_pct + '%) em mais de 2 pontos: conferir o laudo.');
    }
    var carbono = numero_(a.organic_carbon);
    if (mo !== null && carbono !== null && mo > 0 && Math.abs(mo - 1.724 * carbono) / mo > 0.10) {
      avisos.push('Matéria orgânica (' + mo + '%) e carbono orgânico (' + carbono + '%) não batem com MO ≈ 1,724 × C: conferir o laudo.');
    }

    var leituras = {
      conservacao: leituraConservacao_(ph, v, m, mo),
      lavoura_anual: leituraLavoura_(ph, v, m, mo, fosforo)
    };
    var issues = contexto === null ? []
      : contexto === 'lavoura_anual' ? leituras.lavoura_anual : leituras.conservacao;
    var resumo = contexto === null
      ? 'Informe o uso do solo (conservação/SAF ou lavoura anual) para o parecer; as duas leituras estão em leituras.'
      : (issues.length ? issues.join(' ') : 'Sem ações pendentes para este contexto.');

    return {
      contexto: contexto,
      ph_class: classeOuNaoAnalisado_('pH', ph),
      mos_class: classeOuNaoAnalisado_('organic_matter', mo),
      v_pct_class: classeOuNaoAnalisado_('base_saturation', v),
      ctc_class: classeOuNaoAnalisado_('ctc', ctc),
      al_class: classeOuNaoAnalisado_('al', al),
      p_class: fosforo === null ? 'nao_analisado' : fosforo,
      p_referencia: { status: fosforoRef.status_referencia, extrator: fosforoRef.extrator, unidade: fosforoRef.unidade, profundidade_cm: fosforoRef.profundidade_cm, fonte_id: fosforoRef.fonte_id },
      v_pct_calculado: d.V_pct,
      m_pct: m,
      soma_bases_cmolc: d.S,
      cec_efetiva_cmolc: d.t,
      cec_ph7_cmolc: d.T,
      leituras: leituras,
      issues: issues,
      avisos: avisos,
      summary: resumo
    };
  }

  return {
    classifyValue: classifyValue,
    classifyP: classifyP,
    interpretaP: interpretaP,
    CLASSES_P: CLASSES_P,
    leitura: leitura,
    derivados: derivados,
    interpretChemical: interpretChemical,
    numero: numero_,
    LIMITES: LIMITES,
    TABELA_P: TABELA_P,
    MG_K_POR_CMOLC: MG_K_POR_CMOLC
  };
})();

function componentContract_SoilReferenceService() {
  return { file: 'SoilReferenceService.gs', status: 'active', rootOnly: true, persistence: 'none' };
}
