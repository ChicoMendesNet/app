/**
 * @file CerradoPanelService.gs
 * @description Painel do Cerrado em Pé (CP-05): hectares em pé, carbono mantido, recompensa, saúde do monitoramento e ODS.
 * @responsibilities painel({ groupId, programId, inicio, fim }, { comLista, todos }) agrega dados de glebas, verificações, carbono e recompensa (do programa, ou de todos os programas das glebas).
 * @integrations NativeAreaRepository, StandingCheckService, CarbonService, RewardService, RewardClaimRepository, RewardProgramRepository, RewardEnrollmentRepository, PropertyRepository.
 * @data Nenhuma aba própria; agrega NativeAreas, StandingChecks, CarbonInventories, RewardClaims.
 * @security Quem pode pedir o painel de qual grupo é conferido no endpoint (apiCerradoPainel). A lista por gleba (comLista) só sai para o Conselho,
 *   o técnico do grupo e o ADMIN, e nunca traz nome, CPF, telefone nem coordenada: só id opaco, tipo, hectares e situação.
 * @extension Indicador novo: uma função calcular*_ e uma chave no retorno de painel().
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var CerradoPanelService = (function() {

  var HA = 10000;

  function erro(code, message) { return CurrencyUtil.erro(code, message); }

  function ha_(m2) { return Math.round((Number(m2) || 0) / HA * 10000) / 10000; }

  /**
   * Painel consolidado do Cerrado em Pé.
   * @param {Object} params - { groupId, programId, inicio, fim }
   * @param {Object=} opcoes - { comLista: inclui lista_glebas, todos: sem filtro de grupo (ADMIN) }
   * @returns {Object} { cerrado_em_pe, recompensa, saude, ods, periodo, lista_glebas? }
   */
  function painel(params, opcoes) {
    var p = params || {};
    var o = opcoes || {};
    var groupId = p.groupId;
    var programId = p.programId;

    if (!groupId && !programId && !o.todos) {
      throw erro('VALIDATION', 'Informe groupId ou programId.');
    }

    // Período: o ano de "fim" (ou o corrente), de 1º de janeiro a 31 de dezembro, se não vier informado.
    var agora = new Date(CerradoConfigService.agora());
    var inicio = p.inicio || null;
    var fim = p.fim || null;
    var ano = fim ? new Date(fim).getUTCFullYear() : agora.getUTCFullYear();
    if (!inicio) inicio = ano + '-01-01';
    if (!fim) fim = ano + '-12-31';
    var periodo = { inicio: inicio, fim: fim, ano: ano };

    var filtroGlebas = { status: 'ativa' };
    if (groupId) filtroGlebas.group_id = groupId;
    var glebas = NativeAreaRepository.list(filtroGlebas);

    // Programa: só as glebas com adesão em andamento (a adesão encerrada ou inelegível não conta).
    if (programId) {
      var programa = RewardProgramRepository.getById(programId);
      if (!programa) throw erro('NOT_FOUND', 'Programa não encontrado: ' + programId);
      var areaIds = {};
      RewardEnrollmentRepository.list({ program_id: programId }).forEach(function(a) {
        var s = RewardService.situacaoAdesao(a).status;
        if (s !== 'encerrada' && s !== 'inelegivel') areaIds[String(a.area_id)] = true;
      });
      glebas = glebas.filter(function(g) { return areaIds[String(g.id)] === true; });
    }

    // Uma só leitura da situação de cada gleba, usada por todos os indicadores.
    var situacoes = {};
    glebas.forEach(function(g) { situacoes[g.id] = StandingCheckService.situacao(g.id, periodo); });

    var resultado = {
      cerrado_em_pe: calcularCerradoEmPe_(glebas, situacoes, periodo),
      recompensa: calcularRecompensa_(glebas, programId, periodo),
      saude: calcularSaude_(glebas, situacoes, periodo),
      ods: calcularODS_(glebas, situacoes, periodo),
      periodo: periodo
    };
    if (o.comLista) resultado.lista_glebas = listaDeGlebas_(glebas, situacoes);
    return resultado;
  }

  /** Lista por gleba para o Conselho e o técnico: id opaco, tipo, hectares e situação. Sem nome, dono nem coordenada. */
  function listaDeGlebas_(glebas, situacoes) {
    return glebas.map(function(g) {
      var s = situacoes[g.id];
      return {
        id: g.id,
        area_type: g.area_type,
        phytophysiognomy: g.phytophysiognomy,
        legal_status: g.legal_status,
        area_ha: g.area_ha,
        situacao: s.situacao,
        elegivel_ha: ha_(s.elegivel_m2),
        fogo_nao_autorizado: s.fogo_nao_autorizado === true,
        geo_status: g.geo_status
      };
    });
  }

  /**
   * Cerrado em pé: hectares por situação e fitofisionomia, estoque de carbono.
   * hectares_por_situacao soma a área inteira de cada gleba na sua situação (gleba sem verificação é "aguardando visita", nunca perda);
   * hectares_elegiveis é a parte que de fato continua em pé e conta para o pagamento.
   */
  function calcularCerradoEmPe_(glebas, situacoes, periodo) {
    var porSituacao = { em_pe: 0, perda_parcial: 0, perda_total: 0, sem_verificacao: 0 };
    var porFitofisionomia = {};
    var porTipo = { conservacao: 0, restauracao: 0 };
    var elegiveis = 0;
    var estoqueTotal = { agb_kgC: 0, bgb_kgC: 0, soc_kgC: 0, total_kgC: 0, tco2e_kg: 0 };
    var incrementoKg = 0;
    var contadorEstoque = 0;

    glebas.forEach(function(gleba) {
      var s = situacoes[gleba.id];
      var sit = porSituacao.hasOwnProperty(s.situacao) ? s.situacao : 'sem_verificacao';
      var areaHa = Number(gleba.area_ha) || 0;
      var elegivelHa = ha_(s.elegivel_m2);

      porSituacao[sit] += areaHa;
      if (porTipo.hasOwnProperty(gleba.area_type)) porTipo[gleba.area_type] += areaHa;
      elegiveis += elegivelHa;
      var fito = gleba.phytophysiognomy || 'nao_informado';
      porFitofisionomia[fito] = (porFitofisionomia[fito] || 0) + elegivelHa;

      // Estoque mantido: tudo o que não foi perdido por inteiro, na data final do período.
      if (sit !== 'perda_total') {
        try {
          var e = CarbonService.estoque(gleba.id, { data: periodo.fim });
          if (e && e.estimativa !== null) {
            estoqueTotal.agb_kgC += e.componentes.agb_kgC;
            estoqueTotal.bgb_kgC += e.componentes.bgb_kgC;
            estoqueTotal.soc_kgC += e.componentes.soc_kgC || 0;
            estoqueTotal.total_kgC += e.total_kgC;
            estoqueTotal.tco2e_kg += e.tco2e_kg;
            contadorEstoque++;
          }
        } catch (err) {
          // Gleba em quarentena ou sem estimativa: fica fora do estoque.
        }
      }

      if (gleba.area_type === 'restauracao') incrementoKg += incrementoDoPeriodoKg_(gleba, periodo);
    });

    var participacao = estoqueTotal.total_kgC > 0 ? Math.round(estoqueTotal.soc_kgC * 1000 / estoqueTotal.total_kgC) / 10 : 0;
    Object.keys(porSituacao).forEach(function(k) { porSituacao[k] = Math.round(porSituacao[k] * 10000) / 10000; });
    Object.keys(porFitofisionomia).forEach(function(k) { porFitofisionomia[k] = Math.round(porFitofisionomia[k] * 10000) / 10000; });
    Object.keys(porTipo).forEach(function(k) { porTipo[k] = Math.round(porTipo[k] * 10000) / 10000; });

    return {
      hectares_por_situacao: porSituacao,
      hectares_elegiveis: Math.round(elegiveis * 10000) / 10000,
      hectares_por_tipo: porTipo,
      hectares_por_fitofisionomia: porFitofisionomia,
      estoque_mantido: {
        agb_kgC: estoqueTotal.agb_kgC,
        bgb_kgC: estoqueTotal.bgb_kgC,
        soc_kgC: estoqueTotal.soc_kgC,
        total_kgC: estoqueTotal.total_kgC,
        tco2e: Math.round(estoqueTotal.tco2e_kg / 10) / 100,
        participacao_solo_pct: participacao,
        glebas_com_estimativa: contadorEstoque
      },
      incremento_restauracao_tco2e: Math.round(incrementoKg / 10) / 100
    };
  }

  /** Incremento do ano em kg de CO₂e, com o mesmo critério da apuração (último inventário do ano contra o imediatamente anterior). */
  function incrementoDoPeriodoKg_(gleba, periodo) {
    try {
      var par = CarbonService.inventariosDoIncremento(gleba.id, periodo.ano);
      if (!par.inv1 || !par.inv2) return 0;
      var inc = CarbonService.incremento(gleba.id, par.inv1.inventory_date, par.inv2.inventory_date);
      return Number(inc.incremento_tco2e_kg) || 0;
    } catch (err) {
      return 0;
    }
  }

  /**
   * Recompensa do período: direito (aprovado, pago e contestado), pago, reserva e saldo do orçamento. A apuração retida não tem
   * valor calculado (fica vazio de propósito, nunca 0): o painel mostra quantas são e os motivos.
   */
  function calcularRecompensa_(glebas, programId, periodo) {
    var vazio = {
      direito_centavos: 0, pago_centavos: 0, reserva_centavos: 0, em_conferencia_centavos: 0, retido_centavos: 0,
      retidas_qtd: 0, saldo_orcamento_centavos: null, motivos_retencao: []
    };
    // Sem programa, o painel soma as apurações das glebas em todos os programas (a visão da família ou do grupo). Sem saldo de orçamento.
    var programa = null;
    if (programId) {
      programa = RewardProgramRepository.getById(programId);
      if (!programa) throw erro('NOT_FOUND', 'Programa não encontrado: ' + programId);
    }

    var areaIds = {};
    glebas.forEach(function(g) { areaIds[String(g.id)] = true; });
    var apuracoes = RewardClaimRepository.list(programId ? { program_id: programId } : {}).filter(function(a) {
      return areaIds[String(a.area_id)] === true && String(a.period) === String(periodo.ano);
    });

    var r = Object.assign({}, vazio);
    var motivos = {};
    apuracoes.forEach(function(a) {
      var direito = Number(a.direito_centavos) || 0;
      if (a.status === 'retida') {
        r.retidas_qtd++;
        var motivo = a.hold_reason || 'motivo não especificado';
        motivos[motivo] = (motivos[motivo] || 0) + 1;
      } else if (a.status === 'paga') {
        r.direito_centavos += direito;
        r.pago_centavos += Number(a.parcela_centavos) || 0;
        r.reserva_centavos += Number(a.reserva_centavos) || 0;
      } else if (a.status === 'aprovada' || a.status === 'contestada') {
        r.direito_centavos += direito;
        r.reserva_centavos += Number(a.reserva_centavos) || 0;
      } else if (a.status === 'apurada' || a.status === 'conferida') {
        r.em_conferencia_centavos += direito;
      }
    });
    r.motivos_retencao = Object.keys(motivos).map(function(m) { return { motivo: m, quantidade: motivos[m] }; });
    if (programa && programa.budget_centavos) r.saldo_orcamento_centavos = Number(programa.budget_centavos) - RewardService.orcamentoGasto(programId);
    return r;
  }

  /**
   * Saúde do monitoramento (base.md §8.4): integridade, cobertura, transparência, adoção. Cada uma com a sua conta.
   * Sem gleba nenhuma não há o que medir: tudo zerado (a tela diz que não há dados, não que está tudo bem).
   */
  function calcularSaude_(glebas, situacoes, periodo) {
    if (glebas.length === 0) {
      return { integridade_pct: 0, cobertura_pct: 0, transparencia_pct: 0, adocao_pct: 0, sem_dados: true };
    }

    // Integridade: % das glebas sem quarentena
    var validas = glebas.filter(function(g) { return g.geo_status !== 'quarentena'; }).length;
    var integridade = Math.round(validas / glebas.length * 100);

    // Cobertura: % da área ativa com verificação válida no período
    var areaTotal = 0, areaVerificada = 0;
    glebas.forEach(function(g) {
      var area = Number(g.area_ha) || 0;
      areaTotal += area;
      if (situacoes[g.id].situacao !== 'sem_verificacao') areaVerificada += area;
    });
    var cobertura = areaTotal > 0 ? Math.round(areaVerificada / areaTotal * 100) : 0;

    // Transparência: % das estimativas exibidas cujos fatores têm todos fonte (menos de 100% é defeito)
    var comFonte = 0, total = 0;
    glebas.forEach(function(g) {
      try {
        var e = CarbonService.estoque(g.id, { data: periodo.fim });
        if (!e || e.estimativa === null) return;
        total++;
        if (e.fatores.length > 0 && e.fatores.every(function(f) { return f.fonte_id; })) comFonte++;
      } catch (err) { /* quarentena ou sem estimativa: não é exibida */ }
    });
    var transparencia = total > 0 ? Math.round(comFonte / total * 100) : 100;

    // Adoção: % das pendências de verificação (um grupo por vez) que ainda estão dentro de CP_PRAZO_VERIFICACAO_DIAS
    var prazo = CerradoConfigService.get('PRAZO_VERIFICACAO_DIAS') || 60;
    var grupos = {};
    glebas.forEach(function(g) { grupos[String(g.group_id)] = true; });
    var pendencias = [];
    Object.keys(grupos).forEach(function(gid) {
      pendencias = pendencias.concat(StandingCheckService.pendenciasVerificacao(gid, {}));
    });
    // O prazo conta desde que a pendência nasceu (dias_em_pendencia), não desde a última visita: uma pendência por prazo
    // já nasce com mais de CP_DIAS_SEM_VERIFICACAO_PENDENCIA dias sem visita e nunca estaria "no prazo".
    var noPrazo = pendencias.filter(function(x) {
      var dias = x.dias_em_pendencia !== undefined ? x.dias_em_pendencia : x.dias_sem_verificacao;
      return (dias || 0) <= prazo;
    }).length;
    var adocao = pendencias.length > 0 ? Math.round(noPrazo / pendencias.length * 100) : 100;

    return { integridade_pct: integridade, cobertura_pct: cobertura, transparencia_pct: transparencia, adocao_pct: adocao };
  }

  /** ODS: contribuição local para os ODS 13 e 15. Nunca "indicador oficial". */
  function calcularODS_(glebas, situacoes, periodo) {
    var zero = {
      ods_15: { indicador: '15.1.1', valor_pct: 0, descricao: 'Contribuição local: área de vegetação nativa em pé sobre área total das propriedades' },
      ods_13: { indicador: '13.2', valor_tco2e: 0, carbono_mantido_tco2e: 0, incremento_tco2e: 0, descricao: 'Contribuição local: carbono mantido e incremento de biomassa' }
    };
    if (glebas.length === 0) return zero;

    // ODS 15.1.1: área nativa em pé (a parte elegível, inclusive de gleba com perda parcial) sobre a área das propriedades das glebas
    var areaPropriedades = 0, areaNativaEmPe = 0;
    var propriedades = {};
    glebas.forEach(function(g) {
      if (!propriedades[g.property_id]) {
        propriedades[g.property_id] = true;
        var prop = PropertyRepository.getById(g.property_id);
        if (prop) areaPropriedades += Number(prop.area_ha) || 0;
      }
      var s = situacoes[g.id];
      if (s.situacao === 'em_pe' || s.situacao === 'perda_parcial') areaNativaEmPe += ha_(s.elegivel_m2);
    });
    var ods15 = areaPropriedades > 0 ? Math.round(areaNativaEmPe / areaPropriedades * 100) : 0;

    // ODS 13.2: carbono mantido (estoque do que não foi perdido) e incremento da restauração
    var mantidoKg = 0, incrementoKg = 0;
    glebas.forEach(function(g) {
      if (situacoes[g.id].situacao !== 'perda_total') {
        try {
          var e = CarbonService.estoque(g.id, { data: periodo.fim });
          if (e && e.estimativa !== null) mantidoKg += e.tco2e_kg;
        } catch (err) { /* sem estimativa */ }
      }
      if (g.area_type === 'restauracao') incrementoKg += incrementoDoPeriodoKg_(g, periodo);
    });

    zero.ods_15.valor_pct = ods15;
    zero.ods_13.valor_tco2e = Math.round((mantidoKg + incrementoKg) / 10) / 100;
    zero.ods_13.carbono_mantido_tco2e = Math.round(mantidoKg / 10) / 100;
    zero.ods_13.incremento_tco2e = Math.round(incrementoKg / 10) / 100;
    return zero;
  }

  return {
    painel: painel
  };
})();

function componentContract_CerradoPanelService() {
  return {
    file: 'CerradoPanelService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
