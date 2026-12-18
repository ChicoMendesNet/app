/**
 * @file RecommendationContract.gs
 * @description Contrato único dos quatro blocos explicativos de toda recomendação (por_que, o_que_sustenta,
 *   o_que_pode_mudar, como_acompanhar) e o validador que o aplica no servidor.
 * @responsibilities Monta itens de bloco (evidencia, sustento, condicao, acompanhamento) e confere os invariantes I1 a I6.
 * @integrations RecommendationService, AgroforestryService, FireImpactService, LiteratureSourceRepository.
 * @data Não grava nada. As fontes verificadas ficam no catálogo FONTES; outras vêm de LiteratureSources.
 * @security Só confere e monta estruturas. O texto exibido passa por escapeHtml no cliente.
 * @extension Registrar novas fontes verificadas em FONTES (ou em LiteratureSources) antes de citá-las em um bloco.
 *
 * Invariantes (todas conferidas por valida):
 *  I1 os 4 blocos existem e não estão vazios;
 *  I2 por_que reproduz o valor de entrada em campo próprio, com unidade em campo próprio (null se adimensional);
 *  I3 origem "ausente" só com valor null: dado ausente nunca vira diagnóstico;
 *  I4 sustento do tipo experimental ou orientacao_tecnica exige fonte_id existente;
 *  I5 prazo do tipo "fonte" exige fonte_id; sem fonte, o prazo é "proposta_operacional" a validar em campo;
 *  I6 nenhum texto afirma causalidade a partir de associação.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var RecommendationContract = (function() {

  var BLOCOS = ['por_que', 'o_que_sustenta', 'o_que_pode_mudar', 'como_acompanhar'];
  var TIPOS_SUSTENTO = ['experimental', 'orientacao_tecnica', 'hipotese', 'experiencia_campo', 'proposta_operacional'];
  var TIPOS_COM_FONTE = ['experimental', 'orientacao_tecnica'];
  var ORIGENS = ['medido', 'informado', 'ausente'];
  var TIPOS_PRAZO = ['fonte', 'proposta_operacional'];
  /** Mesmo vocabulário do lint de linguagem causal (p5, T5.10). */
  var LINGUAGEM_CAUSAL = /\b(causalidade|causal|causa e efeito|comprovam que|comprova que|comprovado que|comprovada que)\b/i;

  /** Fontes conferidas pelo projeto. Outras fontes só valem se estiverem em LiteratureSources. */
  var FONTES = {
    EMBRAPA_CT33_2016: {
      citacao: 'SOUSA, D. M. G. de; NUNES, R. de S.; REIN, T. A.; SANTOS JÚNIOR, J. de D. G. dos. Manejo da adubação fosfatada para culturas anuais no Cerrado. Planaltina, DF: Embrapa Cerrados, 2016. (Circular Técnica, 33).',
      url: 'https://www.infoteca.cnptia.embrapa.br/infoteca/bitstream/doc/1061419/1/CT33.pdf'
    }
  };

  function texto_(v) { return typeof v === 'string' && v.trim() !== ''; }

  /** A fonte existe no catálogo verificado ou em LiteratureSources. Falha de leitura conta como inexistente. */
  function fonteExiste(id) {
    if (!texto_(id)) return false;
    if (Object.prototype.hasOwnProperty.call(FONTES, id)) return true;
    try { return !!LiteratureSourceRepository.getById(id); } catch (e) { return false; }
  }

  /** Item de por_que. valor é o número ou texto de entrada, sem arredondar nem concatenar com a unidade. */
  function evidencia(campo, valor, unidade, origem, fonteDado) {
    return { campo: campo, valor: valor === undefined ? null : valor, unidade: unidade === undefined ? null : unidade, origem: origem || 'medido', fonte_dado: fonteDado || null };
  }

  /** Dado que deveria existir e não foi fornecido: aparece como ausente, nunca como valor baixo. */
  function ausente(campo, fonteDado) {
    return evidencia(campo, null, null, 'ausente', fonteDado);
  }

  function sustento(textoLivre, tipo, fonteId) {
    return { texto: textoLivre, tipo: tipo, fonte_id: fonteId || null };
  }

  function condicao(condicaoTexto, efeito) {
    return { condicao: condicaoTexto, efeito: efeito };
  }

  function acompanhar(indicador, metodo, prazoDias, gatilho, tipoPrazo, fonteId) {
    return { indicador: indicador, metodo: metodo, prazo_dias: prazoDias, gatilho_reavaliacao: gatilho, tipo_prazo: tipoPrazo || 'proposta_operacional', fonte_id: fonteId || null };
  }

  /**
   * Violações do contrato em uma recomendação (blocos em rec.blocos) ou em um objeto de blocos. Devolve todas, não só
   * a primeira; lista vazia = conforme.
   */
  function valida(rec) {
    var erros = [];
    var b = rec && typeof rec === 'object' ? (rec.blocos || rec) : null;
    if (!b) return ['recomendação sem blocos'];
    BLOCOS.forEach(function(nome) {
      if (!Array.isArray(b[nome]) || !b[nome].length) erros.push(nome + ' ausente ou vazio (I1)');
    });
    var todosTextos = [];

    (Array.isArray(b.por_que) ? b.por_que : []).forEach(function(item, n) {
      var p = 'por_que[' + n + ']';
      if (!item || typeof item !== 'object') { erros.push(p + ' não é um objeto'); return; }
      if (!texto_(item.campo)) erros.push(p + ' sem campo');
      if (ORIGENS.indexOf(item.origem) === -1) erros.push(p + ' com origem inválida (I2)');
      else if (item.origem === 'ausente') { if (item.valor !== null) erros.push(p + ' marcado como ausente mas com valor (I3)'); }
      else if (item.valor === null || item.valor === undefined || item.valor === '') erros.push(p + ' sem valor (I2)');
      if (item.unidade === undefined) erros.push(p + ' sem unidade (use null para adimensional) (I2)');
      if (texto_(item.campo)) todosTextos.push(item.campo);
      if (typeof item.valor === 'string') todosTextos.push(item.valor);
    });

    (Array.isArray(b.o_que_sustenta) ? b.o_que_sustenta : []).forEach(function(item, n) {
      var p = 'o_que_sustenta[' + n + ']';
      if (!item || typeof item !== 'object') { erros.push(p + ' não é um objeto'); return; }
      if (!texto_(item.texto)) erros.push(p + ' sem texto'); else todosTextos.push(item.texto);
      if (TIPOS_SUSTENTO.indexOf(item.tipo) === -1) erros.push(p + ' com tipo inválido');
      else if (TIPOS_COM_FONTE.indexOf(item.tipo) !== -1 && !fonteExiste(item.fonte_id)) erros.push(p + ' do tipo ' + item.tipo + ' sem fonte_id existente (I4)');
      else if (item.fonte_id && !fonteExiste(item.fonte_id)) erros.push(p + ' cita fonte_id inexistente (I4)');
    });

    (Array.isArray(b.o_que_pode_mudar) ? b.o_que_pode_mudar : []).forEach(function(item, n) {
      var p = 'o_que_pode_mudar[' + n + ']';
      if (!item || typeof item !== 'object') { erros.push(p + ' não é um objeto {condicao, efeito}'); return; }
      if (!texto_(item.condicao)) erros.push(p + ' sem condicao'); else todosTextos.push(item.condicao);
      if (!texto_(item.efeito)) erros.push(p + ' sem efeito'); else todosTextos.push(item.efeito);
    });

    (Array.isArray(b.como_acompanhar) ? b.como_acompanhar : []).forEach(function(item, n) {
      var p = 'como_acompanhar[' + n + ']';
      if (!item || typeof item !== 'object') { erros.push(p + ' não é um objeto'); return; }
      if (!texto_(item.indicador)) erros.push(p + ' sem indicador'); else todosTextos.push(item.indicador);
      if (!texto_(item.metodo)) erros.push(p + ' sem metodo'); else todosTextos.push(item.metodo);
      if (!texto_(item.gatilho_reavaliacao)) erros.push(p + ' sem gatilho_reavaliacao'); else todosTextos.push(item.gatilho_reavaliacao);
      if (typeof item.prazo_dias !== 'number' || item.prazo_dias <= 0 || Math.floor(item.prazo_dias) !== item.prazo_dias) erros.push(p + ' com prazo_dias que não é inteiro positivo');
      if (TIPOS_PRAZO.indexOf(item.tipo_prazo) === -1) erros.push(p + ' com tipo_prazo inválido (I5)');
      else if (item.tipo_prazo === 'fonte' && !fonteExiste(item.fonte_id)) erros.push(p + ' com prazo "fonte" sem fonte_id existente (I5)');
    });

    todosTextos.forEach(function(t) {
      if (LINGUAGEM_CAUSAL.test(t)) erros.push('texto com linguagem causal: "' + t.slice(0, 60) + '" (I6)');
    });
    return erros;
  }

  return {
    BLOCOS: BLOCOS, TIPOS_SUSTENTO: TIPOS_SUSTENTO, ORIGENS: ORIGENS, TIPOS_PRAZO: TIPOS_PRAZO, FONTES: FONTES,
    fonteExiste: fonteExiste, evidencia: evidencia, ausente: ausente, sustento: sustento, condicao: condicao,
    acompanhar: acompanhar, valida: valida
  };
})();

function componentContract_RecommendationContract() {
  return {
    file: 'RecommendationContract.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
