/**
 * @file AppsScriptEntryPoints.gs
 * @description Pontos de entrada web e fachada RPC do projeto (google.script.run).
 * @responsibilities doGet, login/logout, consultas e mutações controladas, relatórios e análises.
 * @integrations HtmlTemplateService, AuthService, AuthorizationService, QueryService, DashboardService, serviços de domínio.
 * @data Pedidos, contexto de sessão e payloads JSON.
 * @security Todo endpoint (exceto login e healthCheck público) exige sessão e permissão. Funções auxiliares terminam com '_' e não são expostas.
 *   Contrato único: { ok: true, data } ou { ok: false, code, message, requestId }.
 * @extension Adicionar novos endpoints apenas aqui, usando rpc_(), nunca na UI.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */

/** Registra o token recebido do cliente na sessão antes de cada operação. */
function resolveSession_(token) {
  SessionService._activeToken = token || null;
}

/**
 * Executa uma operação autenticada e devolve o contrato padrão.
 * @param {string} fallbackCode - código de erro quando o erro não traz um próprio
 * @param {string} sessionToken
 * @param {function} work - retorna o dado da resposta
 */
function rpc_(fallbackCode, sessionToken, work) {
  try {
    resolveSession_(sessionToken);
    return ResponseService.ok(work());
  } catch (error) {
    return ResponseService.fail(error, fallbackCode);
  }
}

function doGet(e) {
  return HtmlTemplateService.render('Index', {
    appName: APP_CONFIG.NAME,
    appVersion: APP_CONFIG.VERSION,
    bootstrap: { route: (e && e.parameter && e.parameter.route) || 'dashboard' }
  });
}

function apiLogin(username, password) {
  try {
    var session = AuthService.login(username, password);
    return ResponseService.ok({ token: session.token, user: session.user });
  } catch (error) {
    var code = error.code || (error.message === 'Credenciais inválidas.' ? 'INVALID_CREDENTIALS' : 'LOGIN_FAILED');
    return ResponseService.fail(error, code);
  }
}

function apiLogout(sessionToken) {
  return rpc_('LOGOUT_FAILED', sessionToken, function() { return SessionService.logout(); });
}

function apiCurrentUser(sessionToken) {
  return rpc_('SESSION_EXPIRED', sessionToken, function() { return SessionService.requireUser(); });
}

function apiChangePassword(oldPassword, newPassword, sessionToken) {
  return rpc_('PASSWORD_CHANGE_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    AuthService.changePassword(user.id, oldPassword, newPassword);
    return { changed: true };
  });
}

function apiDashboard(filters, sessionToken) {
  return rpc_('DASHBOARD_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return DashboardService.cachedSnapshot(filters || {});
  });
}

/**
 * Lista paginada de uma entidade.
 * @param {string} entity
 * @param {Object} filters - igualdade por coluna
 * @param {Object} options - { page, pageSize, q, sort, order }
 */
function apiList(entity, filters, options, sessionToken) {
  return rpc_('LIST_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission(entity + '.read');
    return QueryService.list(entity, filters || {}, options || {});
  });
}

function apiCreate(entity, payload, sessionToken) {
  return rpc_('CREATE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission(entity + '.create');
    return QueryService.create(entity, payload || {});
  });
}

function apiUpdate(entity, id, payload, sessionToken) {
  return rpc_('UPDATE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission(entity + '.update');
    return QueryService.update(entity, id, payload || {});
  });
}

function apiDelete(entity, id, sessionToken) {
  return rpc_('DELETE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission(entity + '.delete');
    return QueryService.remove(entity, id);
  });
}

var MENU_ITEMS_ = [
  { route: 'dashboard',    label: 'Painel',                    icon: '🏠', group: 'geral' },
  { route: 'properties',   label: 'Propriedades',              icon: '🏡', group: 'campo',      permission: 'properties.read' },
  { route: 'plots',        label: 'Talhões/Parcelas',          icon: '🌿', group: 'campo',      permission: 'plots.read' },
  { route: 'agroforestry', label: 'Sistemas Agroflorestais',   icon: '🌳', group: 'campo',      permission: 'agroforestry_systems.read' },
  { route: 'soil',         label: 'Amostras de Solo',          icon: '🪨', group: 'campo',      permission: 'soil_samples.read' },
  { route: 'visual',       label: 'Avaliações Visuais',        icon: '👁️', group: 'campo',      permission: 'visual_assessments.read' },
  { route: 'management',   label: 'Práticas de Manejo',        icon: '⚙️', group: 'campo',      permission: 'management_practices.read' },
  { route: 'literature',   label: 'Fontes Literárias',         icon: '📚', group: 'pesquisa',   permission: 'literature_sources.read' },
  { route: 'decisions',    label: 'Decisões (AHP/Fuzzy)',      icon: '🔢', group: 'pesquisa',   permission: 'decision_criteria.read' },
  { route: 'ahpmatrix',    label: 'Matriz AHP (pesos)',        icon: '🧮', group: 'pesquisa',   permission: 'decision_criteria.read' },
  { route: 'decisionresults', label: 'Resultados de decisão',  icon: '📋', group: 'pesquisa',   permission: 'decision_results.read' },
  { route: 'recommendations', label: 'Recomendações',        icon: '💡', group: 'campo',      permission: 'recommendations.read' },
  { route: 'ncasem',       label: 'Análises NCA-SEM',          icon: '🧬', group: 'pesquisa',   permission: 'dashboard.read' },
  { route: 'analysiswizard', label: 'Guia de Análises',        icon: '🎓', group: 'pesquisa',   permission: 'dashboard.read' },
  { route: 'carteira',     label: 'Carteira HR',               icon: '🌱', group: 'moeda',      permission: 'moeda.read' },
  { route: 'moeda-painel', label: 'Impacto da moeda',          icon: '📈', group: 'moeda',      permission: 'moeda.read' },
  { route: 'mapa-agua',    label: 'Mapa da água',              icon: '💧', group: 'moeda',      permission: 'water_circuits.read' },
  { route: 'moeda-assembleia', label: 'Assembleia e decisões', icon: '🏛️', group: 'moeda',      permission: 'moeda.read' },
  { route: 'cerrado-recompensa', label: 'Apurações',         icon: '💰', group: 'cerrado',    permission: 'cerrado.council' },
  { route: 'cerrado-verificacao', label: 'Verificar',        icon: '✅', group: 'cerrado',    permission: 'cerrado.verify' },
  { route: 'cerrado-painel', label: 'Cerrado em Pé',         icon: '🌾', group: 'cerrado',    permission: 'cerrado.read' },
  { route: 'cerrado-glebas', label: 'Minhas glebas',         icon: '🌳', group: 'cerrado',    permission: 'cerrado.read' },
  { route: 'reports',      label: 'Relatórios',                icon: '📊', group: 'relatorios', permission: 'reports.read' },
  { route: 'admin',        label: 'Administração',             icon: '👤', group: 'admin',      permission: 'users.read' },
  { route: 'audit',        label: 'Auditoria',                 icon: '🔍', group: 'admin',      permission: 'audit_logs.read' },
  { route: 'maturity',     label: 'Maturidade do Backend',     icon: '🎯', group: 'admin',      permission: 'admin_only' },
  { route: 'frontend-maturity', label: 'Maturidade do Frontend', icon: '✨', group: 'admin',   permission: 'admin_only' },
  { route: 'settings',     label: 'Configurações',             icon: '⚙️', group: 'admin',      permission: 'settings.read' },
  { route: 'help',         label: 'Ajuda',                     icon: '❓', group: 'geral' },
  { route: 'about',        label: 'Sobre',                     icon: 'ℹ️', group: 'geral' }
];

