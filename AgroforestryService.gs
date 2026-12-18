/**
 * @file AgroforestryService.gs
 * @description Regras de negócio para sistemas agroflorestais e arranjos de sombra.
 * @responsibilities Sugere arranjo, espécies (com origem e risco de invasão), faixa de sombra e a explicação em 4 blocos
 *   (por que, o que sustenta, o que pode mudar, como acompanhar). Não grava nada.
 * @integrations AgroforestryRepository, SpeciesRepository, ManagementPracticeRepository.
 * @data SAF, espécies, culturas, percentagem de sombra e manejo.
 * @security Registra recomendações como decisões, não como alterações silenciosas.
 * @extension Adicionar cenários de desenho do SAF e custo-benefício.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var AgroforestryService = (function() {

  /**
   * Origem e risco de invasão das espécies sugeridas (D-14). 'nativa' = do Cerrado ou do Brasil; 'exotica' = introduzida.
   * O risco é uma classificação a validar com o técnico local; não é dado de levantamento.
   */
  var ESPECIES = {
    'Café': { origem: 'exotica', risco_invasao: 'baixo' },
    'Banana': { origem: 'exotica', risco_invasao: 'baixo' },
    'Mandioca': { origem: 'nativa', risco_invasao: 'baixo' },
    'Gliricídia': { origem: 'exotica', risco_invasao: 'moderado' },
    'Leucena': { origem: 'exotica', risco_invasao: 'alto' },
    'Pequi': { origem: 'nativa', risco_invasao: 'baixo' },
    'Baru': { origem: 'nativa', risco_invasao: 'baixo' },
    'Mangaba': { origem: 'nativa', risco_invasao: 'baixo' },
    'Cagaita': { origem: 'nativa', risco_invasao: 'baixo' },
    'Jatobá': { origem: 'nativa', risco_invasao: 'baixo' },
    'Ipê Amarelo': { origem: 'nativa', risco_invasao: 'baixo' },
    'Ipê Roxo': { origem: 'nativa', risco_invasao: 'baixo' },
    'Copaíba': { origem: 'nativa', risco_invasao: 'baixo' },
    'Crotalária': { origem: 'exotica', risco_invasao: 'baixo' },
    'Feijão de Porco': { origem: 'exotica', risco_invasao: 'moderado' },
    'Aroeira': { origem: 'nativa', risco_invasao: 'baixo' },
    'Angico': { origem: 'nativa', risco_invasao: 'baixo' },
    'Buriti': { origem: 'nativa', risco_invasao: 'baixo' }
  };

  /** Classes de IQS aceitas como resumo do solo (entrada estruturada, D-15). */
  var CLASSES_SOLO = ['crítico', 'baixo', 'médio', 'bom', 'sem_dados'];

  /**
   * Arranjo, espécies, faixa de sombra e racional por objetivo. A faixa de sombra não é fixa: depende do estrato,
   * da fase e da espécie principal (alvo_sombra.depende_de), e por isso é um intervalo.
   */
  var OBJETIVOS = {
    'renda_rápida': {
      arranjo: 'Agrossilvicultural (árvores + cultivos anuais)',
      especies: ['Café', 'Banana', 'Mandioca', 'Gliricídia', 'Leucena'],
      sombra: [30, 50],
      racional: 'Espécies com ciclo curto e rentabilidade rápida; árvores de suporte fixam nitrogênio.'
    },
    'frutas': {
      arranjo: 'Silvicultural (frutíferas + floresta)',
      especies: ['Pequi', 'Baru', 'Mangaba', 'Cagaita', 'Jatobá'],
      sombra: [50, 70],
      racional: 'Espécies nativas do Cerrado com valor ecológico e comercial; retorno em 5–10 anos.'
    },
    // Sem corte: árvore nativa é para ficar em pé. Copaíba e ipês são espécies tombadas no DF
    // (Decreto distrital 48.847/2026, art. 50); plantio e poda com boa técnica não dependem de autorização (art. 52).
    'cerrado_em_pe': {
      arranjo: 'Silvicultural de nativas para conservação (sem corte)',
      especies: ['Ipê Amarelo', 'Ipê Roxo', 'Jatobá', 'Copaíba', 'Angico'],
      sombra: [60, 80],
      racional: 'Árvores nativas do Cerrado plantadas para ficar em pé: sombra, abrigo e alimento para a fauna, sementes e carbono guardado; leguminosas ajudam o solo. Não há corte.'
    },
    'recuperação_solo': {
      arranjo: 'Agrossilvicultural com adubação verde',
      especies: ['Crotalária', 'Feijão de Porco', 'Gliricídia', 'Leucena', 'Aroeira'],
      sombra: [30, 50],
      racional: 'Leguminosas e nativas melhoram MOS e N; rotação anual com cultivos recupera solo.'
    },
    'proteção_nascente': {
      arranjo: 'Silvicultural densa (floresta ripária)',
      especies: ['Buriti', 'Jatobá', 'Copaíba', 'Angico'],
      sombra: [70, 100],
      racional: 'Cobertura densa protege água; raízes profundas estabilizam encosta; espécies adaptadas a umidade.'
    },
    padrao: {
      arranjo: 'Agrossilvicultural padrão',
      especies: ['Café', 'Gliricídia', 'Ipê Amarelo'],
      sombra: [40, 60],
      racional: 'Arranjo balanceado.'
    }
  };

  /** Objetivos retirados → objetivo que os substitui (registros antigos em AgroforestrySystems continuam abrindo). */
  var OBJETIVOS_SUBSTITUIDOS = { 'madeira': 'cerrado_em_pe' };

  /** Solo como entrada estruturada: { iqs_classe, limitantes }. Texto livre antigo só vale se for exatamente uma classe. */
  function normalizaSolo_(solo) {
    var objeto = solo && typeof solo === 'object' ? solo : { iqs_classe: solo };
    var classe = String(objeto.iqs_classe || '').trim().toLowerCase();
    return {
      classe: CLASSES_SOLO.indexOf(classe) !== -1 ? classe : '',
      limitantes: Array.isArray(objeto.limitantes) ? objeto.limitantes.map(String) : []
    };
  }

  var BLOCOS_DE_TOPO = ['por_que', 'o_que_sustenta', 'o_que_pode_mudar', 'como_acompanhar'];

  /** Mês de plantio (1 a 12) → true quando cai no período de seca do DF (maio a setembro). */
  function periodoDeSeca_(mes) {
    var m = Number(mes);
    return m >= 5 && m <= 9;
  }

  /** Evidências de por_que: o que foi informado, com origem. Dado não fornecido aparece como ausente, nunca como baixo. */
  function evidencias_(objetivo, goal, solo, mes) {
    var lista = [RecommendationContract.evidencia('Objetivo', goal, null, 'informado', 'Parâmetro da consulta')];
    lista.push(solo.classe
      ? RecommendationContract.evidencia('Classe do IQS', solo.classe, null, 'informado', 'Parâmetro da consulta')
      : RecommendationContract.ausente('Classe do IQS', 'Parâmetro da consulta'));
    solo.limitantes.forEach(function(item) { lista.push(RecommendationContract.evidencia('Limitante', item, null, 'informado', 'Parâmetro da consulta')); });
    if (mes !== undefined && mes !== null && mes !== '') lista.push(RecommendationContract.evidencia('Mês de plantio', Number(mes), 'mês (1 a 12)', 'informado', 'Parâmetro da consulta'));
    return lista;
  }

  /**
   * Sugestão de arranjo para um objetivo. Devolve o formato antigo (arrangement, species, shade_target, rationale,
   * soil_note) e os 4 blocos (por_que, o_que_sustenta, o_que_pode_mudar, como_acompanhar).
   * @param {string} goal
   * @param {string|{iqs_classe?: string, limitantes?: string[]}} [soilSummary] classe do IQS (ou objeto estruturado)
   * @param {{mes?: number}} [opcoes] mês de plantio, para o risco sazonal
   */
  function suggestArrangement(goal, soilSummary, opcoes) {
    var objetivoAntigo = Object.prototype.hasOwnProperty.call(OBJETIVOS_SUBSTITUIDOS, goal);
    if (objetivoAntigo) goal = OBJETIVOS_SUBSTITUIDOS[goal];
    var chave = Object.prototype.hasOwnProperty.call(OBJETIVOS, goal) ? goal : 'padrao';
    var objetivo = OBJETIVOS[chave];
    var solo = normalizaSolo_(soilSummary);
    var mes = opcoes && opcoes.mes;

    var especies = objetivo.especies.map(function(nome) {
      var info = ESPECIES[nome] || { origem: 'a_confirmar', risco_invasao: 'a_confirmar' };
      return { nome: nome, origem: info.origem, risco_invasao: info.risco_invasao };
    });

    var oQuePodeMudar = [
      RecommendationContract.condicao('Disponibilidade de mudas e sementes locais', 'Pode obrigar a trocar espécies ou adiar o plantio: confirmar antes.'),
      RecommendationContract.condicao('Chuvas irregulares e veranicos', 'Podem atrasar o pegamento das mudas.')
    ];
    especies.filter(function(e) { return e.risco_invasao === 'alto'; }).forEach(function(e) {
      oQuePodeMudar.push(RecommendationContract.condicao(e.nome + ' tem risco alto de invasão biológica em áreas abertas', 'Manter sob controle ou trocar por espécie nativa.'));
    });
    if (mes !== undefined && periodoDeSeca_(mes)) {
      oQuePodeMudar.push(RecommendationContract.condicao('Plantio entre maio e setembro cai na seca do DF', 'Garantir irrigação ou cobertura morta antes de plantar.'));
    }
    if (solo.classe === 'baixo' || solo.classe === 'crítico') {
      oQuePodeMudar.push(RecommendationContract.condicao('Solo de qualidade ' + solo.classe, 'Pode atrasar o pegamento: corrigir antes do plantio.'));
    }
    if (objetivoAntigo) {
      oQuePodeMudar.push(RecommendationContract.condicao('O objetivo "madeira" saiu do sistema', 'As árvores nativas ficam em pé: a sugestão mostrada é a de árvores nativas sem corte.'));
    }
    if (!solo.classe) {
      oQuePodeMudar.push(RecommendationContract.condicao('Classe do IQS não informada', 'Sem ela a sugestão não considera a fertilidade do solo; informe-a para refinar.'));
    }

    var sugestao = {
      arrangement: objetivo.arranjo,
      species: objetivo.especies.slice(),
      especies: especies,
      shade_target: objetivo.sombra[0] + '–' + objetivo.sombra[1] + '%',
      // Faixa operacional sem fonte cadastrada: só vira referência quando um protocolo ou estudo regional for registrado.
      alvo_sombra: { min: objetivo.sombra[0], max: objetivo.sombra[1], depende_de: ['estrato', 'fase', 'especie_principal'], fonte_id: null, status: 'operacional_a_validar' },
      rationale: objetivo.racional
    };
    var blocos = {
      por_que: evidencias_(objetivo, goal, solo, mes),
      o_que_sustenta: [
        RecommendationContract.sustento(objetivo.racional, 'proposta_operacional', null),
        RecommendationContract.sustento('A faixa de sombra de ' + objetivo.sombra[0] + ' a ' + objetivo.sombra[1] + '% é operacional e deve ser validada em campo por estrato, fase e espécie principal; não há fonte cadastrada para ela.', 'proposta_operacional', null)
      ],
      o_que_pode_mudar: oQuePodeMudar,
      como_acompanhar: [
        RecommendationContract.acompanhar('Taxa de pegamento das mudas', 'Contar mudas vivas sobre mudas plantadas em parcelas fixas', 60, 'Pegamento abaixo do esperado pela equipe: replantar e rever a irrigação', 'proposta_operacional', null),
        RecommendationContract.acompanhar('Cobertura do solo', 'Estimar a % de solo coberto por vegetação ou cobertura morta em parcelas fixas', 120, 'Cobertura insuficiente: reforçar cobertura morta ou adubação verde', 'proposta_operacional', null),
        RecommendationContract.acompanhar('Avaliação visual do sistema', 'Repetir a avaliação visual com o protocolo do projeto', 365, 'Queda do índice visual entre avaliações', 'proposta_operacional', null)
      ]
    };
    // Contrato único: os blocos ficam em sugestao.blocos. Os campos de topo (por_que, ...) são apelidos mantidos por
    // compatibilidade com consumidores antigos e serão removidos numa versão futura.
    sugestao.blocos = blocos;
    BLOCOS_DE_TOPO.forEach(function(nome) { sugestao[nome] = blocos[nome]; });

    if (solo.classe === 'baixo' || solo.classe === 'crítico') {
      sugestao.soil_note = '⚠️ Solo de qualidade baixa — priorizar adubação verde e aumento de MOS antes de cultivos de valor.';
    }
    return sugestao;
  }

  return {
    profile: function(plotId) {
      return { systems: AgroforestryRepository.list({ plot_id: plotId }), practices: ManagementPracticeRepository.list({ plot_id: plotId }) };
    },
    shadeBand: function(shadePct) {
      var n = Number(shadePct);
      return n < 30 ? 'baixo' : (n <= 50 ? 'moderado' : 'elevado');
    },
    suggestArrangement: suggestArrangement,
    ESPECIES: ESPECIES
  };
})();

function componentContract_AgroforestryService() {
  return {
    file: 'AgroforestryService.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
