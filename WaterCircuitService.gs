/**
 * @file WaterCircuitService.gs
 * @description Mapa da água por residência e as regras de segurança do reúso (circuito doméstico da água do Guia).
 * @responsibilities Avalia cada circuito contra as regras S1 a S8, valida a escrita pelo QueryService (também no CRUD genérico),
 *   gera alertas de rotação e de não conformidade, e define os checklists de verificação em campo.
 * @integrations QueryService (validarEscrita), PropertyRepository, PlotRepository, WaterCircuitRepository, CurrencyLedgerService (portão).
 * @data WaterCircuits (aba com escopo por grupo: a gravação passa sempre pelo QueryService).
 * @security S1 a S6 bloqueiam (VALIDATION na escrita; circuito não conforme não gera crédito). S7 e S8 só avisam.
 *   safety_status e safety_issues_json são do servidor: o cliente não os define. O grupo do circuito é o da propriedade.
 * @extension Regra nova: acrescente em avaliar() com código Sx e um teste. "Tratada" (filtro de areia ou tratamento biológico)
 *   é uma escolha técnica conservadora a confirmar com quem entende de saneamento.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var WaterCircuitService = (function() {

  var FONTES = ['chuva', 'cinza_leve', 'cinza_carregada', 'negra', 'nutriente_recuperado'];
  var PONTOS = ['calha', 'chuveiro', 'lavatorio', 'maquina_lavar', 'pia_cozinha', 'louca', 'vaso'];
  var TRATAMENTOS = ['nenhum', 'caixa_gordura', 'filtro_simples', 'filtro_areia', 'banheiro_seco', 'compostagem', 'tratamento_biologico', 'cisterna'];
  var DESTINOS = ['canteiro', 'arvores', 'vala_infiltracao', 'cisterna', 'tratamento', 'compostagem'];
  var APLICACOES = ['subsuperficial', 'gotejamento_enterrado', 'vala_infiltracao', 'superficial'];
  var PLANTAS = ['frutiferas', 'bananeiras', 'arbustos', 'forrageiras', 'ornamentais', 'hortalicas_cruas', 'raizes'];
  var PLANTAS_PREFERIDAS = ['frutiferas', 'bananeiras', 'arbustos', 'forrageiras', 'ornamentais'];
  var STATUS = ['ativo', 'inativo'];

  /** Itens de verificação em campo, por checklist do catálogo (CurrencyCatalog.safety_checklist). */
  var CHECKLISTS = {
    reuso_cinza: [
      { id: 'abaixo_superficie', texto: 'A água cinza é aplicada abaixo da superfície (sem poças, sem contato).' },
      { id: 'sem_escorrimento', texto: 'Não escorre para a rua nem para o vizinho.' },
      { id: 'sem_odor', texto: 'Sem mau cheiro no filtro, na caixa e no canteiro.' },
      { id: 'filtro_limpo', texto: 'O filtro está limpo e funcionando.' },
      { id: 'sabao_adequado', texto: 'A casa usa sabão com baixo ou nenhum teor de sódio e fósforo.' }
    ],
    saneamento_negra: [
      { id: 'separada', texto: 'A água negra está separada das águas cinzas.' },
      { id: 'destino_seguro', texto: 'O destino é seguro (banheiro seco, compostagem ou tratamento biológico), nunca direto no canteiro.' },
      { id: 'sem_odor', texto: 'Sem mau cheiro nem vazamento.' }
    ]
  };

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  function ehCinza_(c) { return c.source_type === 'cinza_leve' || c.source_type === 'cinza_carregada'; }

  /** Tratada = filtro de areia ou tratamento biológico. Caixa de gordura e filtro simples não bastam para hortaliça crua. */
  function tratada_(tratamentos) {
    return tratamentos.indexOf('filtro_areia') !== -1 || tratamentos.indexOf('tratamento_biologico') !== -1;
  }

  /** Avaliação de um circuito (registro da aba ou dados mesclados). Devolve { safety_status, issues }. */
  function avaliar(circuito) {
    var c = circuito || {};
    var tratamentos = CurrencyUtil.lista(c.treatment);
    var plantas = CurrencyUtil.lista(c.receiver_plants);
    var issues = [];
    function bloqueio(regra, mensagem) { issues.push({ regra: regra, tipo: 'bloqueio', mensagem: mensagem }); }
    function aviso(regra, mensagem) { issues.push({ regra: regra, tipo: 'aviso', mensagem: mensagem }); }

    if (ehCinza_(c) && !tratada_(tratamentos) && c.application_mode === 'superficial') {
      bloqueio('S1', 'Água cinza sem tratamento só pode ser aplicada abaixo da superfície, sem poças nem contato com pessoas ou animais.');
    }
    if (ehCinza_(c) && !tratada_(tratamentos) && (plantas.indexOf('hortalicas_cruas') !== -1 || plantas.indexOf('raizes') !== -1)) {
      bloqueio('S2', 'Não irrigue hortaliças consumidas cruas, nem raízes, com água cinza bruta.');
    }
    if (ehCinza_(c) && !tratada_(tratamentos) && Number(c.storage_max_hours) > 24) {
      bloqueio('S3', 'Água cinza não tratada não pode ficar guardada por mais de 24 horas.');
    }
    if (ehCinza_(c) && !CurrencyUtil.verdade(c.low_sodium_soap)) {
      bloqueio('S4', 'Use sabões e detergentes com baixo ou nenhum teor de sódio e fósforo.');
    }
    if (c.source_type === 'cinza_carregada' &&
        !(tratamentos.indexOf('caixa_gordura') !== -1 && (tratamentos.indexOf('filtro_simples') !== -1 || tratamentos.indexOf('filtro_areia') !== -1))) {
      bloqueio('S5', 'Água de cozinha e louça exige caixa de gordura e filtro antes de chegar ao canteiro.');
    }
    if (c.source_type === 'negra') {
      var seguro = ['banheiro_seco', 'compostagem', 'tratamento_biologico'].some(function(t) { return tratamentos.indexOf(t) !== -1; });
      var direto = ['canteiro', 'arvores', 'vala_infiltracao'].indexOf(c.destination_type) !== -1;
      if (!seguro || direto) {
        bloqueio('S6', 'Água negra só com banheiro seco, compostagem ou tratamento biológico, e nunca direto para canteiro, árvore ou vala.');
      }
    }
    if (c.status !== 'inativo' && (ehCinza_(c) || c.source_type === 'nutriente_recuperado')) {
      var intervalo = Number(c.rotation_interval_days) > 0 ? Number(c.rotation_interval_days) : CurrencyConfigService.get('INTERVALO_ROTACAO_DIAS');
      var ultima = CurrencyUtil.vazio(c.last_rotation_date) ? NaN : CurrencyUtil.ms(c.last_rotation_date);
      if (isNaN(ultima)) aviso('S7', 'Sem data da última rotação dos canteiros receptores.');
      else if (CurrencyConfigService.agora() > ultima + CurrencyUtil.dias(intervalo)) aviso('S7', 'Rotação dos canteiros receptores vencida: gire para evitar acúmulo de sais.');
    }
    if (plantas.length && plantas.every(function(p) { return PLANTAS_PREFERIDAS.indexOf(p) === -1; }) && ehCinza_(c)) {
      aviso('S8', 'Priorize árvores frutíferas, bananeiras, arbustos, forrageiras e ornamentais como receptoras iniciais.');
    }
    var bloqueios = issues.filter(function(i) { return i.tipo === 'bloqueio'; });
    return { safety_status: bloqueios.length ? 'nao_conforme' : 'conforme', issues: issues };
  }

  function assertLista_(campo, valor, validos) {
    CurrencyUtil.lista(valor).forEach(function(v) {
      if (validos.indexOf(v) === -1) throw erro('VALIDATION', 'Valor inválido em ' + campo + ': ' + v);
    });
  }

  function assertEnum_(campo, valor, validos, obrigatorio) {
    if (CurrencyUtil.vazio(valor)) {
      if (obrigatorio) throw erro('VALIDATION', 'Campo obrigatório: ' + campo);
      return;
    }
    if (validos.indexOf(valor) === -1) throw erro('VALIDATION', 'Valor inválido em ' + campo + ': ' + valor);
  }

  /**
   * Chamada pelo QueryService.create/update antes de gravar (D-30 vale para todo caminho de escrita).
   * Recebe os dados já sanitizados e o registro anterior (na atualização); devolve os dados com as colunas do servidor.
   */
  function validarEscrita(data, antes) {
    var mesclado = Object.assign({}, antes || {}, data);
    var propriedade = mesclado.property_id ? PropertyRepository.getById(mesclado.property_id) : null;
    if (!propriedade) throw erro('VALIDATION', 'Informe a propriedade (residência) do circuito.');
    if (!propriedade.group_id) throw erro('VALIDATION', 'A propriedade do circuito não tem grupo.');
    assertEnum_('source_type', mesclado.source_type, FONTES, true);
    assertEnum_('source_point', mesclado.source_point, PONTOS, false);
    assertLista_('treatment', mesclado.treatment, TRATAMENTOS);
    assertEnum_('destination_type', mesclado.destination_type, DESTINOS, false);
    assertEnum_('application_mode', mesclado.application_mode, APLICACOES, false);
    assertLista_('receiver_plants', mesclado.receiver_plants, PLANTAS);
    // Listas ficam como texto separado por vírgula na planilha (a célula não guarda array).
    ['treatment', 'receiver_plants'].forEach(function(campo) {
      if (data[campo] !== undefined) data[campo] = CurrencyUtil.lista(data[campo]).join(',');
      mesclado[campo] = CurrencyUtil.lista(mesclado[campo]).join(',');
    });
    assertEnum_('status', mesclado.status, STATUS, false);
    if (!CurrencyUtil.vazio(mesclado.receiver_plot_id)) {
      var canteiro = PlotRepository.getById(mesclado.receiver_plot_id);
      if (!canteiro) throw erro('VALIDATION', 'Canteiro receptor inexistente.');
      if (String(canteiro.group_id) !== String(propriedade.group_id)) throw erro('VALIDATION', 'O canteiro receptor precisa ser do mesmo grupo da propriedade.');
    }
    var resultado = avaliar(mesclado);
    var bloqueios = resultado.issues.filter(function(i) { return i.tipo === 'bloqueio'; });
    if (bloqueios.length) {
      throw erro('VALIDATION', 'Circuito inseguro (' + bloqueios.map(function(b) { return b.regra; }).join(', ') + '): ' +
        bloqueios.map(function(b) { return b.mensagem; }).join(' '));
    }
    data.group_id = propriedade.group_id;
    data.safety_status = resultado.safety_status;
    data.safety_issues_json = JSON.stringify(resultado.issues);
    return data;
  }

  function veGrupo_(user, groupId) {
    if (!user) return false;
    if (user.role_code === 'ADMIN') return true;
    return (user.groupIds || []).map(String).indexOf(String(groupId)) !== -1;
  }

  /**
   * Problemas de cadastro que as regras S1 a S8 não veem: a residência foi removida ou mudou de grupo depois que o
   * circuito foi gravado (o CRUD de propriedades não passa pelo Mapa da água).
   */
  function estruturais_(circuito) {
    var propriedade = circuito.property_id ? PropertyRepository.getById(circuito.property_id) : null;
    if (!propriedade) return [{ regra: 'S0', tipo: 'bloqueio', mensagem: 'A residência deste circuito foi removida do cadastro.' }];
    if (String(propriedade.group_id || '') !== String(circuito.group_id || '')) {
      return [{ regra: 'S0', tipo: 'bloqueio', mensagem: 'A residência mudou de grupo: atualize o circuito no Mapa da água.' }];
    }
    return [];
  }

  /** Circuito e sua avaliação atual (a avaliação é refeita agora: vale a regra de hoje, não a gravada). */
  function situacao(circuitId) {
    var circuito = circuitId ? WaterCircuitRepository.getById(circuitId) : null;
    if (!circuito) return null;
    var r = avaliar(circuito);
    r.issues = estruturais_(circuito).concat(r.issues);
    if (r.issues.some(function(i) { return i.tipo === 'bloqueio'; })) r.safety_status = 'nao_conforme';
    return { circuito: circuito, safety_status: r.safety_status, issues: r.issues, conforme: r.safety_status === 'conforme' && circuito.status !== 'inativo' };
  }

  /** Alertas do grupo: circuitos não conformes e rotações vencidas, os mais graves primeiro. */
  function alertas(groupId, user) {
    var filtro = CurrencyUtil.vazio(groupId) ? {} : { group_id: groupId };
    var saida = [];
    WaterCircuitRepository.list(filtro).forEach(function(c) {
      if (!veGrupo_(user, c.group_id)) return;
      var r = avaliar(c);
      estruturais_(c).concat(r.issues).forEach(function(i) {
        saida.push({
          circuit_id: c.id, property_id: c.property_id, group_id: c.group_id, regra: i.regra,
          tipo: i.tipo === 'bloqueio' ? 'nao_conforme' : (i.regra === 'S7' ? 'rotacao_vencida' : 'aviso'),
          gravidade: i.tipo === 'bloqueio' ? 3 : (i.regra === 'S7' ? 2 : 1), mensagem: i.mensagem
        });
      });
    });
    return saida.sort(function(a, b) { return b.gravidade - a.gravidade; });
  }

  return {
    FONTES: FONTES, PONTOS: PONTOS, TRATAMENTOS: TRATAMENTOS, DESTINOS: DESTINOS, APLICACOES: APLICACOES, PLANTAS: PLANTAS,
    CHECKLISTS: CHECKLISTS, avaliar: avaliar, validarEscrita: validarEscrita, situacao: situacao, alertas: alertas
  };
})();

function componentContract_WaterCircuitService() {
  return {
    file: 'WaterCircuitService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