function apiMenu(sessionToken) {
  return rpc_('MENU_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    return MENU_ITEMS_.filter(function(item) {
      if (!item.permission) return true;
      if (item.permission === 'admin_only') return user.role_code === 'ADMIN';
      return AuthorizationService.hasPermission(item.permission, user);
    });
  });
}

function apiSchema(entity, sessionToken) {
  return rpc_('SCHEMA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission(entity + '.read');
    // fields: colunas públicas; form: campos do formulário de cadastro gerado a partir do esquema.
    return { entity: entity, fields: SchemaService.fields(entity), form: FormSchemaService.fieldsFor(entity) };
  });
}

/* ---------- Colheita, beneficiamento, estoque e rastreabilidade (P4) ---------- */

function apiHarvestCreate(payload, sessionToken) {
  return rpc_('HARVEST_CREATE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('harvest_records.create');
    return HarvestService.createHarvest(payload || {});
  });
}

function apiHarvestSummary(filters, sessionToken) {
  return rpc_('HARVEST_SUMMARY_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return HarvestService.summaryByGroup(filters || {});
  });
}

function apiProcessingCreate(payload, sessionToken) {
  return rpc_('PROCESSING_CREATE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('processing_batches.create');
    return ProcessingService.createBatch(payload || {});
  });
}

function apiStockMovement(payload, sessionToken) {
  return rpc_('STOCK_MOVEMENT_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('stock_movements.create');
    return StockService.recordMovement(payload || {});
  });
}

function apiStockLoss(payload, sessionToken) {
  return rpc_('STOCK_LOSS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('stock_movements.read');
    return StockService.lossReport(payload || {});
  });
}

function apiStockAlerts(sessionToken) {
  return rpc_('STOCK_ALERTS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('stock_lots.read');
    return { alerts: StockService.alerts() };
  });
}

function apiTrace(stockLotId, sessionToken) {
  return rpc_('TRACE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('stock_lots.read');
    return TraceService.trace(stockLotId);
  });
}

function apiTraceLabel(stockLotId, sessionToken) {
  return rpc_('TRACE_LABEL_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('stock_lots.read');
    return { label: TraceService.traceLabel(stockLotId) };
  });
}

/** Semeadura inicial de catálogos (somente ADMIN). */
function apiSeedData(sessionToken) {
  return rpc_('SEED_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    if (user.role_code !== 'ADMIN') throw forbiddenError_('Apenas administradores podem semear dados.');
    return SeedDataService.runAll();
  });
}

/* ---------- Monitoramento de fogo, ambiente e fauna (P5) ---------- */

function apiFireEventRecord(payload, sessionToken) {
  return rpc_('FIRE_RECORD_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('fire_events.create');
    return FireEventService.recordEvent(payload || {});
  });
}

function apiFireRiskAnalysis(filters, sessionToken) {
  return rpc_('FIRE_RISK_ANALYSIS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return FireEventService.riskAnalysis(filters || {});
  });
}

function apiFireAlertLevel(filters, sessionToken) {
  return rpc_('FIRE_ALERT_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return FireEventService.alertLevel(filters || {});
  });
}

function apiEnvironmentRecord(payload, sessionToken) {
  return rpc_('ENV_RECORD_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('environmental_monitoring.create');
    return EnvironmentalMonitoringService.recordObservation(payload || {});
  });
}

function apiEnvironmentAnalysis(filters, sessionToken) {
  return rpc_('ENV_ANALYSIS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return EnvironmentalMonitoringService.timeSeriesAnalysis(filters || {});
  });
}

function apiEnvironmentForecast(filters, sessionToken) {
  return rpc_('ENV_FORECAST_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return EnvironmentalMonitoringService.forecast(filters || {});
  });
}

function apiEnvironmentAnomalies(filters, sessionToken) {
  return rpc_('ENV_ANOMALIES_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return EnvironmentalMonitoringService.anomalyDetection(filters || {});
  });
}

function apiAnimalSighting(payload, sessionToken) {
  return rpc_('ANIMAL_SIGHTING_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('fauna_sightings.create');
    return AnimalEcologyService.recordSighting(payload || {});
  });
}

function apiAnimalDiversity(filters, sessionToken) {
  return rpc_('ANIMAL_DIVERSITY_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return AnimalEcologyService.diversityIndex(filters || {});
  });
}

function apiAnimalInventory(filters, sessionToken) {
  return rpc_('ANIMAL_INVENTORY_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return AnimalEcologyService.speciesInventory(filters || {});
  });
}

function apiAnimalThreats(filters, sessionToken) {
  return rpc_('ANIMAL_THREATS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return AnimalEcologyService.threatAssessment(filters || {});
  });
}

/* ---------- Recomendações (P5.4) ---------- */

function apiRecommendations(filters, sessionToken) {
  return rpc_('RECOMMENDATIONS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return RecommendationService.generateRecommendations(filters || {});
  });
}

