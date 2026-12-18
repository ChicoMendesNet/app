/**
 * @file StandingCheckService.gs
 * @description Verificação de permanência de glebas do Cerrado em Pé (CP-03).
 * @responsibilities validarEscrita com deduplicação SHA-256, registrar, situacao (elegível).
 * @integrations QueryService (VALIDADORES_DE_ESCRITA), StandingCheckRepository, NativeAreaRepository, MemberRepository, FireEventRepository, CerradoConfigService.
 * @data StandingChecks (content_hash deduplication).
 * @security content_hash é serverManaged; verificador não pode ser proprietário da gleba (parte).
 * @extension Regra nova: acrescente em validarEscrita e teste.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var StandingCheckService = (function() {

  function erro(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  /** Hash de conteúdo da verificação: o mesmo conteúdo enviado de novo (sinal ruim no campo) vira o mesmo registro. */
  function hashDaVerificacao_(g) {
    return CurrencyUtil.sha256(CurrencyUtil.canonico({
      area_id: g.area_id,
      check_date: g.check_date,
      verifier_user_id: g.verifier_user_id,
      method: g.method,
      result: g.result,
      area_mantida_m2: Number(g.area_mantida_m2),
      fogo_nao_autorizado: CurrencyUtil.verdade(g.fogo_nao_autorizado)
    }));
  }

  /**
   * Validação de escrita de StandingChecks (CP-03).
   * @param {Object} data - dados a gravar (já mesclados: antes + payload)
   * @param {Object} antes - registro existente (null na criação)
   * @param {Object} user - sessão
   * @returns {Object} dados com content_hash, group_id, created_by, created_at
   */
  function validarEscrita(data, antes, user) {
    var g = data || {};
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    // A verificação é evidência do pagamento: depois de gravada não se reescreve. Errou? Registre outra, que passa a valer.
    if (antes) throw erro('FORBIDDEN', 'Verificação registrada não se edita: registre uma nova verificação.');
    // Autoria vem da sessão, nunca do cliente: o verificador é quem grava. Sem isso, a família gravaria a própria
    // verificação pelo CRUD genérico apontando outro verifier_user_id.
    g.verifier_user_id = user.id;
    if (!g.area_id) throw erro('VALIDATION', 'area_id obrigatório.');
    if (!g.check_date) throw erro('VALIDATION', 'check_date obrigatório.');
    if (!g.verifier_user_id) throw erro('VALIDATION', 'verifier_user_id obrigatório.');
    if (!g.method) throw erro('VALIDATION', 'method obrigatório.');
    if (!g.result) throw erro('VALIDATION', 'result obrigatório.');
    if (g.area_mantida_m2 === undefined || g.area_mantida_m2 === null || g.area_mantida_m2 === '') {
      throw erro('VALIDATION', 'area_mantida_m2 obrigatório.');
    }

    // Buscar gleba
    var area = NativeAreaRepository.getById(g.area_id);
    if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada: ' + g.area_id);

    // Quem grava é técnico do grupo ou verificador, e não é parte da gleba (parte, função e permissão).
    CerradoAccessService.exigeVerificadorNaoParte(user, area, 'registrar verificação');

    // Validar area_mantida_m2
    var areaTotal = Number(area.area_ha) * 10000; // converter ha para m²
    var tolerancia = CerradoConfigService.get('TOLERANCIA_AREA_MANTIDA_PCT') || 5;
    var areaMin = areaTotal * (1 - tolerancia / 100);
    var areaMax = areaTotal * (1 + tolerancia / 100);

    var areaMantida = Number(g.area_mantida_m2);
    
    // Se result='em_pe', area_mantida deve ser >= área total (sem tolerância downward)
    if (g.result === 'em_pe' && areaMantida < areaTotal) {
      throw erro('VALIDATION', 'result=em_pe mas area_mantida_m2 (' + areaMantida + ') menor que área da gleba (' + areaTotal + ' m²).');
    }

    // Se result='perda_parcial', area_mantida deve estar entre 0 e área total
    if (g.result === 'perda_parcial' && (areaMantida <= 0 || areaMantida >= areaTotal)) {
      throw erro('VALIDATION', 'result=perda_parcial mas area_mantida_m2 (' + areaMantida + ') fora do intervalo esperado (0 a ' + areaTotal + ' m²).');
    }

    // Se result='perda_total', area_mantida deve ser próxima de 0
    if (g.result === 'perda_total' && areaMantida > (areaTotal * 0.05)) {
      throw erro('VALIDATION', 'result=perda_total mas area_mantida_m2 (' + areaMantida + ') > 5% da área total.');
    }

    // Se geo_status='quarentena', aviso mas permite
    if (area.geo_status === 'quarentena') {
      Logger.log('AVISO: Verificação registrada em gleba com geo_status=quarentena: ' + g.area_id);
    }

    // Preencher campos serverManaged
    g.content_hash = hashDaVerificacao_(g);
    g.group_id = area.group_id;
    g.created_by = user.id;
    g.created_at = CurrencyUtil.iso(CerradoConfigService.agora());

    return g;
  }

  /**
   * Registrar verificação com idempotência por content_hash.
   * @param {Object} payload - dados da verificação
   * @param {Object} sessionToken - token de sessão
   * @returns {Object} {id, duplicado}
   */
  function registrar(payload, sessionToken) {
    var user = SessionService.requireUser();
    var p = payload || {};
    var dados = {
      area_id: p.area_id,
      check_date: p.check_date,
      verifier_user_id: user.id,
      method: p.method,
      result: p.result,
      area_mantida_m2: p.area_mantida_m2,
      fogo_nao_autorizado: CurrencyUtil.verdade(p.fogo_nao_autorizado)
    };

    // Quem já registrou o mesmo conteúdo: devolve o registro, sem segunda linha. Só vale para a gleba que o usuário pode verificar.
    var area = dados.area_id ? NativeAreaRepository.getById(dados.area_id) : null;
    if (area) CerradoAccessService.exigeVerificadorNaoParte(user, area, 'registrar verificação');
    var existente = StandingCheckRepository.list({ content_hash: hashDaVerificacao_(dados) })[0];
    if (existente) return { id: existente.id, duplicado: true };

    // Criar novo via QueryService (aplica validadores, escopo, auditoria)
    dados.notes = p.notes || '';
    var novo = QueryService.create('standing_checks', dados, user);
    return { id: novo.id, duplicado: false };
  }

  /**
   * Janela do período em milissegundos. {inicio, fim} vale mais que {ano} (o painel passa os dois); sem nada, o ano corrente.
   * O fim em data pura (AAAA-MM-DD) inclui o dia inteiro.
   */
  function janela_(periodo) {
    var p = periodo || {};
    var inicio, fim;
    if (p.inicio && p.fim) {
      inicio = p.inicio;
      fim = p.fim;
    } else {
      var ano = p.ano || new Date(CerradoConfigService.agora()).getFullYear();
      inicio = ano + '-01-01';
      fim = ano + '-12-31';
    }
    var fimMs = CurrencyUtil.ms(fim);
    if (typeof fim === 'string' && fim.length === 10) fimMs += 24 * 60 * 60 * 1000 - 1;
    return { inicioMs: CurrencyUtil.ms(inicio), fimMs: fimMs };
  }

  /**
   * Situação da gleba no período: elegível, fogo_nao_autorizado, verificações.
   * @param {string} areaId - ID da gleba
   * @param {Object} periodo - {ano} ou {inicio, fim}
   * @returns {Object} {situacao, elegivel_m2, fogo_nao_autorizado, verificacoes, alertas, explicacao}
   */
  function situacao(areaId, periodo) {
    var area = NativeAreaRepository.getById(areaId);
    if (!area) throw erro('NOT_FOUND', 'Gleba não encontrada: ' + areaId);

    var janela = janela_(periodo);
    var dentro = function(valor) {
      var t = CurrencyUtil.ms(valor);
      return !isNaN(t) && t >= janela.inicioMs && t <= janela.fimMs;
    };

    // Gleba em quarentena: a verificação não vale até a liberação da coordenada (o painel mostra "aguardando visita").
    if (area.geo_status === 'quarentena') {
      return {
        situacao: 'sem_verificacao', elegivel_m2: 0, fogo_nao_autorizado: false, verificacoes: [], alertas: [],
        explicacao: 'Gleba em quarentena: nenhuma verificação vale até a liberação da coordenada'
      };
    }

    // Verificações do período
    var verificacoes = StandingCheckRepository.list({ area_id: areaId }).filter(function(v) { return dentro(v.check_date); });

    // 1. Se não há verificações válidas, retornar sem_verificacao
    if (verificacoes.length === 0) {
      return {
        situacao: 'sem_verificacao',
        elegivel_m2: 0,
        fogo_nao_autorizado: false,
        verificacoes: [],
        alertas: [],
        explicacao: 'Nenhuma verificação válida no período (L08)'
      };
    }

    // 2. Ordenar por check_date DESC e pegar última
    verificacoes.sort(function(a, b) {
      return CurrencyUtil.ms(b.check_date) - CurrencyUtil.ms(a.check_date);
    });
    var ultima = verificacoes[0];

    // 3. Determinar situacao e elegivel_m2 com base no result
    var situacao, elegivel_m2;
    var areaTotal = Number(area.area_ha) * 10000;

    if (ultima.result === 'perda_total') {
      situacao = 'perda_total';
      elegivel_m2 = 0;
    } else if (ultima.result === 'perda_parcial') {
      situacao = 'perda_parcial';
      elegivel_m2 = Number(ultima.area_mantida_m2);
    } else if (ultima.result === 'em_pe') {
      situacao = 'em_pe';
      elegivel_m2 = areaTotal;
    } else {
      situacao = 'desconhecido';
      elegivel_m2 = 0;
    }

    // 4. Verificar fogo_nao_autorizado baseado em FireEvents e ExternalAlerts, não no campo armazenado da verificação
    var fogoNaoAutorizado = false;

    // a. Buscar FireEvents da gleba no período
    if (area.property_id) {
      var fogos = FireEventRepository.list({ property_id: area.property_id }).filter(function(f) { return dentro(f.event_date); });

      for (var i = 0; i < fogos.length; i++) {
        var fogo = fogos[i];
        if (CurrencyUtil.verdade(fogo.controlled)) {
          // Fogo controlado sem authorization_ref OU sem authorization_checked_by = não autorizado (L11)
          var authRef = String(fogo.authorization_ref || '').trim();
          var authChecked = String(fogo.authorization_checked_by || '').trim();
          
          // String vazia = não autorizado
          if (authRef === '' || authRef === 'null' || authRef === 'undefined') {
            fogoNaoAutorizado = true;
            break;
          }
          
          if (authChecked === '' || authChecked === 'null' || authChecked === 'undefined') {
            fogoNaoAutorizado = true;
            break;
          }
          
          // Verificar se authorization_valid_until está vencida (3 anos da emissão)
          if (fogo.authorization_valid_until) {
            var validUntil = CurrencyUtil.ms(fogo.authorization_valid_until);
            if (!isNaN(validUntil) && validUntil < CerradoConfigService.agora()) {
              fogoNaoAutorizado = true;
              break;
            }
          }
        } else {
          // Fogo NÃO controlado = não autorizado
          fogoNaoAutorizado = true;
          break;
        }
      }
    }

    // b. Buscar ExternalAlerts da gleba no período com alert_type='fogo'
    var alertas = [];
    if (!fogoNaoAutorizado) {
      var todosAlertas = ExternalAlertRepository.list({ area_id: areaId });
      alertas = todosAlertas.filter(function(a) { return dentro(a.alert_date); });

      for (var j = 0; j < alertas.length; j++) {
        if (alertas[j].alert_type === 'fogo' && !alertas[j].resolved) {
          fogoNaoAutorizado = true;
          break;
        }
      }
    }

    return {
      situacao: situacao,
      elegivel_m2: elegivel_m2,
      fogo_nao_autorizado: fogoNaoAutorizado,
      verificacoes: verificacoes,
      alertas: alertas,
      explicacao: ''
    };
  }

  function doisDigitos_(n) { return (n < 10 ? '0' : '') + n; }

  /**
   * Janela da visita da seca no ano de `hoje` (CP_VISITA_SECA {mes_inicio, mes_fim}), ou null se desligada ou mal configurada.
   * As bordas são datas ISO (dia 1 do mês de início ao último dia do mês de fim), lidas por CurrencyUtil.ms como check_date.
   */
  function janelaSeca_(hoje) {
    var cfg = CerradoConfigService.get('VISITA_SECA');
    if (!cfg) return null;
    var ini = Number(cfg.mes_inicio), fim = Number(cfg.mes_fim);
    if (!(ini >= 1 && ini <= 12 && fim >= ini && fim <= 12) || Math.floor(ini) !== ini || Math.floor(fim) !== fim) return null;
    var ano = hoje.getFullYear();
    var ultimoDia = new Date(ano, fim, 0).getDate();
    var inicio = ano + '-' + doisDigitos_(ini) + '-01';
    var termino = ano + '-' + doisDigitos_(fim) + '-' + doisDigitos_(ultimoDia);
    return { inicio: inicio, fim: termino, inicioMs: CurrencyUtil.ms(inicio), fimMs: CurrencyUtil.ms(termino) + 86400000 - 1 };
  }

  /**
   * Pendências de verificação. Dois motivos:
   * - 'prazo': tempo sem verificação > DIAS_SEM_VERIFICACAO_PENDENCIA;
   * - 'visita_da_seca': hoje está na janela CP_VISITA_SECA e a gleba não tem verificação desde o início da janela
   *   (o fogo é o principal risco à permanência no Cerrado e se concentra na seca).
   * dias_em_pendencia conta desde que a pendência nasceu (passado o limiar, ou desde o início da janela): é ele que o
   * painel compara com CP_PRAZO_VERIFICACAO_DIAS.
   * @param {string} groupId - ID do grupo
   * @param {Object} opcoes - opções de filtro
   * @returns {Array} [{area_id, area_nome, ultima_verificacao, dias_sem_verificacao, motivo, dias_em_pendencia, visita_da_seca, janela_seca}]
   */
  function pendenciasVerificacao(groupId, opcoes) {
    var o = opcoes || {};

    // Buscar glebas ativas do grupo (geo_status = 'valida' ou 'em_analise', não 'cancelado')
    var glebas = NativeAreaRepository.list({ group_id: groupId });
    glebas = glebas.filter(function(g) {
      return g.status === 'ativa' && (!g.geo_status || g.geo_status === 'valida' || g.geo_status === 'em_analise');
    });

    var limiarDias = CerradoConfigService.get('DIAS_SEM_VERIFICACAO_PENDENCIA') || 180;
    var hoje = new Date(CerradoConfigService.agora());
    var janela = janelaSeca_(hoje);
    var naJanela = !!janela && hoje.getTime() >= janela.inicioMs && hoje.getTime() <= janela.fimMs;
    var pendencias = [];

    for (var i = 0; i < glebas.length; i++) {
      var gleba = glebas[i];
      
      // Buscar última verificação
      var verificacoes = StandingCheckRepository.list({ area_id: gleba.id });
      verificacoes.sort(function(a, b) {
        return CurrencyUtil.ms(b.check_date) - CurrencyUtil.ms(a.check_date);
      });

      var ultimaVerificacao = null;
      var diasSemVerificacao = 0;

      if (verificacoes.length > 0) {
        ultimaVerificacao = verificacoes[0].check_date;
        var dataUltima = new Date(ultimaVerificacao);
        diasSemVerificacao = Math.floor((hoje - dataUltima) / (1000 * 86400));
      } else {
        // Sem verificação alguma: usar created_at da gleba
        var dataCriacao = new Date(gleba.created_at || hoje);
        diasSemVerificacao = Math.floor((hoje - dataCriacao) / (1000 * 86400));
      }

      var porPrazo = diasSemVerificacao > limiarDias;
      var porSeca = naJanela && (!ultimaVerificacao || CurrencyUtil.ms(ultimaVerificacao) < janela.inicioMs);
      if (porPrazo || porSeca) {
        var diasEmPendencia = porPrazo
          ? diasSemVerificacao - limiarDias
          : Math.floor((hoje.getTime() - janela.inicioMs) / (1000 * 86400));
        pendencias.push({
          area_id: gleba.id,
          area_nome: gleba.name || gleba.id,
          ultima_verificacao: ultimaVerificacao,
          dias_sem_verificacao: diasSemVerificacao,
          motivo: porPrazo ? 'prazo' : 'visita_da_seca',
          dias_em_pendencia: diasEmPendencia,
          visita_da_seca: porSeca,
          janela_seca: porSeca ? { inicio: janela.inicio, fim: janela.fim } : null
        });
      }
    }

    // Ordenar por dias_sem_verificacao DESC (mais antiga primeiro)
    pendencias.sort(function(a, b) {
      return b.dias_sem_verificacao - a.dias_sem_verificacao;
    });

    return pendencias;
  }

  return {
    validarEscrita: validarEscrita,
    registrar: registrar,
    situacao: situacao,
    pendenciasVerificacao: pendenciasVerificacao
  };
})();

function componentContract_StandingCheckService() {
  return {
    file: 'StandingCheckService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
