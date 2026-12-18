/**
 * @file NativeAreaService.gs
 * @description Validação geográfica de glebas (G1 a G8 da §1.3) e liberação de quarentena.
 * @responsibilities validarEscrita() com G1-G8, apiCerradoLiberarGleba, apiCerradoQuarentena.
 * @integrations QueryService (VALIDADORES_DE_ESCRITA), NativeAreaRepository, PropertyRepository, CerradoConfigService.
 * @data NativeAreas (geo_status, geo_issues_json recalculados).
 * @security geo_status e geo_issues_json são serverManaged; só TÉCNICO não-parte libera quarentena.
 * @extension Regra nova: acrescente em validarEscrita com código Gx e teste.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var NativeAreaService = (function() {

  var AREA_TYPES = ['conservacao', 'restauracao'];
  var PHYTOPHYSIOGNOMY = ['mata_ciliar', 'mata_de_galeria', 'mata_seca', 'cerradao', 'cerrado_sentido_restrito',
    'parque_de_cerrado', 'campo_de_murundu', 'palmeiral', 'vereda', 'campo_sujo', 'campo_limpo', 'campo_rupestre'];
  var LEGAL_STATUS = ['app', 'reserva_legal', 'excedente', 'nao_informado'];
  var UC_REF = ['nenhuma', 'apa_planalto_central', 'apa_sao_bartolomeu', 'amortecimento_aguas_emendadas', 'outra'];
  var STATUS = ['ativa', 'encerrada'];
  var GEO_STATUS = ['valida', 'quarentena'];

  function erro(code, message) {
    var e = new Error(message);
    e.code = code;
    return e;
  }

  function assertEnum_(campo, valor, validos) {
    if (valor === undefined || valor === null || valor === '') return;
    if (validos.indexOf(valor) === -1) throw erro('VALIDATION', 'Valor inválido em ' + campo + ': ' + valor);
  }

  /** Distância haversine em metros (raio médio da Terra 6.371.008,8 m). */
  function haversine(lat1, lon1, lat2, lon2) {
    var R = 6371008.8;
    var dLat = (lat2 - lat1) * Math.PI / 180;
    var dLon = (lon2 - lon1) * Math.PI / 180;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
    var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  }

  /** Ponto dentro de polígono (ray casting, anel [lon, lat]). */
  function pontoNoPoligono(lon, lat, anel) {
    var dentro = false;
    for (var i = 0, j = anel.length - 1; i < anel.length; j = i++) {
      var xi = anel[i][0], yi = anel[i][1];
      var xj = anel[j][0], yj = anel[j][1];
      var cruzou = ((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi);
      if (cruzou) dentro = !dentro;
    }
    return dentro;
  }

  /** Área de polígono em m² (projeção equirretangular local). */
  function areaPoligono(anel, latMedia) {
    var areaGraus = 0;
    for (var i = 0; i < anel.length - 1; i++) {
      areaGraus += anel[i][0] * anel[i + 1][1] - anel[i + 1][0] * anel[i][1];
    }
    areaGraus = Math.abs(areaGraus) / 2;
    // 1 grau lon ~ 111.320 * cos(lat) metros; 1 grau lat ~ 110.540 m
    var m2PorGrau2 = 111320 * Math.cos(latMedia * Math.PI / 180) * 110540;
    return areaGraus * m2PorGrau2;
  }

  function dataAnos(data) {
    if (!data) return null;
    var d = typeof data === 'string' ? new Date(data) : data;
    if (isNaN(d)) return null;
    return d.getTime() / (1000 * 86400 * 365.25);
  }

  /**
   * Avaliação geográfica e de consistência de um registro (mesclado anterior + data).
   * Devolve { geo_status, issues: [{regra, tipo, mensagem}] }.
   * tipo='bloqueio' para G2, G3, G4(área/ponto fora) → quarentena
   * tipo='recusa' para G1, G4(anel aberto/< 4 posições), G5, G6, G7, G8 → VALIDATION
   */
  function avaliar(gleba, propriedade) {
    var g = gleba || {};
    var prop = propriedade || {};
    var issues = [];
    function bloqueio(regra, mensagem) { issues.push({ regra: regra, tipo: 'bloqueio', mensagem: mensagem }); }
    function recusa(regra, mensagem) { issues.push({ regra: regra, tipo: 'recusa', mensagem: mensagem }); }
    function aviso(regra, mensagem) { issues.push({ regra: regra, tipo: 'aviso', mensagem: mensagem }); }

    // G1: lat/lon numéricos e dentro de [-90,90]/[-180,180]
    var lat = Number(g.latitude);
    var lon = Number(g.longitude);
    if (isNaN(lat) || isNaN(lon)) {
      recusa('G1', 'G1: Latitude e longitude precisam ser números.');
    } else if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
      recusa('G1', 'G1: Latitude fora de -90 a 90 ou longitude fora de -180 a 180.');
    }

    // G2: ponto dentro de CP_LIMITES_GEO
    if (!isNaN(lat) && !isNaN(lon)) {
      var limites = CerradoConfigService.get('LIMITES_GEO') || {};
      if (limites.lat_min !== undefined && limites.lat_max !== undefined &&
          limites.lon_min !== undefined && limites.lon_max !== undefined) {
        if (lat < limites.lat_min || lat > limites.lat_max || lon < limites.lon_min || lon > limites.lon_max) {
          bloqueio('G2', 'Coordenada fora do envelope geográfico do programa.');
        }
      }
    }

    // G3: distância haversine da propriedade > CP_RAIO_PROPRIEDADE_KM → quarentena
    if (!isNaN(lat) && !isNaN(lon) && prop.latitude && prop.longitude) {
      var propLat = Number(prop.latitude);
      var propLon = Number(prop.longitude);
      if (!isNaN(propLat) && !isNaN(propLon)) {
        var distM = haversine(lat, lon, propLat, propLon);
        var raioKm = CerradoConfigService.get('RAIO_PROPRIEDADE_KM') || 5;
        if (distM > raioKm * 1000) {
          bloqueio('G3', 'A gleba está a ' + (distM / 1000).toFixed(2) + ' km da propriedade (máximo ' + raioKm + ' km).');
        }
      }
    } else if (!prop.latitude || !prop.longitude) {
      aviso('G3', 'Propriedade sem coordenada: não foi possível conferir a distância.');
    }

    // G4: polygon_geojson
    if (g.polygon_geojson) {
      var geojson;
      try {
        geojson = typeof g.polygon_geojson === 'string' ? JSON.parse(g.polygon_geojson) : g.polygon_geojson;
      } catch (e) {
        recusa('G4', 'polygon_geojson inválido: não é JSON válido.');
      }
      if (geojson) {
        if (geojson.type !== 'Polygon' || !geojson.coordinates || !geojson.coordinates[0]) {
          recusa('G4', 'polygon_geojson precisa ser um Polygon GeoJSON.');
        } else {
          var anel = geojson.coordinates[0];
          if (anel.length < 4) {
            recusa('G4', 'Polígono precisa ter pelo menos 4 posições (anel fechado).');
          } else {
            var primeiro = anel[0];
            var ultimo = anel[anel.length - 1];
            if (primeiro[0] !== ultimo[0] || primeiro[1] !== ultimo[1]) {
              recusa('G4', 'Anel do polígono não está fechado (primeira posição ≠ última).');
            }
            // Ponto fora do polígono
            if (!isNaN(lat) && !isNaN(lon) && !pontoNoPoligono(lon, lat, anel)) {
              bloqueio('G4', 'O ponto informado (lat/lon) não cai dentro do polígono.');
            }
            // Área diferente de area_ha em mais de CP_TOLERANCIA_AREA_PCT
            var latMedia = anel.reduce(function(s, p) { return s + p[1]; }, 0) / anel.length;
            var areaM2 = areaPoligono(anel, latMedia);
            var areaHa = areaM2 / 10000;
            var informada = Number(g.area_ha);
            if (!isNaN(informada) && informada > 0) {
              var difPct = Math.abs(areaHa - informada) / informada * 100;
              var tol = CerradoConfigService.get('TOLERANCIA_AREA_PCT') || 10;
              if (difPct > tol) {
                bloqueio('G4', 'Área do polígono (' + areaHa.toFixed(2) + ' ha) difere de area_ha (' + informada + ' ha) em ' +
                  difPct.toFixed(1) + '% (tolerância ' + tol + '%).');
              }
            }
          }
        }
      }
    }

    // G5: soma area_ha das glebas ativas da propriedade não passa Properties.area_ha
    // (conferido fora, na validarEscrita, porque precisa listar todas as glebas)

    // G6: restauracao exige plot_id; conservacao exige baseline_cover_pct e baseline_date
    if (g.area_type === 'restauracao' && !g.plot_id) {
      recusa('G6', 'Gleba de restauração exige plot_id (canteiro ou talhão do SAF).');
    }
    if (g.area_type === 'conservacao') {
      if (g.baseline_cover_pct === undefined || g.baseline_cover_pct === null || g.baseline_cover_pct === '') {
        recusa('G6', 'Gleba de conservação exige baseline_cover_pct (cobertura inicial de 0 a 100).');
      } else {
        var cov = Number(g.baseline_cover_pct);
        if (isNaN(cov) || cov < 0 || cov > 100) {
          recusa('G6', 'baseline_cover_pct precisa estar entre 0 e 100.');
        }
      }
      if (!g.baseline_date) {
        recusa('G6', 'Gleba de conservação exige baseline_date.');
      }
    }

    // G7 (L12): campo_de_murundu exige legal_status = app
    if (g.phytophysiognomy === 'campo_de_murundu' && g.legal_status !== 'app') {
      recusa('G7', 'Campo de murundu é APP no DF (Lei distrital 6.520/2020): legal_status precisa ser "app".');
    }

    // G8 (L13): conservacao exige sem_intervencao_desde >= 5 anos antes de baseline_date (remanescente)
    if (g.area_type === 'conservacao' && g.sem_intervencao_desde && g.baseline_date) {
      var anosIntervencao = dataAnos(g.sem_intervencao_desde);
      var anosBase = dataAnos(g.baseline_date);
      if (anosIntervencao !== null && anosBase !== null) {
        var difAnos = anosBase - anosIntervencao;
        if (difAnos < 5) {
          recusa('G8', 'Gleba de conservação exige remanescente: sem_intervencao_desde precisa ser pelo menos 5 anos antes de baseline_date. ' +
            'Considere cadastrar como "restauracao".');
        }
      }
    }

    var recusas = issues.filter(function(i) { return i.tipo === 'recusa'; });
    var bloqueios = issues.filter(function(i) { return i.tipo === 'bloqueio'; });
    // Recusas impedem criação; bloqueios vão para quarentena
    return { geo_status: (recusas.length ? 'invalida' : (bloqueios.length ? 'quarentena' : 'valida')), issues: issues };
  }

  /**
   * Chamada pelo QueryService.create/update antes de gravar (D-30).
   * Recebe os dados já sanitizados e o registro anterior (na atualização); devolve os dados com geo_status e geo_issues_json.
   */
  function validarEscrita(data, antes) {
    var mesclado = Object.assign({}, antes || {}, data);
    var propriedade = mesclado.property_id ? PropertyRepository.getById(mesclado.property_id) : null;
    if (!propriedade) throw erro('VALIDATION', 'Informe a propriedade da gleba.');
    if (!propriedade.group_id) throw erro('VALIDATION', 'A propriedade da gleba não tem grupo.');

    assertEnum_('area_type', mesclado.area_type, AREA_TYPES);
    assertEnum_('phytophysiognomy', mesclado.phytophysiognomy, PHYTOPHYSIOGNOMY);
    assertEnum_('legal_status', mesclado.legal_status, LEGAL_STATUS);
    assertEnum_('uc_ref', mesclado.uc_ref, UC_REF);
    assertEnum_('status', mesclado.status, STATUS);

    // G5: soma das áreas não passa Properties.area_ha
    var idAtual = mesclado.id;
    var glebas = NativeAreaRepository.list({ property_id: propriedade.id, status: 'ativa' });
    var somaArea = glebas.reduce(function(s, g) {
      if (g.id === idAtual) return s;
      return s + (Number(g.area_ha) || 0);
    }, 0);
    somaArea += Number(mesclado.area_ha) || 0;
    var propArea = Number(propriedade.area_ha) || 0;
    if (somaArea > propArea) {
      throw erro('VALIDATION', 'G5: A soma das áreas das glebas ativas (' + somaArea.toFixed(2) + ' ha) passa a área da propriedade (' +
        propArea.toFixed(2) + ' ha).');
    }

    // Mudar lat/lon/polygon_geojson/area_ha refaz a validação, mesmo se liberada
    var mudouGeo = antes && (data.latitude !== undefined || data.longitude !== undefined ||
                              data.polygon_geojson !== undefined || data.area_ha !== undefined);

    var resultado = avaliar(mesclado, propriedade);
    
    // Recusas (geo_status 'invalida') impedem a gravação
    var recusas = resultado.issues.filter(function(i) { return i.tipo === 'recusa'; });
    if (recusas.length || resultado.geo_status === 'invalida') {
      throw erro('VALIDATION', 'Gleba com problemas (' + recusas.map(function(b) { return b.regra; }).join(', ') + '): ' +
        recusas.map(function(b) { return b.mensagem; }).join(' '));
    }

    data.group_id = propriedade.group_id;
    data.geo_status = resultado.geo_status;
    data.geo_issues_json = JSON.stringify(resultado.issues);

    // Mudou geometria de gleba liberada: volta à quarentena
    if (mudouGeo && antes && antes.cleared_by) {
      var novoResultado = avaliar(mesclado, propriedade);
      if (novoResultado.geo_status === 'quarentena') {
        data.geo_status = 'quarentena';
        data.geo_issues_json = JSON.stringify(novoResultado.issues);
        data.cleared_by = null;
        data.cleared_at = null;
        data.clear_reason = null;
      }
    }

    return data;
  }

  /**
   * Libera gleba em quarentena (só TÉCNICO não-parte ou verificador não-parte).
   * @param {string} id
   * @param {string} justificativa
   * @param {Object} user - sessão (passada por endpoint)
   */
  function liberarGleba(id, justificativa, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    if (!id) throw erro('VALIDATION', 'Informe o id da gleba.');
    if (!justificativa || String(justificativa).trim().length < 10) {
      throw erro('VALIDATION', 'Informe a justificativa da liberação (pelo menos 10 caracteres).');
    }

    var gleba = NativeAreaRepository.getById(id);
    if (!gleba) throw erro('NOT_FOUND', 'Gleba não encontrada.');
    // Técnico que atende o grupo da gleba ou verificador do grupo, e que não é parte (CerradoAccessService).
    CerradoAccessService.exigeVerificadorNaoParte(user, gleba, 'liberar a quarentena');
    if (gleba.geo_status !== 'quarentena') throw erro('VALIDATION', 'Gleba não está em quarentena.');

    var atualizado = NativeAreaRepository.update(id, {
      geo_status: 'valida',
      cleared_by: user.id,
      cleared_at: CurrencyUtil.iso(CerradoConfigService.agora()),
      clear_reason: justificativa
    });

    AuditService.record('UPDATE', 'NativeAreas', id, { action: 'LIBERAR_QUARENTENA', justificativa: justificativa }, user.id);
    return atualizado;
  }

  /**
   * Lista glebas em quarentena do grupo, com códigos e mensagens.
   * @param {string} groupId
   * @param {Object} user - sessão
   */
  function listarQuarentena(groupId, user) {
    if (!user) throw erro('FORBIDDEN', 'Sessão inválida.');
    if (!groupId) throw erro('VALIDATION', 'Informe o groupId.');

    var userGroups = (user.groupIds || []).map(String);
    if (user.role_code !== 'ADMIN' && userGroups.indexOf(String(groupId)) === -1) {
      throw erro('FORBIDDEN', 'Grupo fora do seu escopo.');
    }

    var glebas = NativeAreaRepository.list({ group_id: groupId, geo_status: 'quarentena' });
    return glebas.map(function(g) {
      var issues = [];
      try {
        issues = JSON.parse(g.geo_issues_json || '[]');
      } catch (e) { /* issues vazio */ }
      return {
        id: g.id,
        property_id: g.property_id,
        name: g.name,
        area_ha: g.area_ha,
        geo_status: g.geo_status,
        issues: issues,
        created_at: g.created_at
      };
    });
  }

  return {
    AREA_TYPES: AREA_TYPES,
    PHYTOPHYSIOGNOMY: PHYTOPHYSIOGNOMY,
    LEGAL_STATUS: LEGAL_STATUS,
    UC_REF: UC_REF,
    avaliar: avaliar,
    validarEscrita: validarEscrita,
    liberarGleba: liberarGleba,
    listarQuarentena: listarQuarentena
  };
})();

function componentContract_NativeAreaService() {
  return {
    file: 'NativeAreaService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