function apiRecommendationsPrioritized(filters, sessionToken) {
  return rpc_('RECOMMENDATIONS_PRIORITIZED_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    var all = RecommendationService.generateRecommendations(filters || {});
    return { prioritized_recommendations: RecommendationService.prioritizeIssues(all) };
  });
}

/* ---------- Decisão AHP e Fuzzy (P6) ---------- */

function apiAhpHierarchyCreate(payload, sessionToken) {
  return rpc_('AHP_HIERARCHY_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_criteria.create');
    return AhpDecisionService.createHierarchy(payload || {});
  });
}

function apiAhpJudgments(payload, sessionToken) {
  return rpc_('AHP_JUDGMENTS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_judgments.create');
    return AhpDecisionService.collectJudgments(payload || {});
  });
}

function apiAhpWeights(filters, sessionToken) {
  return rpc_('AHP_WEIGHTS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_criteria.read');
    return AhpDecisionService.calculateWeights(filters || {});
  });
}

function apiAhpRanking(filters, sessionToken) {
  return rpc_('AHP_RANKING_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_alternatives.read');
    return AhpDecisionService.rankAlternatives(filters || {});
  });
}

function apiAhpSaveRanking(filters, sessionToken) {
  return rpc_('AHP_SAVE_RANKING_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_results.create');
    return AhpDecisionService.saveRanking(filters || {});
  });
}

function apiAhpComparison(filters, sessionToken) {
  return rpc_('AHP_COMPARISON_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_alternatives.read');
    return AhpDecisionService.compareAlternatives(filters || {});
  });
}

function apiFuzzyScore(payload, sessionToken) {
  return rpc_('FUZZY_SCORE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_criteria.read');
    var input = payload || {};
    return FuzzyDecisionService.fuzzyScore(input.soilData || {}, input.climateData || {});
  });
}

function apiFuzzyAhpIntegration(payload, sessionToken) {
  return rpc_('FUZZY_AHP_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_criteria.read');
    return FuzzyDecisionService.fuzzyAhpIntegration(payload || {});
  });
}

/* ---------- Relatórios (P7) ---------- */

function apiProductionReport(filters, sessionToken) {
  return rpc_('PRODUCTION_REPORT_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    AuthorizationService.assertPermission('harvest_records.read');
    return ReportGeneratorService.generateProductionReport(filters || {});
  });
}

function apiSoilReport(filters, sessionToken) {
  return rpc_('SOIL_REPORT_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    AuthorizationService.assertPermission('soil_samples.read');
    ReportService.assertFiltroNoEscopo(filters || {});
    return ReportGeneratorService.generateSoilReport(filters || {});
  });
}

function apiTraceabilityReport(filters, sessionToken) {
  return rpc_('TRACEABILITY_REPORT_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    AuthorizationService.assertPermission('stock_lots.read');
    return ReportGeneratorService.generateTraceabilityReport(filters || {});
  });
}

function apiComplianceReport(filters, sessionToken) {
  return rpc_('COMPLIANCE_REPORT_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    AuthorizationService.assertPermission('audit_logs.read');
    return ReportGeneratorService.generateComplianceReport(filters || {});
  });
}

function apiExecutiveDashboard(filters, sessionToken) {
  return rpc_('EXECUTIVE_DASHBOARD_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('reports.read');
    return ReportGeneratorService.executiveDashboard(filters || {});
  });
}

/* ---------- Saúde da implantação (P8) ---------- */

/** Público: só versão e estado geral, sem detalhes de configuração. */
function apiHealthCheck() {
  try {
    return ResponseService.ok(HealthCheckService.summary());
  } catch (error) {
    return ResponseService.fail(error, 'HEALTH_CHECK_FAILED');
  }
}

/** Restrito a ADMIN: detalhes completos. */
function apiHealthCheckDetails(sessionToken) {
  return rpc_('HEALTH_CHECK_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    if (user.role_code !== 'ADMIN') throw forbiddenError_('Apenas administradores podem ver os detalhes.');
    return HealthCheckService.run();
  });
}

function forbiddenError_(message) {
  var error = new Error(message);
  error.code = 'FORBIDDEN';
  return error;
}

/* ---------- Modelagem NCA-SEM Agroecológica ---------- */

function apiNcaSemDashboard(filters, sessionToken) {
  return rpc_('NCA_SEM_DASHBOARD_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return NcaSemService.getExecutiveSynthesis(filters || {});
  });
}

function apiNcaAnalysis(filters, sessionToken) {
  return rpc_('NCA_ANALYSIS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return NcaSemService.getNcaAnalysis(filters || {});
  });
}

function apiSemAnalysis(filters, sessionToken) {
  return rpc_('SEM_ANALYSIS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return NcaSemService.getSemAnalysis(filters || {});
  });
}

function apiFsqcaAnalysis(filters, sessionToken) {
  return rpc_('FSQCA_ANALYSIS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return NcaSemService.getFsqcaAnalysis(filters || {});
  });
}

function apiImportNcaSemResults(payload, sessionToken) {
  return rpc_('IMPORT_NCA_SEM_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return NcaSemService.importResults(payload);
  });
}

function apiImportFsqcaResults(payload, sessionToken) {
  return rpc_('IMPORT_FSQCA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return NcaSemService.importResults(payload);
  });
}

/** Resultados de decisão gravados, com a origem dos dados (sintético, real, cálculo interno ou desconhecido). */
function apiDecisionResults(filters, options, sessionToken) {
  return rpc_('DECISION_RESULTS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('decision_results.read');
    return AhpFuzzyService.listarResultados(filters || {}, options || {});
  });
}

/* ---------- Galeria de gráficos da tela inicial (PNGs da pasta do Drive) ---------- */

function apiGaleriaGraficos(sessionToken) {
  return rpc_('GALERIA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('galeria.read');
    return GaleriaService.listar();
  });
}

function apiGaleriaImagem(arquivoId, sessionToken) {
  return rpc_('GALERIA_IMAGEM_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('galeria.read');
    return GaleriaService.imagem(arquivoId);
  });
}

/* ---------- Montagem e dados de demonstração da planilha (somente ADMIN) ---------- */

function apiMontarPlanilha(sessionToken) {
  return rpc_('SCHEMA_BUILD_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('admin_only');
    return SchemaService.montarPlanilha();
  });
}

function apiPopularDemonstracao(sessionToken) {
  return rpc_('DEMO_SEED_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('admin_only');
    return SchemaService.popularDemonstracao();
  });
}

