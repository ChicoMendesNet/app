/**
 * @file VisualAssessmentFullService.gs
 * @description Protocolo visual participativo (IQV) completo com cálculo, relatório e comparações.
 * @responsibilities Cria a avaliação pendente, registra observações (nota 0 a 2) e calcula o IQV (0 a 100) e o IQV
 *   relativo ao talhão de referência. Avaliação não calculada não tem nota: o campo fica vazio, nunca zero (D-11).
 * @data VisualAssessments.visual_index e relative_index: vazio = pendente; número = calculado (zero é nota válida).
 * @security Só escreve as colunas do próprio cálculo; o escopo é checado por VisualAssessmentService.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */

var VisualAssessmentFullService = (function() {

  /** Número de uma nota ou peso: vazio e texto não numérico viram null (nunca zero). */
  function numero_(valor) {
    if (valor === null || valor === undefined || valor === '') return null;
    var n = Number(String(valor).replace(',', '.'));
    return isFinite(n) ? n : null;
  }

  /** Peso do indicador: vazio vale 1 (indicador sem peso definido); 0 é peso válido; negativo ou texto é erro. */
  function peso_(valor, indicador) {
    if (valor === null || valor === undefined || valor === '') return 1;
    var n = numero_(valor);
    if (n === null || n < 0) {
      var erro = new Error('Peso inválido no indicador ' + indicador + ': ' + valor);
      erro.code = 'VALIDATION';
      throw erro;
    }
    return n;
  }

  /** Arredonda para uma casa decimal, mantendo número. */
  function casa1_(valor) {
    return Math.round(valor * 10) / 10;
  }

  function createAssessment(payload) {
    if (!payload.plot_id) throw new Error('Talhão obrigatório.');
    if (!payload.assessment_date) throw new Error('Data da avaliação obrigatória.');

    var assessment = {
      id: IdService.create('iqv'),
      plot_id: payload.plot_id,
      assessment_date: payload.assessment_date,
      reference_plot_id: payload.reference_plot_id || '',
      method: 'visual_protocol_14_indicators',
      // Pendente até calculateIQV: zero aqui seria uma nota que ninguém deu (D-11).
      visual_index: '',
      relative_index: '',
      observer: payload.observer || '',
      notes: payload.notes || '',
      created_at: DateService.nowIso()
    };

    return VisualAssessmentRepository.create(assessment);
  }

  function recordObservations(assessmentId, observations) {
    // observations = [{ indicator_id, score (0-2), observation, photo_url }]
    observations.forEach(function(obs) {
      var nota = numero_(obs.score);
      if (nota === null || nota < 0 || nota > 2) throw new Error('Score deve estar entre 0 e 2.');

      var fieldObs = {
        id: IdService.create('fobs'),
        assessment_id: assessmentId,
        indicator_id: obs.indicator_id,
        score: nota,
        observation: obs.observation || '',
        photo_url: obs.photo_url || '',
        depth_cm: obs.depth_cm || '',
        created_at: DateService.nowIso()
      };
      FieldObservationRepository.create(fieldObs);
    });
  }

  /**
   * Avaliação mais recente do talhão que já tem IQV calculado. Usa a data da avaliação, não a ordem da planilha (D-12).
   * Devolve null quando não há nenhuma avaliação calculada.
   */
  function ultimaCalculada_(plotId) {
    var melhor = null;
    VisualAssessmentRepository.list({ plot_id: plotId }).forEach(function(a) {
      var nota = numero_(a.visual_index);
      if (nota === null) return;
      var quando = new Date(a.assessment_date).getTime() || 0;
      if (!melhor || quando >= melhor.quando) melhor = { quando: quando, nota: nota };
    });
    return melhor;
  }

  /**
   * Calcula o IQV (média ponderada das notas 0 a 2, em 0 a 100) e o IQV relativo, e grava os dois na avaliação.
   * Observações sem indicador ativo ou sem nota são ignoradas (não viram zero). Se nenhuma sobra com peso positivo,
   * o IQV é null, com status 'sem_indicadores_validos' (D-12).
   */
  function calculateIQV(assessmentId) {
    var assessment = VisualAssessmentRepository.getById(assessmentId);
    if (!assessment) throw new Error('Avaliação não encontrada.');

    var observations = FieldObservationRepository.list({ assessment_id: assessmentId });
    if (!observations || observations.length === 0) {
      throw new Error('Nenhuma observação registrada.');
    }
    var indicadores = {};
    VisualIndicatorRepository.list({ active: true }).forEach(function(ind) { indicadores[String(ind.id)] = ind; });

    var somaPesos = 0;
    var somaPonderada = 0;
    var ignoradas = 0;
    observations.forEach(function(obs) {
      var indicador = indicadores[String(obs.indicator_id)];
      var nota = numero_(obs.score);
      if (!indicador || nota === null) { ignoradas++; return; }
      var peso = peso_(indicador.weight, indicador.code || indicador.id);
      somaPesos += peso;
      somaPonderada += nota * peso;
    });

    if (somaPesos <= 0) {
      VisualAssessmentRepository.update(assessmentId, { visual_index: '', relative_index: '' });
      return {
        assessment_id: assessmentId,
        iqv: null,
        relative_iqv: null,
        status: 'sem_indicadores_validos',
        indicadores_ignorados: ignoradas,
        classification: 'sem_dados',
        interpretation: classifyIQV(null, null)
      };
    }

    var iqv = casa1_(somaPonderada / somaPesos / 2 * 100);

    // IQV relativo: contra a avaliação calculada mais recente do talhão de referência. Referência zero ou sem nota
    // não serve de base (divisão por zero), e o relativo fica null.
    var relativo = null;
    if (assessment.reference_plot_id) {
      var ref = ultimaCalculada_(assessment.reference_plot_id);
      if (ref && ref.nota > 0) relativo = casa1_(iqv / ref.nota * 100);
    }

    var classification = iqv < 40 ? 'crítico' : iqv < 60 ? 'baixo' : iqv < 75 ? 'médio' : 'bom';

    VisualAssessmentRepository.update(assessmentId, {
      visual_index: iqv,
      relative_index: relativo === null ? '' : relativo
    });

    return {
      assessment_id: assessmentId,
      iqv: iqv,
      relative_iqv: relativo,
      status: 'calculado',
      indicadores_ignorados: ignoradas,
      classification: classification,
      interpretation: classifyIQV(iqv, relativo)
    };
  }

  function classifyIQV(iqv, relativeIqv) {
    var messages = [];

    if (iqv === null || iqv === undefined) {
      messages.push('IQV não calculado: nenhuma observação válida com indicador ativo e peso positivo.');
    } else if (iqv < 40) messages.push('⚠️ IQV crítico — solo em situação de alerta. Ações urgentes: aumentar cobertura vegetal, compostagem, reduzir tráfego.');
    else if (iqv < 60) messages.push('⚠️ IQV baixo — solo precisa de melhorias. Prioridade: cobertura do solo, matéria orgânica, reduzir compactação.');
    else if (iqv < 75) messages.push('✓ IQV médio — solo em desenvolvimento. Manter práticas de conservação: cobertura, compostos, rotação.');
    else messages.push('✓ IQV bom — solo saudável. Manter as práticas atuais de manejo e monitorar regularmente.');

    if (relativeIqv !== null && relativeIqv !== undefined) {
      if (relativeIqv < 70) messages.push('⚠️ IQV relativo baixo — talhão com menor qualidade que a referência.');
      else if (relativeIqv < 85) messages.push('ℹ️ IQV relativo em atenção — qualidade um pouco abaixo da referência.');
      else messages.push('✓ IQV relativo adequado — qualidade compatível com a referência.');
    }

    messages.push('💡 Dica: IQV é uma triagem participativa — não substitui análise laboratorial. Combine com química, física e biológica.');

    return messages.join(' ');
  }

  return {
    createAssessment: createAssessment,
    recordObservations: recordObservations,
    calculateIQV: calculateIQV,
    classifyIQV: classifyIQV
  };
})();

function componentContract_VisualAssessmentFullService() {
  return { file: 'VisualAssessmentFullService.gs', status: 'active', rootOnly: true, persistence: 'none' };
}
