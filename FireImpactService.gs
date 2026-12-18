/**
 * @file FireImpactService.gs
 * @description Avaliação de eventos de fogo e monitoramento pós-queimada.
 * @responsibilities Converte a severidade (texto ou nível 1 a 4), classifica o risco do evento e define as ações de
 *   recuperação e os prazos de monitoramento. É o ponto único de decisão de severidade do módulo de fogo.
 * @integrations FireEventService (escala de severidade e risco), VisualAssessmentService, SoilAssessmentService.
 * @data FireEvents: severity (low, medium, high, critical), slope_pct, controlled.
 * @security Não autoriza queimadas; registra autorização de órgão competente como referência documental.
 * @extension Alertas, aceiros, MIF e planos de resposta comunitária.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var FireImpactService = (function() {

  /** Escala de severidade de FireEvents (a mesma usada por FireEventService). */
  var SEVERITY_LEVEL = { low: 1, medium: 2, high: 3, critical: 4 };

  /** Ações de recuperação e prazos de monitoramento por faixa de risco. */
  var ACOES = {
    alto: [
      'cobertura_morta_imediata',
      'controle_de_erosao',
      'monitorar_infiltracao_30_dias',
      'avaliar_materia_organica_90_dias',
      'repetir_avaliacao_visual_90_dias'
    ],
    moderado: [
      'cobertura_morta',
      'monitorar_infiltracao_60_dias',
      'repetir_avaliacao_visual_180_dias'
    ],
    baixo: [
      'repetir_avaliacao_visual_365_dias'
    ],
    sem_dados: [
      'registrar_severidade_e_declividade'
    ]
  };

  function numero_(valor) {
    if (valor === null || valor === undefined || valor === '') return null;
    var n = Number(String(valor).replace(',', '.'));
    return isFinite(n) ? n : null;
  }

  /**
   * Nível 1 a 4 da severidade. Aceita o texto da planilha (low, medium, high, critical, sem diferenciar maiúsculas)
   * ou o número 1 a 4. Qualquer outro valor é desconhecido e devolve null, nunca "baixo".
   */
  function severityLevel(valor) {
    if (typeof valor === 'number') {
      return (valor >= 1 && valor <= 4 && Math.floor(valor) === valor) ? valor : null;
    }
    var texto = String(valor === null || valor === undefined ? '' : valor).trim().toLowerCase();
    if (texto === '') return null;
    if (SEVERITY_LEVEL[texto] !== undefined) return SEVERITY_LEVEL[texto];
    var n = numero_(texto);
    return (n !== null && n >= 1 && n <= 4 && Math.floor(n) === n) ? n : null;
  }

  /**
   * Faixa de risco do evento: 'alto' (severidade alta ou crítica, ou declividade de 20% ou mais),
   * 'moderado' (severidade média, ou declividade de 10% a 20%), 'baixo', ou 'sem_dados' sem severidade nem declividade.
   */
  function riskBand(evento) {
    var e = evento || {};
    var nivel = severityLevel(e.severity);
    var declividade = numero_(e.slope_pct);
    if (nivel === null && declividade === null) return 'sem_dados';
    if ((nivel !== null && nivel >= 3) || (declividade !== null && declividade >= 20)) return 'alto';
    if ((nivel !== null && nivel === 2) || (declividade !== null && declividade >= 10)) return 'moderado';
    return 'baixo';
  }

  /** Ações de recuperação para a faixa de risco do evento (cópia, para o chamador poder alterar a lista). */
  function recoveryActions(evento) {
    return ACOES[riskBand(evento)].slice();
  }

  /**
   * Acompanhamento pós-fogo por faixa, em dias desde o evento. No risco alto vai até 730 dias: a recomposição da
   * microbiota e da serapilheira em áreas degradadas por fogo não controlado leva vários anos (prompts.md §5, D-14/P4).
   */
  var MONITORAMENTO = {
    alto: [
      { prazo_dias: 30, indicador: 'Taxa de infiltração' },
      { prazo_dias: 90, indicador: 'Matéria orgânica e cobertura do solo' },
      { prazo_dias: 180, indicador: 'Cobertura vegetal (% do solo coberto por vegetação)' },
      { prazo_dias: 365, indicador: 'Avaliação visual e regeneração do estrato lenhoso' },
      { prazo_dias: 730, indicador: 'Recomposição da serapilheira e da microbiota do solo' }
    ],
    moderado: [
      { prazo_dias: 60, indicador: 'Taxa de infiltração' },
      { prazo_dias: 180, indicador: 'Avaliação visual' },
      { prazo_dias: 270, indicador: 'Cobertura vegetal (% do solo coberto por vegetação)' },
      { prazo_dias: 365, indicador: 'Regeneração do estrato herbáceo' }
    ],
    baixo: [
      { prazo_dias: 365, indicador: 'Avaliação visual' }
    ],
    sem_dados: [
      { prazo_dias: 30, indicador: 'Registro da severidade e da declividade' }
    ]
  };

  /** Texto separado para a rebrota (resposta da vegetação) e para a recomposição do solo (lenta). */
  var REBROTA = {
    alto: 'Rebrota lenhosa mostra que o estrato se recupera, mas não prova que o solo se recompôs.',
    moderado: 'Rebrota lenhosa e herbácea indica resposta da vegetação; acompanhar a regeneração ao longo do ano.',
    baixo: 'Rebrota esperada; registrar a resposta da vegetação na próxima avaliação.',
    sem_dados: 'Sem severidade registrada: não é possível estimar a rebrota.'
  };
  var RECOMPOSICAO = {
    alto: 'A recomposição da microbiota e da serapilheira demanda múltiplos anos de sucessão: não presumir recuperação após 1 ano sem fogo.',
    moderado: 'A recomposição do solo é gradual e precisa de acompanhamento plurianual.',
    baixo: 'Acompanhar a cobertura do solo de forma rotineira.',
    sem_dados: 'Sem diagnóstico: registrar o evento antes de estimar a recomposição.'
  };

  /** Recuperação da cobertura vegetal: terceira dimensão, medida à parte da rebrota e do solo. */
  var COBERTURA = {
    alto: 'A cobertura vegetal (estratos herbáceo e lenhoso) se recupera em ritmo próprio: rebrota inicial não significa cobertura restabelecida. Medir a porcentagem de solo coberto por vegetação.',
    moderado: 'Acompanhar a porcentagem de solo coberto por vegetação, separadamente da rebrota.',
    baixo: 'Registrar a cobertura vegetal na avaliação de rotina.',
    sem_dados: 'Sem diagnóstico: registrar o evento antes de estimar a recuperação da cobertura vegetal.'
  };

  /** Método de observação de cada indicador. Prazos e métodos são proposta operacional do projeto, não constantes científicas. */
  function metodoDe_(indicador) {
    var t = String(indicador).toLowerCase();
    if (/infiltra/.test(t)) return 'Medir a taxa de infiltração no mesmo ponto, com o mesmo procedimento';
    if (/cobertura vegetal/.test(t)) return 'Estimar a % de solo coberto por vegetação em parcelas fixas';
    if (/mat[ée]ria org/.test(t)) return 'Nova análise de matéria orgânica e estimativa da cobertura do solo no mesmo ponto';
    if (/serapilheira|microbiota/.test(t)) return 'Medir a espessura da serapilheira e repetir a análise biológica do solo no mesmo ponto';
    if (/visual|regenera/.test(t)) return 'Repetir a avaliação visual e a contagem de rebrotas com o protocolo do projeto';
    return 'Observação de campo registrada no sistema';
  }

  /** Avaliação completa: faixa, nível de severidade, ações, rebrota, recomposição, cobertura, prazos e os 4 blocos. Não grava nada. */
  function assess(evento) {
    var e = evento || {};
    var banda = riskBand(e);
    var monitoramento = MONITORAMENTO[banda].map(function(m) { return { prazo_dias: m.prazo_dias, indicador: m.indicador }; });
    var nivel = severityLevel(e.severity);
    var declividade = numero_(e.slope_pct);
    return {
      risk_band: banda,
      severity_level: nivel,
      actions: ACOES[banda].slice(),
      rebrota_lenhosa: REBROTA[banda],
      recomposicao_biologica_solo: RECOMPOSICAO[banda],
      recuperacao_cobertura_vegetal: COBERTURA[banda],
      monitoramento: monitoramento,
      prazo_maximo_dias: monitoramento.reduce(function(max, m) { return Math.max(max, m.prazo_dias); }, 0),
      blocos: {
        por_que: [
          nivel === null ? RecommendationContract.ausente('Severidade do fogo', 'Registro do evento') : RecommendationContract.evidencia('Severidade do fogo', nivel, 'nível (1 a 4)', 'informado', 'Registro do evento'),
          declividade === null ? RecommendationContract.ausente('Declividade', 'Registro do evento') : RecommendationContract.evidencia('Declividade', declividade, '%', 'informado', 'Registro do evento')
        ],
        o_que_sustenta: [RecommendationContract.sustento('As faixas de risco e os prazos de acompanhamento pós-fogo são proposta operacional do projeto; não há fonte científica cadastrada para eles. Rebrota, solo e cobertura vegetal são acompanhados em separado.', 'proposta_operacional', null)],
        o_que_pode_mudar: [
          RecommendationContract.condicao('Chuva, umidade e vento nos meses seguintes ao fogo', 'Alteram a erosão e a velocidade de rebrota e de cobertura.'),
          RecommendationContract.condicao('Histórico de fogo e uso da área', 'Fogo repetido pode atrasar a recomposição do solo e exigir prazos maiores.'),
          RecommendationContract.condicao('Severidade ou declividade não registrada', 'A faixa de risco fica sem_dados ou pode estar subestimada: registrar antes de decidir.')
        ],
        como_acompanhar: monitoramento.map(function(m) {
          return RecommendationContract.acompanhar(m.indicador, metodoDe_(m.indicador), m.prazo_dias, 'Indicador pior que na avaliação anterior', 'proposta_operacional', null);
        })
      }
    };
  }

  return {
    severityLevel: severityLevel,
    riskBand: riskBand,
    recoveryActions: recoveryActions,
    assess: assess
  };
})();

function componentContract_FireImpactService() {
  return {
    file: 'FireImpactService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