function apiLimparDemonstracao(sessionToken) {
  return rpc_('DEMO_CLEAR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('admin_only');
    return SchemaService.limparDemonstracao();
  });
}

function apiRemoverAbasForaDoProjeto(confirmar, sessionToken) {
  return rpc_('SHEET_CLEAN_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('admin_only');
    return SchemaService.removerAbasForaDoProjeto(confirmar === true);
  });
}

function apiResumoPlanilha(sessionToken) {
  return rpc_('SHEET_SUMMARY_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('admin_only');
    return SchemaService.resumoDados();
  });
}

/** Colheitas e eventos de fogo gravados antes da correção D-29, sem dono ou grupo: lista só de leitura para revisão do ADMIN. */
function apiRegistrosParaRevisao(sessionToken) {
  return rpc_('REVIEW_LIST_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('admin_only');
    return SchemaService.registrosParaRevisao();
  });
}

/** Importa o pacote da atualização diária (python notebook.py diario): todas as análises de uma vez, com a data de referência. */
function apiImportAtualizacaoDiaria(pacote, sessionToken) {
  return rpc_('IMPORT_ATUALIZACAO_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return AtualizacaoService.importarPacote(pacote);
  });
}

/** De que dia são os dados analíticos e se estão em dia (no geral e por análise). */
function apiAtualizacaoStatus(sessionToken) {
  return rpc_('ATUALIZACAO_STATUS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return AtualizacaoService.getStatus();
  });
}

function apiImportAhpFuzzyResults(payload, sessionToken) {
  return rpc_('IMPORT_AHP_FUZZY_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return AhpFuzzyService.importResults(payload);
  });
}

function apiClearNcaSemImported(sessionToken) {
  return rpc_('CLEAR_NCA_SEM_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return NcaSemService.clearImportedResults();
  });
}

/* ---------- IQS-SMAF (referência científica, calculado offline) ---------- */

function apiIqsSmaf(filters, sessionToken) {
  return rpc_('IQS_SMAF_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return IqsSmafService.getSummary(filters || {});
  });
}

function apiImportIqsSmafResults(payload, sessionToken) {
  return rpc_('IMPORT_IQS_SMAF_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    return IqsSmafService.importResults(payload);
  });
}

/* ---------- Tarefas em segundo plano (JobService) ---------- */

function apiJobEnqueue(name, sessionToken) {
  return rpc_('JOB_ENQUEUE_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    if (user.role_code !== 'ADMIN') throw forbiddenError_('Apenas administradores podem enfileirar tarefas.');
    return JobService.enqueue(name, user.username);
  });
}

function apiJobs(sessionToken) {
  return rpc_('JOBS_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    if (user.role_code !== 'ADMIN') throw forbiddenError_('Apenas administradores podem ver as tarefas.');
    return { jobs: JobService.list(20), available: JobService.HANDLER_NAMES, tickMinutes: JobService.TICK_MINUTES };
  });
}

/* ---------- Casos de uso ligados à interface (antes sem endpoint) ---------- */

/** Recalcula o IQV e o IQV relativo de uma avaliação visual (permissão e escopo checados no serviço). */
function apiVisualAssessmentCalculate(assessmentId, sessionToken) {
  return rpc_('VISUAL_CALCULATE_FAILED', sessionToken, function() {
    return VisualAssessmentService.calculate(assessmentId);
  });
}

/** Relatório de uma amostra de solo, sem colunas internas. */
function apiSampleReport(sampleId, sessionToken) {
  return rpc_('SAMPLE_REPORT_FAILED', sessionToken, function() {
    return ReportService.soilReport(sampleId);
  });
}

/** Recomendações de um talhão, se ele estiver no escopo do usuário. */
function apiPlotReport(plotId, sessionToken) {
  return rpc_('PLOT_REPORT_FAILED', sessionToken, function() {
    return ReportService.plotReport(plotId);
  });
}

/** CSV de uma entidade (todas as páginas, respeitando permissão e escopo). */
function apiExportCsv(entity, filters, sessionToken) {
  return rpc_('EXPORT_CSV_FAILED', sessionToken, function() {
    return ExportService.csvText(entity, filters || {});
  });
}

/**
 * Sugestão de arranjo agroflorestal por objetivo. Entrada: goal; soil_iqs_class (classe do IQS, ex.: 'baixo');
 * mes (1 a 12, mês de plantio). soil_summary (texto antigo) só vale se for exatamente uma classe (D-15).
 */
function apiAgroforestrySuggestion(payload, sessionToken) {
  return rpc_('AGROFORESTRY_SUGGESTION_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('agroforestry_systems.read');
    var input = payload || {};
    if (!input.goal) {
      var erro = new Error('Informe o objetivo do sistema agroflorestal.');
      erro.code = 'VALIDATION';
      throw erro;
    }
    var solo = { iqs_classe: String(input.soil_iqs_class || input.soil_summary || '') };
    return AgroforestryService.suggestArrangement(String(input.goal), solo, { mes: input.mes });
  });
}

/* ---------- Moeda social HR (novo_modulo.md) ---------- */

/** Sessão da moeda: permissão funcional + usuário. A regra por grupo (Conselho, verificador, técnico) é conferida no serviço. */
function moeda_(permissao, work) {
  AuthorizationService.assertPermission(permissao);
  return work(SessionService.requireUser());
}

function apiMoedaMinhaConta(sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function(user) { return CurrencyAccountService.minhaConta(user); });
  });
}

function apiMoedaContrapartes(sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.trade', function(user) { return CurrencyAccountService.contrapartes(user); });
  });
}

function apiMoedaAbrirConta(memberId, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.council', function(user) { return CurrencyAccountService.abrirConta(memberId, user); });
  });
}

function apiMoedaCriarFundoComum(groupId, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.admin', function(user) { return CurrencyAccountService.garantirFundoComum(groupId, user); });
  });
}

function apiMoedaContasDoGrupo(groupId, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function(user) { return CurrencyAccountService.contasDoGrupo(groupId, user); });
  });
}

function apiMoedaInvariante(groupId, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.council', function(user) {
      CurrencyAccountService.assertConselhoOuAdmin(user, groupId);
      return CurrencyAccountService.invariante(groupId);
    });
  });
}

