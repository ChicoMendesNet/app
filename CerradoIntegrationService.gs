/**
 * @file CerradoIntegrationService.gs
 * @description Integração do módulo Cerrado em Pé com moeda HR, análises de solo e outras dimensões do webapp.
 * @responsibilities Conectar conservação/restauração com economia regenerativa sem violar não-conversão HR↔R$.
 * @integrations CarbonService, CurrencyValuationService, SoilAssessmentService, AgroforestryService, DashboardService.
 * @data Métricas cruzadas, relatórios integrados, painel unificado.
 * @security Dados do Cerrado em Pé nunca entram no cálculo da HR; HR nunca entra no cálculo do R$.
 * @extension Nova dimensão: adicione método com prefixo integrar* e teste estrutural.
 *
 * PRINCÍPIO: Os dois sistemas coexistem e se informam mutuamente sem misturar livros-razão ou valores.
 * - Moeda HR valoriza trabalho regenerativo (horas)
 * - Cerrado em Pé valoriza serviço ambiental (área em pé, tCO₂e incrementado)
 * - Ambos compartilham: mesmas propriedades, mesmas práticas de manejo, mesma governança (assembleia)
 */
var CerradoIntegrationService = (function() {

  function erro(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  /**
   * Painel integrado: moeda HR + Cerrado em Pé + solo + água.
   * Devolve visão completa da regeneração do grupo sem misturar unidades de valor.
   */
  function painelRegenerativoCompleto(groupId, opcoes) {
    if (!groupId) throw erro('VALIDATION', 'Informe o groupId.');
    opcoes = opcoes || {};
    var inicio = opcoes.inicio;
    var fim = opcoes.fim || CerradoConfigService.agora();

    var resultado = {
      group_id: groupId,
      periodo: { inicio: inicio, fim: fim },
      
      // 1. Moeda HR (economia regenerativa)
      moeda: null,
      
      // 2. Cerrado em Pé (serviços ambientais)
      cerrado: null,
      
      // 3. Qualidade do Solo (base produtiva)
      solo: null,
      
      // 4. Água (segurança hídrica)
      agua: null,
      
      // 5. Biodiversidade e SAF
      biodiversidade: null,
      
      // 6. Conexões (como as dimensões se relacionam)
      conexoes: {
        praticas_regenerativas_com_moeda: [],
        glebas_saf_com_carbono: [],
        circuitos_agua_com_solo: [],
        alertas_cruzados: []
      }
    };

    // Moeda HR (se módulo ativo)
    try {
      if (typeof CurrencyImpactService !== 'undefined') {
        resultado.moeda = CurrencyImpactService.painel({ groupId: groupId, inicio: inicio, fim: fim });
      }
    } catch (e) {
      LoggingService.warn('painelRegenerativoCompleto: moeda não disponível', e);
    }

    // Cerrado em Pé (se módulo ativo)
    try {
      if (typeof CerradoGovernanceService !== 'undefined') {
        resultado.cerrado = CerradoGovernanceService.dadosDaAssembleia({ group_id: groupId, inicio: inicio, fim: fim });
      }
    } catch (e) {
      LoggingService.warn('painelRegenerativoCompleto: cerrado não disponível', e);
    }

    // Solo (sempre disponível)
    try {
      resultado.solo = integrarQualidadeSolo(groupId);
    } catch (e) {
      LoggingService.warn('painelRegenerativoCompleto: solo falhou', e);
    }

    // Água
    try {
      if (typeof WaterCircuitService !== 'undefined') {
        resultado.agua = integrarMapaAgua(groupId);
      }
    } catch (e) {
      LoggingService.warn('painelRegenerativoCompleto: água não disponível', e);
    }

    // Biodiversidade
    try {
      resultado.biodiversidade = integrarBiodiversidade(groupId);
    } catch (e) {
      LoggingService.warn('painelRegenerativoCompleto: biodiversidade falhou', e);
    }

    // Conexões entre dimensões
    resultado.conexoes = identificarConexoes(groupId, resultado);

    return resultado;
  }

  /**
   * Integra qualidade do solo do grupo (IQS, IQV, tendências).
   */
  function integrarQualidadeSolo(groupId) {
    var propriedades = PropertyRepository.list({ group_id: groupId });
    var plotIds = [];
    propriedades.forEach(function(p) {
      var plots = PlotRepository.list({ property_id: p.id });
      plots.forEach(function(pl) { plotIds.push(pl.id); });
    });

    var amostras = [];
    plotIds.forEach(function(pid) {
      var s = SoilSampleRepository.list({ plot_id: pid });
      amostras = amostras.concat(s);
    });

    var iqs = [];
    amostras.forEach(function(a) {
      try {
        if (typeof SoilQualityIndexService !== 'undefined') {
          var indice = SoilQualityIndexService.integratedIndex({ sample_id: a.id });
          if (indice && indice.integrated_index !== null) iqs.push(indice.integrated_index);
        }
      } catch (e) { /* amostra sem índice */ }
    });

    return {
      amostras_total: amostras.length,
      iqs_medio: iqs.length ? iqs.reduce(function(s, v) { return s + v; }, 0) / iqs.length : null,
      iqs_min: iqs.length ? Math.min.apply(null, iqs) : null,
      iqs_max: iqs.length ? Math.max.apply(null, iqs) : null,
      tendencia: 'a_implementar' // comparar IQS ao longo do tempo
    };
  }

  /**
   * Integra Mapa da Água (circuitos, segurança, alertas).
   */
  function integrarMapaAgua(groupId) {
    var circuitos = WaterCircuitRepository.list({ group_id: groupId });
    var total = circuitos.length;
    var conformes = circuitos.filter(function(c) { 
      return c.safety_status === 'conforme'; 
    }).length;
    var alertas = circuitos.filter(function(c) {
      return c.safety_status === 'nao_conforme';
    });

    return {
      circuitos_total: total,
      circuitos_conformes: conformes,
      conformidade_pct: total ? Math.round(conformes * 100 / total) : null,
      alertas: alertas.length,
      ultima_verificacao: circuitos.length ? circuitos.reduce(function(max, c) {
        var d = new Date(c.last_rotation_date || 0);
        return d > max ? d : max;
      }, new Date(0)).toISOString().slice(0, 10) : null
    };
  }

  /**
   * Integra biodiversidade e SAFs (espécies nativas, estratos, conectividade).
   * NOTA: species_json não existe no schema de AgroforestrySystems. Retorna estrutura
   * informativa sem dados de composição de espécies.
   */
  function integrarBiodiversidade(groupId) {
    var safs = AgroforestryRepository.list({ group_id: groupId });

    // species_json não existe no schema de AgroforestrySystems.
    // Retornar estrutura informativa sem tentar ler campo inexistente.

    return {
      safs_total: safs.length,
      especies_nativas: 'dados_indisponiveis',
      especies_exoticas: 'dados_indisponiveis',
      especies_invasoras_alto_risco: 0,
      diversidade_msg: safs.length + ' SAF(s) cadastrado(s) — detalhamento de espécies a implementar'
    };
  }

  /**
   * Identifica conexões entre as dimensões (práticas que geram HR e conservam carbono,
   * SAFs que melhoram solo e sequestram CO₂, circuitos que reduzem pressão hídrica em nascentes, etc).
   */
  function identificarConexoes(groupId, dados) {
    var conexoes = {
      praticas_regenerativas_com_moeda: [],
      glebas_saf_com_carbono: [],
      circuitos_agua_com_solo: [],
      alertas_cruzados: []
    };

    // 1. Práticas que aparecem tanto na moeda (catálogo HR) quanto no manejo
    if (dados.moeda && dados.moeda.praticas_mais_valorizadas) {
      var praticasHR = dados.moeda.praticas_mais_valorizadas || [];
      var talhoesDoGrupo = {};
      PlotRepository.list({ group_id: groupId }).forEach(function(t) { talhoesDoGrupo[String(t.id)] = true; });
      var praticasManejo = ManagementPracticeRepository.list({}).filter(function(pm) { return talhoesDoGrupo[String(pm.plot_id)] === true; });
      praticasHR.forEach(function(ph) {
        var encontrada = praticasManejo.filter(function(pm) {
          return String(pm.practice_name || '').toLowerCase().indexOf(String(ph.nome || '').toLowerCase()) !== -1;
        });
        if (encontrada.length) {
          conexoes.praticas_regenerativas_com_moeda.push({
            pratica: ph.nome,
            hr_total: ph.hr_total,
            registros_manejo: encontrada.length,
            mensagem: 'Prática valorizada na moeda HR (' + ph.hr_total + ' HR) e registrada ' + 
              encontrada.length + ' vezes no manejo'
          });
        }
      });
    }

    // 2. Glebas de restauração (SAF) que têm inventário de carbono
    if (dados.cerrado && dados.cerrado.glebas_restauracao) {
      try {
        var glebas = NativeAreaRepository.list({ group_id: groupId, area_type: 'restauracao' });
        glebas.forEach(function(g) {
          var inventarios = CarbonInventoryRepository.list({ area_id: g.id });
          if (inventarios.length) {
            var saf = g.plot_id ? AgroforestryRepository.getById(g.plot_id) : null;
            conexoes.glebas_saf_com_carbono.push({
              gleba_id: g.id,
              gleba_nome: g.name,
              area_ha: g.area_ha,
              saf_nome: saf ? saf.name : 'SAF',
              inventarios: inventarios.length,
              mensagem: 'SAF ' + (saf ? saf.name : '') + ' de ' + g.area_ha + ' ha com ' + 
                inventarios.length + ' inventários de carbono'
            });
          }
        });
      } catch (e) { /* módulo não ativo */ }
    }

    // 3. Circuitos de água que passam por talhões com amostra de solo
    if (dados.agua && dados.agua.circuitos_total) {
      var circuitos = WaterCircuitRepository.list({ group_id: groupId });
      circuitos.forEach(function(c) {
        if (c.plot_id) {
          var amostras = SoilSampleRepository.list({ plot_id: c.plot_id });
          if (amostras.length) {
            conexoes.circuitos_agua_com_solo.push({
              circuito_id: c.id,
              circuito_nome: c.name,
              plot_id: c.plot_id,
              amostras: amostras.length,
              mensagem: 'Circuito ' + c.name + ' monitorado com ' + amostras.length + 
                ' amostras de solo (qualidade hídrica ↔ qualidade do solo)'
            });
          }
        }
      });
    }

    // 4. Alertas cruzados (ex: gleba em perda + circuito em alerta + IQS baixo)
    if (dados.cerrado && dados.cerrado.alertas) {
      var alertasCerrado = dados.cerrado.alertas || [];
      alertasCerrado.forEach(function(ac) {
        var mensagens = ['Alerta Cerrado: ' + ac.tipo];
        
        // Verificar se há circuito em alerta na mesma propriedade
        if (dados.agua && dados.agua.alertas > 0) {
          var gleba = NativeAreaRepository.getById(ac.area_id);
          if (gleba && gleba.property_id) {
            var circuitosProblema = WaterCircuitRepository.list({ 
              property_id: gleba.property_id,
              safety_status: 'nao_conforme'
            });
            if (circuitosProblema.length) {
              mensagens.push('+ água em alerta (' + circuitosProblema.length + ' circuitos)');
            }
          }
        }

        if (mensagens.length > 1) {
          conexoes.alertas_cruzados.push({
            area_id: ac.area_id,
            area_nome: ac.area_nome,
            alertas: mensagens,
            prioridade: 'alta',
            mensagem: mensagens.join(' ')
          });
        }
      });
    }

    return conexoes;
  }

  /**
   * Relatório narrativo integrado para apresentação externa (financiador, parceiro, artigo).
   * Texto em linguagem acessível com números agregados.
   */
  function relatorioNarrativoIntegrado(groupId, periodo) {
    var painel = painelRegenerativoCompleto(groupId, periodo);
    var grupo = GroupRepository.getById(groupId);
    var nomeGrupo = grupo ? grupo.name : 'Grupo';

    var paragrafos = [];

    // Apresentação
    paragrafos.push('RELATÓRIO INTEGRADO DE REGENERAÇÃO: ' + nomeGrupo);
    paragrafos.push('Período: ' + (periodo.inicio || 'início') + ' a ' + 
      (periodo.fim || new Date().toISOString().slice(0, 10)));
    paragrafos.push('');

    // Moeda HR
    if (painel.moeda) {
      var m = painel.moeda;
      paragrafos.push('ECONOMIA REGENERATIVA (Moeda HR)');
      paragrafos.push('- Circulação: ' + (m.circulacao_total_hr || 0) + ' HR trocadas em ' + 
        (m.trocas_total || 0) + ' transações');
      paragrafos.push('- Práticas valorizadas: ' + 
        (m.praticas_mais_valorizadas || []).slice(0, 3).map(function(p) { 
          return p.nome; 
        }).join(', '));
      paragrafos.push('- Contas ativas: ' + (m.contas_ativas || 0) + ' de ' + (m.contas_total || 0));
      paragrafos.push('');
    }

    // Cerrado em Pé
    if (painel.cerrado) {
      var c = painel.cerrado;
      paragrafos.push('CONSERVAÇÃO E RESTAURAÇÃO (Cerrado em Pé)');
      paragrafos.push('- Área nativa mantida em pé: ' + (c.area_em_pe_ha || 0).toFixed(2) + ' ha');
      paragrafos.push('- Carbono mantido: ' + (c.carbono_mantido_tco2e || 0).toFixed(2) + 
        ' tCO₂e (equivalente a ' + Math.round((c.carbono_mantido_tco2e || 0) / 0.5) + 
        ' árvores adultas)');
      if (c.area_restauracao_ha) {
        paragrafos.push('- Área em restauração: ' + c.area_restauracao_ha.toFixed(2) + ' ha');
        paragrafos.push('- Carbono sequestrado: ' + (c.carbono_incremento_tco2e || 0).toFixed(2) + ' tCO₂e');
      }
      paragrafos.push('- Recompensa apurada: R$ ' + 
        ((c.direito_centavos || 0) / 100).toFixed(2).replace('.', ','));
      paragrafos.push('');
    }

    // Solo
    if (painel.solo) {
      var s = painel.solo;
      paragrafos.push('QUALIDADE DO SOLO');
      paragrafos.push('- Amostras analisadas: ' + (s.amostras_total || 0));
      if (s.iqs_medio !== null) {
        paragrafos.push('- IQS médio: ' + s.iqs_medio.toFixed(1) + 
          ' (variação: ' + (s.iqs_min || 0).toFixed(1) + ' a ' + (s.iqs_max || 0).toFixed(1) + ')');
      }
      paragrafos.push('');
    }

    // Água
    if (painel.agua) {
      var a = painel.agua;
      paragrafos.push('SEGURANÇA HÍDRICA (Mapa da Água)');
      paragrafos.push('- Circuitos de reúso: ' + (a.circuitos_total || 0));
      paragrafos.push('- Conformidade: ' + (a.conformidade_pct || 0) + '%');
      if (a.alertas > 0) {
        paragrafos.push('- ⚠ Alertas de segurança: ' + a.alertas + ' (requerem ação)');
      }
      paragrafos.push('');
    }

    // Biodiversidade
    if (painel.biodiversidade) {
      var b = painel.biodiversidade;
      paragrafos.push('BIODIVERSIDADE E SISTEMAS AGROFLORESTAIS');
      paragrafos.push('- SAFs implantados: ' + (b.safs_total || 0));
      paragrafos.push('- Espécies nativas: ' + (b.especies_nativas || 0));
      paragrafos.push('- ' + (b.diversidade_msg || ''));
      if (b.especies_invasoras_alto_risco > 0) {
        paragrafos.push('- ⚠ Atenção: ' + b.especies_invasoras_alto_risco + 
          ' espécies exóticas de alto risco de invasão');
      }
      paragrafos.push('');
    }

    // Conexões
    var cx = painel.conexoes;
    if (cx.praticas_regenerativas_com_moeda.length || cx.glebas_saf_com_carbono.length || 
        cx.alertas_cruzados.length) {
      paragrafos.push('INTEGRAÇÃO ENTRE DIMENSÕES');
      
      if (cx.praticas_regenerativas_com_moeda.length) {
        paragrafos.push('- Práticas que geram HR e conservam recursos: ' + 
          cx.praticas_regenerativas_com_moeda.length);
        cx.praticas_regenerativas_com_moeda.slice(0, 2).forEach(function(p) {
          paragrafos.push('  • ' + p.mensagem);
        });
      }

      if (cx.glebas_saf_com_carbono.length) {
        paragrafos.push('- SAFs com monitoramento de carbono: ' + cx.glebas_saf_com_carbono.length);
      }

      if (cx.alertas_cruzados.length) {
        paragrafos.push('- Alertas que requerem ação integrada: ' + cx.alertas_cruzados.length);
        cx.alertas_cruzados.slice(0, 2).forEach(function(a) {
          paragrafos.push('  • ' + a.mensagem);
        });
      }
      paragrafos.push('');
    }

    // Síntese
    paragrafos.push('SÍNTESE');
    paragrafos.push('Este grupo integra economia regenerativa (moeda HR), conservação ambiental ' +
      '(Cerrado em Pé), qualidade do solo, segurança hídrica e biodiversidade em uma abordagem ' +
      'sistêmica. Os dados mostram ' + nomeGrupo + ' avançando em múltiplas frentes da regeneração.');

    return {
      group_id: groupId,
      periodo: periodo,
      texto: paragrafos.join('\n'),
      dados_brutos: painel
    };
  }

  /**
   * Dashboard integrado para análise científica (exporta JSON/CSV para notebook Python).
   * Estrutura compatível com análise_cientifica/src/data_loader.py.
   */
  function exportarParaAnalise(groupId) {
    var painel = painelRegenerativoCompleto(groupId, {});
    
    // Estrutura para análise multivariada
    var dados = {
      metadata: {
        group_id: groupId,
        export_date: new Date().toISOString(),
        modules: {
          moeda_hr: painel.moeda !== null,
          cerrado_em_pe: painel.cerrado !== null,
          solo: painel.solo !== null,
          agua: painel.agua !== null,
          biodiversidade: painel.biodiversidade !== null
        }
      },
      
      // Matriz de variáveis (para PCA, correlação, ANOVA)
      variaveis: [],
      
      // Séries temporais (para análise de tendência)
      series: {
        moeda_circulacao: [],
        carbono_estoque: [],
        iqs_media: [],
        agua_conformidade: []
      },
      
      // Conexões para análise de rede
      rede: {
        nos: [], // entidades (propriedades, glebas, circuitos, contas)
        arestas: [] // relações (troca HR, carbono em gleba, água em talhão)
      }
    };

    // Construir matriz de variáveis (uma linha por propriedade)
    var propriedades = PropertyRepository.list({ group_id: groupId });
    propriedades.forEach(function(prop) {
      var linha = {
        property_id: prop.id,
        property_name: prop.name,
        area_ha: prop.area_ha || 0,
        
        // Moeda
        conta_hr_saldo: 0,
        hr_recebidas: 0,
        hr_enviadas: 0,
        
        // Cerrado
        area_nativa_ha: 0,
        carbono_tco2e: 0,
        recompensa_centavos: 0,
        
        // Solo
        iqs_medio: null,
        amostras_count: 0,
        
        // Água
        circuitos_count: 0,
        agua_conforme: 0,
        
        // Biodiversidade
        safs_count: 0,
        especies_nativas_count: 0
      };

      // Buscar dados de cada dimensão
      try {
        // Moeda HR
        if (typeof CurrencyAccountRepository !== 'undefined') {
          var membros = MemberRepository.list({ property_id: prop.id });
          membros.forEach(function(m) {
            var conta = CurrencyAccountRepository.list({ member_id: m.id })[0];
            if (conta) {
              linha.conta_hr_saldo += conta.balance_hr || 0;
              // Somar transações (simplificado - no real, ler do ledger)
            }
          });
        }

        // Cerrado em Pé
        if (typeof NativeAreaRepository !== 'undefined') {
          var glebas = NativeAreaRepository.list({ property_id: prop.id, status: 'ativa' });
          glebas.forEach(function(g) {
            linha.area_nativa_ha += g.area_ha || 0;
            // Carbono (pegar último inventário)
            if (typeof CarbonService !== 'undefined') {
              var estoque = CarbonService.estoque(g.id, { metodo: 'inventario' });
              if (estoque && estoque.tco2e) {
                linha.carbono_tco2e += estoque.tco2e;
              }
            }
          });
        }

        // Solo
        var plots = PlotRepository.list({ property_id: prop.id });
        var iqsList = [];
        plots.forEach(function(pl) {
          var amostras = SoilSampleRepository.list({ plot_id: pl.id });
          linha.amostras_count += amostras.length;
          amostras.forEach(function(a) {
            if (typeof SoilQualityIndexService !== 'undefined') {
              var indice = SoilQualityIndexService.integratedIndex({ sample_id: a.id });
              if (indice && indice.integrated_index !== null) iqsList.push(indice.integrated_index);
            }
          });
        });
        if (iqsList.length) {
          linha.iqs_medio = iqsList.reduce(function(s, v) { return s + v; }, 0) / iqsList.length;
        }

        // Água
        if (typeof WaterCircuitRepository !== 'undefined') {
          var circuitos = WaterCircuitRepository.list({ property_id: prop.id });
          linha.circuitos_count = circuitos.length;
          linha.agua_conforme = circuitos.filter(function(c) { 
            return c.safety_status === 'conforme'; 
          }).length;
        }

        // SAFs
        var talhoesDaPropriedade = {};
        plots.forEach(function(pl) { talhoesDaPropriedade[String(pl.id)] = true; });
        var safs = AgroforestryRepository.list({ group_id: prop.group_id }).filter(function(x) { return talhoesDaPropriedade[String(x.plot_id)] === true; });
        linha.safs_count = safs.length;
        // species_json não existe no schema: omitir contagem de espécies
        // linha.especies_nativas_count permanece 0

      } catch (e) {
        LoggingService.warn('exportarParaAnalise: erro em ' + prop.id, e);
      }

      dados.variaveis.push(linha);
    });

    return dados;
  }

  /** Regra de não dupla remuneração: confere se um standing_check_id já foi remunerado em RewardClaim. */
  function standingCheckJaRemunerado(standingCheckId) {
    if (!standingCheckId || typeof RewardClaimRepository === 'undefined') return false;
    var apuracoes = RewardClaimRepository.list({});
    return apuracoes.some(function(c) {
      if (c.status !== 'aprovada' && c.status !== 'paga') return false;
      var calcClaim = CurrencyUtil.json(c.calc_json, {});
      return String(c.standing_check_id) === String(standingCheckId) ||
        String(calcClaim.standing_check_id) === String(standingCheckId) ||
        (Array.isArray(calcClaim.standing_check_ids) && calcClaim.standing_check_ids.indexOf(standingCheckId) !== -1);
    });
  }

  return {
    painelRegenerativoCompleto: painelRegenerativoCompleto,
    relatorioNarrativoIntegrado: relatorioNarrativoIntegrado,
    exportarParaAnalise: exportarParaAnalise,
    integrarQualidadeSolo: integrarQualidadeSolo,
    integrarMapaAgua: integrarMapaAgua,
    integrarBiodiversidade: integrarBiodiversidade,
    standingCheckJaRemunerado: standingCheckJaRemunerado
  };
})();

function componentContract_CerradoIntegrationService() {
  return {
    file: 'CerradoIntegrationService.gs',
    status: 'active',
    rootOnly: true,
    dependencies: [
      'CarbonService (opcional)',
      'CurrencyImpactService (opcional)',
      'SoilAssessmentService',
      'WaterCircuitService (opcional)',
      'AgroforestryService',
      'DashboardService'
    ],
    persistence: 'leitura de múltiplos repositories'
  };
}
