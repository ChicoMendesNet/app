/**
 * @file SoilQualityIndexService.gs
 * @description IQS (Índice de Qualidade do Solo) operacional: química e visual, para amostra, talhão ou propriedade.
 * @responsibilities Reúne as análises do escopo, calcula a nota dos domínios com dados e devolve o formato usado
 *   por RecommendationService e ReportGeneratorService. Domínios físico e biológico ficam "sem referência" até
 *   existirem faixas de referência validadas: não entram na nota.
 * @integrations SoilSampleRepository, PlotRepository, ChemicalAnalysisRepository, PhysicalAnalysisRepository,
 *   BiologicalAnalysisRepository, VisualAssessmentRepository, SoilReferenceService.
 * @data Análises químicas (pH, MO %, V %, P e K em mg/dm³, Ca, Mg, Al, CTC em cmolc/dm³), avaliações visuais (0 a 100).
 * @security Só leitura. O escopo (amostra, talhão ou propriedade) vem do chamador, que deve ter checado a permissão.
 * @extension Domínio físico e biológico: criar faixas de referência em SoilReferenceService e incluir o domínio em DEFAULT_WEIGHTS.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var SoilQualityIndexService = (function() {

  /** Pesos dos domínios com nota (0 a 100). Físico e biológico entram quando tiverem referência. */
  var DEFAULT_WEIGHTS = {
    chemical: 0.5,
    physical: 0,
    biological: 0,
    visual: 0.5
  };

  /**
   * Conversão do alumínio trocável: 1 cmolc/dm³ de Al³⁺ = 89,9 mg/dm³ de Al (26,98 g/mol ÷ 3 cargas × 10 mmolc).
   * O valor antigo (9) era o de mmolc/dm³ e deixava o alumínio 10 vezes menor (D-10).
   */
  var MG_AL_PER_CMOLC = 89.9;

  /** Colunas de controle que não contam como análise preenchida (D-12, nota de linha vazia). */
  var COLUNAS_DE_CONTROLE = ['id', 'sample_id', 'method', 'unit_system', 'created_at', 'updated_at', 'deleted_at', '_rowNumber'];

  /** Linha de análise com pelo menos um resultado. Linha só com controle (vazia) não conta. */
  function preenchida_(linha) {
    return Object.keys(linha).some(function(campo) {
      var valor = linha[campo];
      return COLUNAS_DE_CONTROLE.indexOf(campo) === -1 && valor !== '' && valor !== null && valor !== undefined;
    });
  }

  var SCORE_BY_CLASS = { 'alto': 100, 'médio': 70, 'baixo': 40 };

  function numero_(valor) {
    if (valor === null || valor === undefined || valor === '') return null;
    var n = Number(String(valor).replace(',', '.'));
    return isFinite(n) ? n : null;
  }

  function mediana_(valores) {
    var v = valores.filter(function(x) { return x !== null; }).sort(function(a, b) { return a - b; });
    if (!v.length) return null;
    var meio = Math.floor(v.length / 2);
    return v.length % 2 ? v[meio] : (v[meio - 1] + v[meio]) / 2;
  }

  function media_(valores) {
    var v = valores.filter(function(x) { return x !== null; });
    if (!v.length) return null;
    return v.reduce(function(s, x) { return s + x; }, 0) / v.length;
  }

  function arredonda_(valor, casas) {
    if (valor === null) return null;
    var f = Math.pow(10, casas || 1);
    return Math.round(valor * f) / f;
  }

  /**
   * Amostras do escopo. Aceita { sample_id }, { plot_id } ou { property_id } (todas as amostras dos talhões da propriedade).
   * Sem escopo, devolve vazio: não há análise de solo para "todo o sistema".
   */
  function escopoDe_(filters) {
    var f = filters || {};
    var amostras = [];
    var talhoes = [];
    if (f.sample_id) {
      var amostra = SoilSampleRepository.getById(f.sample_id);
      if (amostra) amostras = [amostra];
    } else if (f.plot_id) {
      talhoes = [f.plot_id];
      amostras = SoilSampleRepository.list({ plot_id: f.plot_id });
    } else if (f.property_id) {
      talhoes = PlotRepository.list({ property_id: f.property_id }).map(function(p) { return p.id; });
      if (talhoes.length) amostras = SoilSampleRepository.list({ plot_id: { in: talhoes } });
    }
    if (!talhoes.length) {
      talhoes = amostras.map(function(s) { return s.plot_id; }).filter(function(id, i, lista) { return id && lista.indexOf(id) === i; });
    }
    return {
      amostras: amostras,
      sampleIds: amostras.map(function(s) { return s.id; }),
      plotIds: talhoes
    };
  }

  /** Mediana de cada indicador químico no escopo e nota da química (0 a 100) pelos três indicadores de referência. */
  function quimica_(sampleIds) {
    var indicadores = { ph: [], organic_matter: [], base_saturation: [], p: [], k: [], ca: [], mg: [], al: [], ctc: [], m: [] };
    var metodosP = [];
    if (sampleIds.length) {
      ChemicalAnalysisRepository.list({ sample_id: { in: sampleIds } }).forEach(function(a) {
        // Extrator de cada análise com P medido: a tabela de P depende dele (Mehlich-1 ou resina).
        var extrator = String(a.method || '').trim();
        if (numero_(a.p) !== null && extrator && metodosP.indexOf(extrator) === -1) metodosP.push(extrator);
        Object.keys(indicadores).forEach(function(campo) {
          if (campo === 'm') return;
          indicadores[campo].push(numero_(a[campo]));
        });
        // m% (saturação por alumínio) é calculada por análise, não lida da planilha.
        indicadores.m.push(SoilReferenceService.derivados(a).m_pct);
      });
    }
    var med = {};
    Object.keys(indicadores).forEach(function(campo) { med[campo] = mediana_(indicadores[campo]); });

    var notas = [];
    [['pH', 'ph'], ['organic_matter', 'organic_matter'], ['base_saturation', 'base_saturation']].forEach(function(par) {
      var valor = med[par[1]];
      if (valor === null) return;
      notas.push(SCORE_BY_CLASS[SoilReferenceService.classifyValue(par[0], valor)] || SCORE_BY_CLASS.baixo);
    });

    var indicators = {
      pH: arredonda_(med.ph, 2),
      organic_matter_percent: arredonda_(med.organic_matter, 2),
      base_saturation_percent: arredonda_(med.base_saturation, 1),
      phosphorus_available_ppm: arredonda_(med.p, 1),
      potassium_exchangeable_ppm: arredonda_(med.k, 1),
      aluminum_exchangeable_ppm: med.al === null ? null : arredonda_(med.al * MG_AL_PER_CMOLC, 1),
      aluminum_saturation_percent: arredonda_(med.m, 1),
      calcium_exchangeable_cmolc: arredonda_(med.ca, 2),
      magnesium_exchangeable_cmolc: arredonda_(med.mg, 2),
      cec_cmolc: arredonda_(med.ctc, 2)
    };
    return {
      score: notas.length ? arredonda_(media_(notas), 1) : null,
      indicators: indicators,
      p_metodo: metodosP.length === 0 ? null : metodosP.length === 1 ? metodosP[0] : 'vários extratores (' + metodosP.join(', ') + ')',
      status: notas.length ? 'calculado' : 'sem_dados'
    };
  }

  /** Média, por talhão, da avaliação visual mais recente (0 a 100). Zero é nota válida. */
  function visual_(plotIds) {
    if (!plotIds.length) return { score: null, status: 'sem_dados' };
    var avaliacoes = VisualAssessmentRepository.list({ plot_id: { in: plotIds } });
    var porTalhao = {};
    avaliacoes.forEach(function(a) {
      var nota = numero_(a.visual_index);
      if (nota === null) return;
      var quando = new Date(a.assessment_date).getTime() || 0;
      var atual = porTalhao[a.plot_id];
      if (!atual || quando >= atual.quando) porTalhao[a.plot_id] = { quando: quando, nota: nota };
    });
    var notas = Object.keys(porTalhao).map(function(id) { return porTalhao[id].nota; });
    if (notas.length) return { score: arredonda_(media_(notas), 1), status: 'calculado' };
    // Avaliação registrada mas ainda não calculada: pendente, e fora da nota (D-11).
    return { score: null, status: avaliacoes.length ? 'pendente' : 'sem_dados' };
  }

  /**
   * Pesos por domínio: cada um número finito e não negativo, e soma positiva (T3.12).
   * Devolve uma cópia numérica; não altera o objeto recebido.
   */
  function pesosValidos_(pesos) {
    var copia = {};
    var total = 0;
    Object.keys(pesos).forEach(function(dominio) {
      var valor = pesos[dominio];
      var n = typeof valor === 'string' && valor.trim() !== '' ? Number(valor) : valor;
      if (typeof n !== 'number' || !isFinite(n) || n < 0) {
        var invalido = new Error('Peso inválido para ' + dominio + ': ' + valor);
        invalido.code = 'VALIDATION';
        throw invalido;
      }
      copia[dominio] = n;
      total += n;
    });
    if (!(total > 0)) {
      var zero = new Error('Os pesos dos domínios devem somar mais que zero.');
      zero.code = 'VALIDATION';
      throw zero;
    }
    return copia;
  }

  /** Classificação qualitativa do IQS. Sem nota, não há classe (não é "crítico"). */
  function classifica_(iqs) {
    if (iqs === null) return 'sem_dados';
    if (iqs < 40) return 'crítico';
    if (iqs < 60) return 'baixo';
    if (iqs < 75) return 'médio';
    return 'bom';
  }

  /**
   * Limitantes críticos que impedem uma leitura "boa" mesmo com índice alto (prompts.md §7.3): acidez extrema e
   * saturação por alumínio acima de 30%. Compactação não entra: depende de dado físico que ainda não tem referência.
   */
  function limitantes_(ind) {
    var lista = [];
    if (ind.pH !== null && ind.pH < 4.5) lista.push('acidez extrema (pH abaixo de 4,5)');
    if (ind.aluminum_saturation_percent !== null && ind.aluminum_saturation_percent > 30) lista.push('alumínio tóxico (m% acima de 30)');
    return lista;
  }

  /** Nunca "solo de boa qualidade" enquanto houver limitante crítico: a nota verde seria falsa certeza (P6). */
  function interpretaComLimitante_(iqs, limitantes) {
    if (iqs !== null && iqs >= 75 && limitantes.length) {
      return '🟡 Índice alto, mas com limitante crítico: ' + limitantes.join('; ') + '. Não tratar o solo como bom até corrigir.';
    }
    return interpreta_(iqs);
  }

  function interpreta_(iqs) {
    if (iqs === null) return 'Sem análises de solo no escopo: registre amostras e análises químicas para calcular o IQS.';
    if (iqs < 40) return '🔴 Solo em situação crítica — requer intervenção urgente.';
    if (iqs < 60) return '🟠 Qualidade do solo baixa — implementar práticas de recuperação.';
    if (iqs < 75) return '🟡 Qualidade do solo em desenvolvimento — manter manejo adequado.';
    return '🟢 Solo de boa qualidade — manter práticas atuais e monitorar regularmente.';
  }

  function recomenda_(iqs, notas) {
    if (iqs === null) return 'Registre análises de solo para gerar recomendações.';
    var acoes = [];
    if (notas.chemical !== null && notas.chemical < 60) {
      acoes.push('✓ Melhorar química: aplicar corretivos conforme análise (calcário, P, K).');
    }
    if (notas.visual !== null && notas.visual < 60) {
      acoes.push('✓ Melhorar visual: implementar cobertura vegetal, sistema agroflorestal.');
    }
    return acoes.length ? acoes.join(' ') : 'Manter as práticas atuais de manejo.';
  }

  /**
   * IQS do escopo. Aceita { sample_id }, { plot_id } ou { property_id }.
   * Devolve iqs e integrated_index na escala 0 a 100 (null sem dados), a classe, as notas dos domínios,
   * o estado de cada domínio e chemical_indicators (valores medianos, nomes usados pelas recomendações).
   * @param {Object} filters
   * @param {Object} [customWeights] pesos por domínio; o padrão é DEFAULT_WEIGHTS.
   */
  function integratedIndex(filters, customWeights) {
    var escopo = escopoDe_(filters);
    var weights = pesosValidos_(customWeights || DEFAULT_WEIGHTS);
    var chem = quimica_(escopo.sampleIds);
    var vis = visual_(escopo.plotIds);

    // Só entra na média o domínio que tem nota E peso positivo (D-13: o rótulo diz quais realmente pontuam).
    var notas = { chemical: chem.score, visual: vis.score };
    var soma = 0;
    var peso = 0;
    var pontuados = [];
    ['chemical', 'visual'].forEach(function(dominio) {
      if (notas[dominio] === null || !(weights[dominio] > 0)) return;
      soma += notas[dominio] * weights[dominio];
      peso += weights[dominio];
      pontuados.push(dominio);
    });
    var iqs = peso > 0 ? arredonda_(soma / peso, 1) : null;
    // Rótulo honesto: enquanto físico e biológico não pontuam, o índice é químico-visual, e não integrado.
    var rotulo = pontuados.every(function(d) { return d === 'chemical' || d === 'visual'; })
      ? 'IQS (Químico-Visual)' : 'IQS (Integrado)';

    var fisicas = escopo.sampleIds.length ? PhysicalAnalysisRepository.list({ sample_id: { in: escopo.sampleIds } }).filter(preenchida_).length : 0;
    var biologicas = escopo.sampleIds.length ? BiologicalAnalysisRepository.list({ sample_id: { in: escopo.sampleIds } }).filter(preenchida_).length : 0;
    var argilas = escopo.sampleIds.length ? PhysicalAnalysisRepository.list({ sample_id: { in: escopo.sampleIds } }).map(function(f) { return numero_(f.clay_pct); }) : [];
    var argila = mediana_(argilas);
    // Fósforo interpretado pela classe textural (D-08): sem argila, a classe fica "sem_referencia_textural".
    chem.indicators.clay_pct = arredonda_(argila, 1);
    var refP = SoilReferenceService.interpretaP(chem.indicators.phosphorus_available_ppm, argila, { metodo: chem.p_metodo });
    chem.indicators.phosphorus_class = refP.classe;
    chem.indicators.phosphorus_ref_status = refP.status_referencia;
    chem.indicators.phosphorus_extrator = refP.extrator;
    chem.indicators.phosphorus_ref_avisos = refP.avisos;

    var limitantes = limitantes_(chem.indicators);
    // Índice agregado sem física ou biologia é provisório, e a tela diz isso (P6, T6.02).
    var avisoProvisorio = escopo.sampleIds.length && (fisicas === 0 || biologicas === 0)
      ? 'Amostra com dados físicos/biológicos pendentes — índice agregado provisório' : null;

    var semAnalise = 'Indicador não analisado nesta amostra — sem referência aplicável';
    var comAnalise = 'Análise presente, sem faixa de referência validada: não entra na nota.';

    return {
      escopo: { sample_count: escopo.sampleIds.length, plot_count: escopo.plotIds.length },
      iqs: iqs,
      integrated_index: iqs,
      rotulo: rotulo,
      dominios_pontuados: pontuados,
      classification: classifica_(iqs),
      interpretation: interpretaComLimitante_(iqs, limitantes),
      limitantes: limitantes,
      alerta_limitante: limitantes.length > 0,
      aviso_provisorio: avisoProvisorio,
      recommendation: recomenda_(iqs, notas),
      domainScores: notas,
      weights: weights,
      dominios: {
        chemical: { status: chem.status },
        visual: { status: vis.status },
        physical: { status: fisicas ? 'sem_referencia' : 'sem_dados', analises: fisicas, mensagem: fisicas ? comAnalise : semAnalise },
        biological: { status: biologicas ? 'sem_referencia' : 'sem_dados', analises: biologicas, mensagem: biologicas ? comAnalise : semAnalise }
      },
      chemical_indicators: chem.indicators
    };
  }

  return { integratedIndex: integratedIndex, escopoDe: escopoDe_, classifica: classifica_ };
})();

function componentContract_SoilQualityIndexService() {
  return {
    file: 'SoilQualityIndexService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway (somente leitura)'
  };
}