function apiMoedaCatalogo(filters, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function() { return CurrencyValuationService.catalogo(filters); });
  });
}

function apiMoedaRegrasBonus(sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function() { return CurrencyValuationService.regrasBonus(); });
  });
}

function apiMoedaCalcular(payload, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function() { return CurrencyValuationService.calcular(payload); });
  });
}

function apiMoedaSemearCatalogo(sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.admin', function() { return CurrencyValuationService.semearCatalogo(); });
  });
}

function apiMoedaProporTroca(payload, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.trade', function(user) { return CurrencyLedgerService.propor(payload, user); });
  });
}

function apiMoedaAssinarTroca(exchangeId, contentHash, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.trade', function(user) { return CurrencyLedgerService.assinar(exchangeId, contentHash, user); });
  });
}

function apiMoedaRecusarTroca(exchangeId, motivo, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.trade', function(user) { return CurrencyLedgerService.recusar(exchangeId, motivo, user); });
  });
}

function apiMoedaCancelarTroca(exchangeId, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.trade', function(user) { return CurrencyLedgerService.cancelar(exchangeId, user); });
  });
}

function apiMoedaVerificarTroca(exchangeId, payload, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.verify', function(user) { return CurrencyLedgerService.registrarVerificacao(exchangeId, payload, user); });
  });
}

function apiMoedaContestar(exchangeId, motivo, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.trade', function(user) { return CurrencyLedgerService.contestar(exchangeId, motivo, user); });
  });
}

function apiMoedaExtrato(accountId, options, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function(user) { return CurrencyLedgerService.extrato(accountId, options, user); });
  });
}

function apiMoedaPendencias(sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function(user) { return CurrencyLedgerService.pendencias(user); });
  });
}

function apiMoedaVerificarCadeia(sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.council', function(user) {
      if (!CurrencyAccountService.ehConselhoDeAlgumGrupo(user)) throw CurrencyUtil.erro('FORBIDDEN', 'Acesso negado: só o Conselho da Moeda ou o ADMIN confere a cadeia.');
      return CurrencyLedgerService.verificarCadeia();
    });
  });
}

function apiMoedaSelo(sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function() { return CurrencyLedgerService.selo(); });
  });
}

function apiMoedaLedgerPublico(options, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function() { return CurrencyLedgerService.ledgerPublico(options); });
  });
}

function apiMoedaPainelImpacto(filters, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function(user) { return CurrencyImpactService.painel(filters, user); });
  });
}

function apiMoedaDecisoes(filters, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function(user) { return CurrencyGovernanceService.decisoes(filters, user); });
  });
}

function apiMoedaCartaPrincipios(sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.read', function() { return CurrencyGovernanceService.cartaPrincipios(); });
  });
}

function apiMoedaProporDecisao(payload, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.council', function(user) { return CurrencyGovernanceService.proporDecisao(payload, user); });
  });
}

function apiMoedaRegistrarAssembleia(decisionId, resultado, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.council', function(user) { return CurrencyGovernanceService.registrarAssembleia(decisionId, resultado, user); });
  });
}

function apiMoedaAplicarDecisao(decisionId, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.council', function(user) { return CurrencyGovernanceService.aplicarDecisao(decisionId, user); });
  });
}

function apiMoedaRelatorioAssembleia(filters, sessionToken) {
  return rpc_('MOEDA_FAILED', sessionToken, function() {
    return moeda_('moeda.council', function(user) { return CurrencyGovernanceService.relatorioAssembleia(filters, user); });
  });
}

function apiMapaAguaAlertas(groupId, sessionToken) {
  return rpc_('WATER_MAP_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('water_circuits.read');
    return { alertas: WaterCircuitService.alertas(groupId, SessionService.requireUser()) };
  });
}

function apiMapaAguaOpcoes(sessionToken) {
  return rpc_('WATER_MAP_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('water_circuits.read');
    return {
      fontes: WaterCircuitService.FONTES, pontos: WaterCircuitService.PONTOS, tratamentos: WaterCircuitService.TRATAMENTOS,
      destinos: WaterCircuitService.DESTINOS, aplicacoes: WaterCircuitService.APLICACOES, plantas: WaterCircuitService.PLANTAS,
      checklists: WaterCircuitService.CHECKLISTS
    };
  });
}

/* ---------- Módulo Cerrado em Pé (aprimorar.md CP-01) ---------- */

// A permissão cerrado.verify sozinha não dá poder: quem libera, inventaria e verifica é o técnico que atende o grupo da gleba
// ou o verificador do grupo, e nunca quem é parte da gleba (CerradoAccessService confere na hora, no serviço).
function apiCerradoLiberarGleba(id, justificativa, sessionToken) {
  return rpc_('CERRADO_LIBERAR_FAILED', sessionToken, function() {
    return NativeAreaService.liberarGleba(id, justificativa, SessionService.requireUser());
  });
}

function apiCerradoQuarentena(groupId, sessionToken) {
  return rpc_('CERRADO_QUARENTENA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    var user = SessionService.requireUser();
    // A tela não conhece o id do grupo: aceita o id, um objeto { groupId } ou nada (vale o primeiro grupo do usuário).
    var gid = groupId && typeof groupId === 'object' ? groupId.groupId : groupId;
    if (!gid) gid = (user.groupIds || [])[0];
    return { glebas: NativeAreaService.listarQuarentena(gid, user) };
  });
}

/* ---------- Módulo Cerrado em Pé: Carbono (CP-02) ---------- */

function apiCerradoFatores(filtros, sessionToken) {
  return rpc_('CERRADO_FATORES_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    var f = filtros || {};
    return { fatores: CarbonFactorRepository.list(f) };
  });
}

// Cria as pendências do catálogo de fatores (sem número, status pendente_fonte). Idempotente.
function apiCerradoSemearFatores(sessionToken) {
  return rpc_('CERRADO_SEMEAR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.admin');
    return CarbonService.semearFatores();
  });
}

function apiCerradoEstoque(areaId, opcoes, sessionToken) {
  return rpc_('CERRADO_ESTOQUE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    var user = SessionService.requireUser();
    var area = areaId ? NativeAreaRepository.getById(areaId) : null;
    if (!area) throw CurrencyUtil.erro('NOT_FOUND', 'Gleba não encontrada.');
    // Escopo: a família vê só as próprias glebas; técnico, verificador e Conselho do grupo veem as do grupo.
    if (!CerradoAccessService.podeVerGleba(user, area)) {
      throw CurrencyUtil.erro('FORBIDDEN', 'Acesso negado a esta gleba.');
    }
    return CarbonService.estoque(areaId, opcoes || {});
  });
}

