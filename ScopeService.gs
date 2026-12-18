/**
 * @file ScopeService.gs
 * @description Controle de visibilidade e gravação de dados por produtor e grupo.
 *   ADMIN vê tudo. PRODUTOR vê o que é seu (owner) e/ou do seu grupo, conforme SCHEMA_META.scoped.
 *   TECNICO vê os registros dos grupos que atende. Outros papéis não acessam dados de domínio.
 * @integrations SchemaService (SCHEMA_META), SessionService, AuditService.
 * @security Falha fechada: papel desconhecido, sem grupo ou registro fora do escopo recebem FORBIDDEN.
 *   Registros antigos sem owner_user_id ficam visíveis só para ADMIN e TECNICO até serem migrados.
 */
var ScopeService = (function() {

  function forbidden(message) {
    var error = new Error(message || 'Acesso negado: registro fora do seu escopo.');
    error.code = 'FORBIDDEN';
    return error;
  }

  function groupIds(session) {
    if (session.groupIds && session.groupIds.length) return session.groupIds.map(String);
    return session.groupId ? [String(session.groupId)] : [];
  }

  function usesOwner(scope) { return scope === 'owner' || scope === 'both'; }
  function usesGroup(scope) { return scope === 'group' || scope === 'both'; }

  /**
   * Referências de cada aba para a entidade apontada (prompts.md §2, D-02). Toda referência preenchida
   * precisa existir e estar no escopo de quem grava: sem isso, um registro de um grupo entra no laudo de outro.
   */
  var REFERENCIAS_ESCOPADAS = {
    Plots: { property_id: 'properties' },
    AgroforestrySystems: { plot_id: 'plots' },
    Tasks: { plot_id: 'plots' },
    SoilSamples: { plot_id: 'plots' },
    HarvestRecords: { plot_id: 'plots' },
    SoilLayers: { sample_id: 'soil_samples' },
    ChemicalAnalyses: { sample_id: 'soil_samples' },
    PhysicalAnalyses: { sample_id: 'soil_samples' },
    BiologicalAnalyses: { sample_id: 'soil_samples' },
    VisualAssessments: { plot_id: 'plots', reference_plot_id: 'plots' },
    FieldObservations: { assessment_id: 'visual_assessments' },
    ManagementPractices: { plot_id: 'plots' },
    FireEvents: { plot_id: 'plots' },
    Recommendations: { plot_id: 'plots', assessment_id: 'visual_assessments' },
    WaterCircuits: { property_id: 'properties', receiver_plot_id: 'plots' },
    NativeAreas: { property_id: 'properties', plot_id: 'plots' }
  };

  /**
   * TÉCNICO em entidade de escopo 'owner' (sem group_id): o registro é do grupo de um talhão (ou propriedade)
   * que ele atende. Sem talhão nem propriedade resolvíveis, nega (falha fechada).
   */
  function grupoAtendido_(record, session) {
    var talhaoId = record.plot_id;
    if (!talhaoId && record.assessment_id) {
      var avaliacao = VisualAssessmentRepository.getById(record.assessment_id);
      talhaoId = avaliacao && avaliacao.plot_id;
    }
    var grupo = null;
    if (talhaoId) {
      var talhao = PlotRepository.getById(talhaoId);
      grupo = talhao && talhao.group_id;
    } else if (record.property_id) {
      var propriedade = PropertyRepository.getById(record.property_id);
      grupo = propriedade && propriedade.group_id;
    }
    return !!grupo && groupIds(session).indexOf(String(grupo)) !== -1;
  }

  /** Filtros aplicados em list(): ADMIN sem filtro; PRODUTOR e TECNICO restritos. */
  function getScopeFilters(entity, session) {
    if (!session) throw forbidden('Sessão inválida.');
    var role = session.role_code;
    if (role === 'ADMIN') return {};
    if (role !== 'PRODUTOR' && role !== 'TECNICO') throw forbidden('Papel sem acesso a dados: ' + (role || '(vazio)'));

    var scope = SchemaService.scopeOf(SchemaService.sheetForEntity(entity));
    var filters = {};
    if (!scope) return filters;

    if (role === 'TECNICO') {
      if (usesGroup(scope)) filters.group_id = { in: groupIds(session) };
      return filters;
    }
    if (usesOwner(scope)) filters.owner_user_id = session.id;
    if (usesGroup(scope)) filters.group_id = { in: groupIds(session) };
    return filters;
  }

  /** Checa se o usuário pode alterar/ler um registro já carregado. */
  function assertScope(entity, record, session) {
    if (!session) throw forbidden('Sessão inválida.');
    if (!record) {
      var missing = new Error('Registro não encontrado.');
      missing.code = 'NOT_FOUND';
      throw missing;
    }
    if (session.role_code === 'ADMIN') return;
    var scope = SchemaService.scopeOf(SchemaService.sheetForEntity(entity));
    if (!scope) return;

    var ok = true;
    if (session.role_code === 'PRODUTOR' && usesOwner(scope)) {
      ok = ok && String(record.owner_user_id || '') === String(session.id);
    }
    if (session.role_code === 'TECNICO' && scope === 'owner') {
      ok = ok && grupoAtendido_(record, session);
    }
    if (usesGroup(scope)) {
      ok = ok && groupIds(session).indexOf(String(record.group_id || '')) !== -1;
    }
    if (!ok) {
      AuditService.record('SCOPE_VIOLATION', entity, record.id, { reason: 'out_of_scope' }, session.id);
      throw forbidden();
    }
  }

  /** Preenche owner_user_id e group_id na criação e valida o grupo informado. */
  function stampOwnership(entity, data, session) {
    var sheet = SchemaService.sheetForEntity(entity);
    var scope = SchemaService.scopeOf(sheet);
    if (!scope) return data;
    if (usesOwner(scope)) data.owner_user_id = session.id;
    if (usesGroup(scope)) {
      var allowed = groupIds(session);
      if (!data.group_id) data.group_id = allowed[0] || '';
      if (session.role_code !== 'ADMIN' && allowed.indexOf(String(data.group_id)) === -1) {
        throw forbidden('Grupo fora do seu escopo.');
      }
    }
    return data;
  }

  /**
   * Lista: TÉCNICO só vê as linhas de entidade 'owner' que pertencem aos seus grupos (o filtro do repositório não
   * alcança essas abas, que não têm group_id). Os outros papéis já foram filtrados em getScopeFilters.
   */
  function filterRows(entity, rows, session) {
    if (!session || session.role_code !== 'TECNICO') return rows;
    var scope = SchemaService.scopeOf(SchemaService.sheetForEntity(entity));
    if (scope !== 'owner') return rows;
    return rows.filter(function(row) { return grupoAtendido_(row, session); });
  }

  /** Cada referência preenchida precisa existir (VALIDATION) e estar no escopo de quem grava (assertScope). */
  function assertReferences(sheet, data, session) {
    var mapa = REFERENCIAS_ESCOPADAS[sheet] || {};
    Object.keys(mapa).forEach(function(campo) {
      var valor = data[campo];
      if (valor === undefined || valor === null || valor === '') return;
      var entidade = mapa[campo];
      var alvo = getEntityRegistry_()[entidade].getById(valor);
      if (!alvo) {
        var inexistente = new Error('Referência inexistente em ' + campo + ': ' + valor);
        inexistente.code = 'VALIDATION';
        throw inexistente;
      }
      assertScope(entidade, alvo, session);
    });
  }

  return {
    getScopeFilters: getScopeFilters,
    assertScope: assertScope,
    stampOwnership: stampOwnership,
    filterRows: filterRows,
    assertReferences: assertReferences
  };
})();

function componentContract_ScopeService() {
  return {
    file: 'ScopeService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