function apiCerradoInventarioRegistrar(payload, sessionToken) {
  return rpc_('CERRADO_INVENTARIO_FAILED', sessionToken, function() {
    return CarbonService.registrarInventario(payload, SessionService.requireUser());
  });
}

/* ---------- Módulo Cerrado em Pé: Permanência e Alertas (CP-03) ---------- */

function apiCerradoVerificacaoRegistrar(payload, sessionToken) {
  return rpc_('CERRADO_VERIFICACAO_FAILED', sessionToken, function() {
    return StandingCheckService.registrar(payload, sessionToken);
  });
}

function apiCerradoAlertasImportar(params, sessionToken) {
  return rpc_('CERRADO_ALERTAS_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    var p = params || {};
    // ADMIN importa para qualquer grupo; técnico e verificador, só para as glebas do grupo que atendem.
    if (user.role_code !== 'ADMIN' && !AuthorizationService.hasPermission('cerrado.verify', user)) {
      throw CurrencyUtil.erro('FORBIDDEN', 'Só ADMIN ou verificadores podem importar alertas.');
    }
    return PermanenceService.importarAlertas(p.programId, p.csvText || '', user);
  });
}

function apiCerradoSituacao(params, sessionToken) {
  return rpc_('CERRADO_SITUACAO_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    var user = SessionService.requireUser();
    var p = params || {};
    var area = p.areaId ? NativeAreaRepository.getById(p.areaId) : null;
    if (!area) throw CurrencyUtil.erro('NOT_FOUND', 'Gleba não encontrada.');
    if (!CerradoAccessService.podeVerGleba(user, area)) throw CurrencyUtil.erro('FORBIDDEN', 'Acesso negado a esta gleba.');
    return PermanenceService.situacao(p.areaId, p.periodo);
  });
}

function apiCerradoPendenciasVerificacao(params, sessionToken) {
  return rpc_('CERRADO_PENDENCIAS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.monitor');
    var user = SessionService.requireUser();
    var p = Object.assign({}, params || {});
    if (!p.groupId) p.groupId = (user.groupIds || [])[0];
    CerradoAccessService.exigeDoGrupo(user, p.groupId);
    return PermanenceService.pendenciasVerificacao(p.groupId, p);
  });
}

/* ---------- Módulo Cerrado em Pé: Recompensa, programa, regras e adesão (CP-04) ---------- */

function apiCerradoProgramas(filtros, sessionToken) {
  return rpc_('CERRADO_PROGRAMAS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    return { programas: RewardService.listarProgramas(filtros || {}) };
  });
}

// Criar e mudar programa e regra: provisoriamente cerrado.admin mais decision_id informado, até o CP-07 (assembleia).
function apiCerradoProgramaCriar(payload, decisionId, sessionToken) {
  return rpc_('CERRADO_PROGRAMA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.admin');
    return RewardService.criarPrograma(payload, decisionId, SessionService.requireUser());
  });
}

function apiCerradoProgramaTermos(programId, termos, decisionId, sessionToken) {
  return rpc_('CERRADO_PROGRAMA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.admin');
    return RewardService.atualizarTermos(programId, termos, decisionId, SessionService.requireUser());
  });
}

function apiCerradoProgramaAbrir(programId, sessionToken) {
  return rpc_('CERRADO_PROGRAMA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.admin');
    return RewardService.abrirPrograma(programId, SessionService.requireUser());
  });
}

function apiCerradoRegras(programId, sessionToken) {
  return rpc_('CERRADO_REGRAS_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    return { regras: RewardService.listarRegras(programId) };
  });
}

function apiCerradoRegraCriar(payload, decisionId, sessionToken) {
  return rpc_('CERRADO_REGRA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.admin');
    return RewardService.criarRegra(payload, decisionId, SessionService.requireUser());
  });
}

function apiCerradoAderir(programId, areaId, contentHash, dados, sessionToken) {
  return rpc_('CERRADO_ADERIR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.monitor');
    return RewardService.aderir(programId, areaId, contentHash, dados || {}, SessionService.requireUser());
  });
}

function apiCerradoAdesoes(filtros, sessionToken) {
  return rpc_('CERRADO_ADESOES_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    return { adesoes: RewardService.listarAdesoes(SessionService.requireUser(), filtros || {}) };
  });
}

function apiCerradoConferirEmbargo(enrollmentId, dados, sessionToken) {
  return rpc_('CERRADO_EMBARGO_FAILED', sessionToken, function() {
    // A conferência de parte, função no grupo e permissão cerrado.verify é do serviço (CerradoAccessService).
    return RewardService.conferirEmbargo(enrollmentId, dados || {}, SessionService.requireUser());
  });
}

function apiCerradoApurar(programId, periodo, sessionToken) {
  return rpc_('CERRADO_APURAR_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    if (!AuthorizationService.hasPermission('cerrado.council', user) && !AuthorizationService.hasPermission('cerrado.verify', user)) {
      throw CurrencyUtil.erro('FORBIDDEN', 'Acesso negado: cerrado.council ou cerrado.verify');
    }
    return RewardService.apurar(programId, periodo, user);
  });
}

function apiCerradoConferir(claimId, contentHash, sessionToken) {
  return rpc_('CERRADO_CONFERIR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.verify');
    return RewardService.conferir(claimId, contentHash, SessionService.requireUser());
  });
}

function apiCerradoAprovar(claimId, contentHash, sessionToken) {
  return rpc_('CERRADO_APROVAR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.council');
    return RewardService.aprovar(claimId, contentHash, SessionService.requireUser());
  });
}

function apiCerradoRegistrarPagamento(claimId, dados, sessionToken) {
  return rpc_('CERRADO_PAGAMENTO_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.treasury');
    return RewardService.registrarPagamento(claimId, dados || {}, SessionService.requireUser());
  });
}

function apiCerradoMinhasApuracoes(filtros, sessionToken) {
  return rpc_('CERRADO_APURACOES_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    return { apuracoes: RewardService.listarApuracoes(SessionService.requireUser(), filtros || {}) };
  });
}

function apiCerradoEncerrarPrograma(programId, sessionToken) {
  return rpc_('CERRADO_ENCERRAR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.council');
    return RewardService.encerrarPrograma(programId, SessionService.requireUser());
  });
}

function apiCerradoRegistrarPagamentoReserva(claimId, dados, sessionToken) {
  return rpc_('CERRADO_REPASSE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.treasury');
    return RewardService.registrarPagamentoReserva(claimId, dados || {}, SessionService.requireUser());
  });
}

// Livro de pagamentos em R$ (CP-04). Outro livro, outra cadeia: não toca na moeda.
function apiCerradoVerificarCadeia(sessionToken) {
  return rpc_('CERRADO_CADEIA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.council');
    if (!RewardService.ehConselhoDeAlgumGrupo(SessionService.requireUser())) {
      throw CurrencyUtil.erro('FORBIDDEN', 'Acesso negado: só o Conselho ou o ADMIN confere a cadeia.');
    }
    return RewardLedgerService.verificarCadeia();
  });
}

function apiCerradoSelo(sessionToken) {
  return rpc_('CERRADO_SELO_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    return RewardLedgerService.selo();
  });
}

function apiCerradoLedgerPublico(options, sessionToken) {
  return rpc_('CERRADO_LEDGER_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    return RewardLedgerService.ledgerPublico(options);
  });
}

function apiCerradoInvariante(programId, sessionToken) {
  return rpc_('CERRADO_INVARIANTE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.council');
    if (!RewardService.ehConselhoDeAlgumGrupo(SessionService.requireUser())) {
      throw CurrencyUtil.erro('FORBIDDEN', 'Acesso negado: só o Conselho ou o ADMIN confere os invariantes.');
    }
    return RewardLedgerService.invariante(programId);
  });
}

/* ---------- Módulo Cerrado em Pé: Telas, Painel e Relatório (CP-05) ---------- */

// Quem pode pedir o painel de um grupo ou programa, e se recebe a lista por gleba (só o Conselho, o técnico do grupo e o ADMIN).
function escopoDoPainel_(user, p) {
  var ehAdmin = user.role_code === 'ADMIN';
  if (!p.groupId && !p.programId && ehAdmin) return { comLista: true, todos: true };
  if (!p.groupId && !p.programId) {
    // Sem pedido explícito, a família vê o próprio grupo.
    var meu = (user.groupIds || [])[0] || (MemberRepository.list({ user_id: user.id })[0] || {}).group_id;
    if (!meu) throw CurrencyUtil.erro('FORBIDDEN', 'Usuário sem grupo.');
    p.groupId = meu;
  }
  if (p.groupId) CerradoAccessService.exigeDoGrupo(user, p.groupId);
  // Painel de programa inteiro (vários grupos): só ADMIN ou Conselho.
  if (!p.groupId && !ehAdmin && !RewardService.ehConselhoDeAlgumGrupo(user)) {
    throw CurrencyUtil.erro('FORBIDDEN', 'O painel do programa inteiro é do Conselho ou do ADMIN.');
  }
  var comLista = ehAdmin || (p.groupId ? (CurrencyAccountService.ehConselho(user, p.groupId) || !!CurrencyAccountService.atendeGrupo(user, p.groupId)) : true);
  return { comLista: comLista, todos: false };
}

function apiCerradoPainel(params, sessionToken) {
  return rpc_('CERRADO_PAINEL_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    var user = SessionService.requireUser();
    var p = Object.assign({}, params || {});
    var escopo = escopoDoPainel_(user, p);
    return CerradoPanelService.painel(p, { comLista: escopo.comLista, todos: escopo.todos });
  });
}

function apiCerradoRelatorioFinanciador(params, sessionToken) {
  return rpc_('CERRADO_RELATORIO_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    // Conselho de algum grupo (a permissão cerrado.council está na lista padrão de todo PRODUTOR; a função é que vale) ou ADMIN.
    if (!RewardService.ehConselhoDeAlgumGrupo(user)) {
      throw CurrencyUtil.erro('FORBIDDEN', 'Só o Conselho ou o ADMIN gera o relatório ao financiador.');
    }

    var p = params || {};
    var programId = p.programId;
    var periodo = String(p.periodo || new Date(CerradoConfigService.agora()).getFullYear());
    if (!/^\d{4}$/.test(periodo)) throw CurrencyUtil.erro('VALIDATION', 'Informe o período como ano com 4 dígitos (ex.: 2026).');
    if (!programId) throw CurrencyUtil.erro('VALIDATION', 'Informe o programId.');

    var programa = RewardProgramRepository.getById(programId);
    if (!programa) throw CurrencyUtil.erro('NOT_FOUND', 'Programa não encontrado.');

    // Painel do programa (agregados; sem lista por gleba, que sai abaixo já sem dado pessoal)
    var painel = CerradoPanelService.painel({ programId: programId, inicio: periodo + '-01-01', fim: periodo + '-12-31' }, { comLista: false });

    // Decisões cp_* aplicadas no período
    var decisoes = CurrencyDecisionRepository.list({}).filter(function(d) {
      if (CerradoGovernanceService.TIPOS_CERRADO.indexOf(d.decision_type) === -1 || d.status !== 'aplicada') return false;
      var quando = CurrencyUtil.ms(d.assembly_date);
      return !isNaN(quando) && new Date(quando).getUTCFullYear() === Number(periodo);
    });

    // Selo e invariantes
    var selo = RewardLedgerService.selo();
    var invariantes = RewardLedgerService.invariante(programId);

    // Glebas com adesão ativa, sem dado pessoal e com coordenada arredondada (~1 km), salvo quem marcou compartilha_geometria
    var adesoes = RewardEnrollmentRepository.list({ program_id: programId }).filter(function(a) {
      return RewardService.situacaoAdesao(a).status === 'ativa';
    });
    var glebas = adesoes.map(function(a) {
      var area = NativeAreaRepository.getById(a.area_id);
      if (!area) return null;
      var lat = area.latitude, lon = area.longitude;
      var compartilha = CurrencyUtil.verdade(a.compartilha_geometria);
      if (!compartilha && lat !== '' && lat !== null && lat !== undefined && lon !== '' && lon !== null && lon !== undefined) {
        lat = Math.round(Number(lat) * 100) / 100;
        lon = Math.round(Number(lon) * 100) / 100;
      }
      var prop = PropertyRepository.getById(area.property_id);
      return {
        area_id: CurrencyUtil.pseudo(area.id),
        area_ha: area.area_ha,
        phytophysiognomy: area.phytophysiognomy,
        legal_status: area.legal_status,
        latitude: lat,
        longitude: lon,
        compartilha_geometria: compartilha,
        polygon_geojson: compartilha ? area.polygon_geojson : null,
        municipio: prop ? prop.municipality : ''
      };
    }).filter(function(g) { return g !== null; });

    // Aviso L07 (programa privado sem CNPSA) e demais avisos do programa
    var avisos = RewardService.listarProgramas({}).filter(function(x) { return String(x.id) === String(programId); })[0].avisos;

    return {
      programa: {
        id: CurrencyUtil.pseudo(programa.id),
        name: programa.name,
        subprograma: programa.subprograma,
        periodo_vigencia: { inicio: programa.period_start, fim: programa.period_end },
        budget_centavos: programa.budget_centavos,
        funder_name: programa.funder_name,
        public_funding: CurrencyUtil.verdade(programa.public_funding),
        cnpsa_ref: programa.cnpsa_ref
      },
      painel: painel,
      decisoes: decisoes.map(function(d) {
        return {
          decision_id: CurrencyUtil.pseudo(d.id),
          decision_type: d.decision_type,
          assembly_date: d.assembly_date,
          votos_a_favor: d.votes_for_count,
          votos_contra: d.votes_against_count
        };
      }),
      glebas: glebas,
      selo: selo,
      invariantes: invariantes,
      avisos: avisos,
      periodo: periodo
    };
  });
}

// CSV para o notebook.py (comando cerrado): uma linha por gleba com estimativa, em pseudônimos e sem coordenada exata.
function apiCerradoExportarAnalise(sessionToken) {
  return rpc_('CERRADO_EXPORTAR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.admin');

    var colunas = ['area_id', 'group_id', 'phytophysiognomy', 'area_type', 'area_ha', 'metodo', 'agb_kgC', 'bgb_kgC', 'soc_kgC',
      'agb_unc_pct', 'bgb_unc_pct', 'soc_unc_pct', 'tco2e', 'latitude', 'longitude'];
    var linhas = [colunas.join(',')];
    NativeAreaRepository.list({ status: 'ativa' }).forEach(function(g) {
      var e;
      try { e = CarbonService.estoque(g.id, {}); } catch (err) { return; }
      if (!e || e.estimativa === null) return;
      linhas.push([
        CurrencyUtil.pseudo(g.id), CurrencyUtil.pseudo(g.group_id), g.phytophysiognomy, g.area_type, g.area_ha, e.metodo,
        e.componentes.agb_kgC, e.componentes.bgb_kgC, e.componentes.soc_kgC === null ? 0 : e.componentes.soc_kgC,
        e.incerteza.agb_pct, e.incerteza.agb_pct, e.incerteza.soc_pct || 0, e.tco2e,
        g.latitude === '' || g.latitude === null ? '' : Math.round(Number(g.latitude) * 100) / 100,
        g.longitude === '' || g.longitude === null ? '' : Math.round(Number(g.longitude) * 100) / 100
      ].join(','));
    });
    return { csv: linhas.join('\n') };
  });
}

/* ---------- Módulo Cerrado em Pé: Governança Comunitária (CP-07) ---------- */

function apiCerradoProporDecisao(payload, sessionToken) {
  return rpc_('CERRADO_DECISAO_PROPOR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.council');
    return CurrencyGovernanceService.proporDecisao(payload || {}, SessionService.requireUser());
  });
}

function apiCerradoRegistrarAssembleia(decisionId, resultado, sessionToken) {
  return rpc_('CERRADO_ASSEMBLEIA_REGISTRAR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.council');
    return CurrencyGovernanceService.registrarAssembleia(decisionId, resultado || {}, SessionService.requireUser());
  });
}

function apiCerradoAplicarDecisao(decisionId, sessionToken) {
  return rpc_('CERRADO_DECISAO_APLICAR_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    if (user.role_code !== 'ADMIN') AuthorizationService.assertPermission('cerrado.council');
    return CurrencyGovernanceService.aplicarDecisao(decisionId, user);
  });
}

function apiCerradoContestarApuracao(claimId, motivo, sessionToken) {
  return rpc_('CERRADO_CONTESTAR_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.monitor');
    return CerradoGovernanceService.contestarApuracao(claimId, motivo, SessionService.requireUser());
  });
}

function apiCerradoCartaPrincipios(sessionToken) {
  return rpc_('CERRADO_CARTA_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    return CerradoGovernanceService.cartaPrincipios();
  });
}

function apiCerradoRelatorioAssembleia(filtros, sessionToken) {
  return rpc_('CERRADO_RELATORIO_ASSEMBLEIA_FAILED', sessionToken, function() {
    var user = SessionService.requireUser();
    if (user.role_code !== 'ADMIN') AuthorizationService.assertPermission('cerrado.council');
    return CerradoGovernanceService.relatorioAssembleia(filtros || {}, user);
  });
}

/* ---------- Integração Cerrado em Pé + Moeda HR + Análises ---------- */

function apiPainelRegenerativoCompleto(groupId, opcoes, sessionToken) {
  return rpc_('PAINEL_REGENERATIVO_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    CerradoAccessService.exigeDoGrupo(SessionService.requireUser(), groupId);
    return CerradoIntegrationService.painelRegenerativoCompleto(groupId, opcoes || {});
  });
}

function apiRelatorioNarrativoIntegrado(groupId, periodo, sessionToken) {
  return rpc_('RELATORIO_NARRATIVO_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('cerrado.read');
    CerradoAccessService.exigeDoGrupo(SessionService.requireUser(), groupId);
    return CerradoIntegrationService.relatorioNarrativoIntegrado(groupId, periodo || {});
  });
}

function apiExportarParaAnalise(groupId, sessionToken) {
  return rpc_('EXPORTAR_ANALISE_FAILED', sessionToken, function() {
    AuthorizationService.assertPermission('dashboard.read');
    CerradoAccessService.exigeDoGrupo(SessionService.requireUser(), groupId);
    return CerradoIntegrationService.exportarParaAnalise(groupId);
  });
}

function componentContract_AppsScriptEntryPoints() {
  return {
    file: 'AppsScriptEntryPoints.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
