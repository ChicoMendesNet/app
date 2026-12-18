/**
 * @file SetupService.gs
 * @description Inicialização idempotente da Google Sheet central: abas, papéis, matriz de permissões, catálogos e primeiro ADMIN.
 * @responsibilities setupProject() na ordem ensureAllSheets → seedRoles → seedRolePermissions → seedCatalogs → ensureBootstrapAdmin.
 *   Rodar de novo não duplica nada: cada etapa grava só o que falta.
 * @integrations SchemaService, SpreadsheetGateway, SeedDataService, EntityRegistry, RoleRepository, RolePermissionRepository, UserRepository, AuthService, PasswordService.
 * @data Papéis (Roles), matriz (RolePermissions), catálogos e o primeiro usuário ADMIN.
 * @security Nunca cria usuários com senha padrão. As propriedades BOOTSTRAP_ADMIN_* são apagadas depois que o admin é criado.
 * @extension Para mudar a política de acesso, edite DEFAULT_ROLE_PERMISSIONS e rode setupProject de novo.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */

/** Papéis oficiais: os mesmos de ScopeService (ADMIN vê tudo; TECNICO atende grupos; PRODUTOR vê o que é seu). */
var ROLE_DEFINITIONS = {
  ADMIN: { name: 'Administrador', description: 'Acesso total ao sistema. A matriz não se aplica (AuthorizationService).' },
  TECNICO: { name: 'Técnico', description: 'Atende grupos: lê e grava dados de campo e pesquisa.' },
  PRODUTOR: { name: 'Produtor', description: 'Lê e grava o que é seu ou do seu grupo (ScopeService).' }
};

/**
 * Entidades agrupadas por tipo de acesso. Cada entidade do EntityRegistry deve estar em um grupo (ver testes).
 * campo_por_grupo e campo_por_dono têm regra em SCHEMA_META.scoped. campo_sem_escopo não tem: ScopeService
 * não filtra essas entidades, então só o ADMIN as lê. Os testes conferem essa correspondência.
 */
var ENTITY_GROUPS = {
  campo_por_grupo: ['properties', 'plots', 'agroforestry_systems', 'soil_samples', 'harvest_records', 'tasks', 'water_circuits', 'native_areas', 'carbon_inventories', 'standing_checks'],
  campo_por_dono: ['visual_assessments', 'field_observations', 'management_practices', 'fire_events'],
  campo_sem_escopo: ['soil_layers', 'chemical_analyses', 'physical_analyses', 'biological_analyses', 'environmental_monitoring', 'fauna_sightings'],
  catalogos: ['species', 'crops', 'visual_indicators', 'products', 'storage_units', 'price_references'],
  pesquisa: ['literature_sources', 'review_searches', 'comparisons', 'decision_scenarios', 'decision_criteria', 'decision_alternatives', 'decision_judgments', 'decision_results'],
  pessoas_e_operacao: ['members', 'groups', 'user_groups', 'recommendations', 'processing_units', 'processing_batches', 'stock_lots', 'stock_movements', 'quality_checks', 'customers', 'sales_orders', 'sale_items'],
  administracao: ['users', 'roles', 'permissions', 'role_permissions', 'audit_logs']
};

/**
 * Permissões da moeda social HR. moeda.verify e moeda.council só têm efeito para quem também tem a função no grupo
 * (UserGroups.role_in_group = verificador / conselho_moeda): o serviço confere na hora, não a sessão (CurrencyAccountService).
 */
var MOEDA_PERMISSOES_PRODUTOR = ['moeda.read', 'moeda.trade', 'moeda.verify', 'moeda.council'];
var MOEDA_PERMISSOES_TECNICO = ['moeda.read', 'moeda.verify', 'moeda.council'];

/**
 * Permissões do módulo Cerrado em Pé. cerrado.verify e cerrado.council seguem o mesmo padrão da moeda.
 */
var CERRADO_PERMISSOES_PRODUTOR = ['cerrado.read', 'cerrado.monitor', 'cerrado.verify', 'cerrado.council', 'cerrado.treasury'];
var CERRADO_PERMISSOES_TECNICO = ['cerrado.read', 'cerrado.monitor', 'cerrado.verify', 'cerrado.council'];

/**
 * Matriz padrão de TECNICO e PRODUTOR (política conservadora, de falha fechada).
 * - TECNICO lê e grava o que tem escopo por grupo; PRODUTOR, o que tem escopo por grupo ou por dono.
 * - Entidades sem escopo, endpoints agregados (análises, resumos, recomendações, reports.read) e o dashboard
 *   ficam só com o ADMIN, porque ScopeService não filtra esses dados. Liberar exige escopo antes.
 * ADMIN não aparece aqui: recebe todas as entidades do registro mais ADMIN_EXTRA_PERMISSIONS.
 */
var DEFAULT_ROLE_PERMISSIONS = {
  TECNICO: {
    read: ENTITY_GROUPS.campo_por_grupo.concat(ENTITY_GROUPS.catalogos, ENTITY_GROUPS.pesquisa, ['groups']),
    create: ENTITY_GROUPS.campo_por_grupo.concat(ENTITY_GROUPS.pesquisa),
    update: ENTITY_GROUPS.campo_por_grupo.concat(ENTITY_GROUPS.pesquisa),
    delete: [],
    extra: ['galeria.read'].concat(MOEDA_PERMISSOES_TECNICO, CERRADO_PERMISSOES_TECNICO)
  },
  PRODUTOR: {
    read: ENTITY_GROUPS.campo_por_grupo.concat(ENTITY_GROUPS.campo_por_dono, ENTITY_GROUPS.catalogos),
    create: ENTITY_GROUPS.campo_por_grupo.concat(ENTITY_GROUPS.campo_por_dono),
    update: ENTITY_GROUPS.campo_por_grupo.concat(ENTITY_GROUPS.campo_por_dono),
    delete: [],
    extra: ['galeria.read'].concat(MOEDA_PERMISSOES_PRODUTOR, CERRADO_PERMISSOES_PRODUTOR)
  }
};

/** Códigos avulsos do ADMIN (não são entidades do registro). galeria.read (gráficos agregados da tela inicial) vale para todos os perfis. */
var ADMIN_EXTRA_PERMISSIONS = ['galeria.read', 'dashboard.read', 'dashboard.admin', 'reports.read', 'settings.read', 'users.manage_roles', 'members.read_pii', 'technical.manage',
  'moeda.read', 'moeda.trade', 'moeda.verify', 'moeda.council', 'moeda.admin',
  'cerrado.read', 'cerrado.monitor', 'cerrado.verify', 'cerrado.council', 'cerrado.treasury', 'cerrado.admin'];

var SetupService = {
  setupProject: function() {
    EnvironmentService.spreadsheetId();
    var sheets = SchemaService.ensureAllSheets();
    var roles = SetupService.seedRoles();
    var permissions = SetupService.seedRolePermissions();
    // Catálogos de referência (espécies, produtos, culturas) não são criados: as abas deles ficam fora do projeto.
    var seed = { catalogos: 'não criados (abas fora do projeto)' };
    var admin = SetupService.ensureBootstrapAdmin();
    return { ok: true, sheets: sheets, roles: roles, permissions: permissions, seed: seed, admin: admin, version: APP_CONFIG.VERSION };
  },

  /** Cria os papéis oficiais que ainda não existem (por código). */
  seedRoles: function() {
    var created = 0;
    Object.keys(ROLE_DEFINITIONS).forEach(function(code) {
      if (RoleRepository.list({ code: code }).length) return;
      RoleRepository.create({ code: code, name: ROLE_DEFINITIONS[code].name, description: ROLE_DEFINITIONS[code].description, active: true });
      created++;
    });
    return { roles_created: created };
  },

  /** Grava em lote as linhas da matriz padrão que ainda não existem em RolePermissions. */
  seedRolePermissions: function() {
    var existing = {};
    RolePermissionRepository.list({}).forEach(function(row) { existing[permissionKey_(row)] = true; });
    var missing = defaultPermissionRows_().filter(function(row) { return !existing[permissionKey_(row)]; });
    SpreadsheetGateway.insertMany(SHEET_NAMES.ROLE_PERMISSIONS, missing);
    return { role_permissions_created: missing.length };
  },

  /**
   * Cria o primeiro ADMIN a partir das Script Properties BOOTSTRAP_ADMIN_USERNAME e BOOTSTRAP_ADMIN_PASSWORD.
   * Só age quando não existe nenhum usuário ativo, então é idempotente. A senha nunca é registrada em log.
   * Depois de criar o admin, as duas propriedades são apagadas.
   */
  ensureBootstrapAdmin: function() {
    // Usuários de demonstração (DEMO_) não contam: senão o administrador real nunca seria criado depois da demonstração.
    var activeUsers = UserRepository.list({}).filter(function(user) {
      return isTrue(user.active) && String(user.id || '').indexOf('DEMO_') !== 0;
    });
    if (activeUsers.length > 0) return { created: false, reason: 'ALREADY_HAS_USERS' };

    var props = PropertiesService.getScriptProperties();
    var username = String(props.getProperty(APP_CONFIG.PROPERTY_KEYS.BOOTSTRAP_ADMIN_USERNAME) || '').trim();
    var password = String(props.getProperty(APP_CONFIG.PROPERTY_KEYS.BOOTSTRAP_ADMIN_PASSWORD) || '');
    if (!username || !password) return { created: false, reason: 'NOT_CONFIGURED' };
    if (UserRepository.findByUsername(username)) return { created: false, reason: 'USERNAME_EXISTS' };
    PasswordService.validate(password);

    if (!RoleRepository.list({ code: 'ADMIN' }).length) SetupService.seedRoles();
    var role = RoleRepository.list({ code: 'ADMIN' })[0];
    var user = UserRepository.create(Object.assign({
      username: username,
      display_name: 'Administrador',
      role_id: role.id,
      active: true,
      must_change_password: true
    }, AuthService.credentialFields(password)));
    AuditService.record('BOOTSTRAP_ADMIN', 'Users', user.id, { username: username }, user.id);
    props.deleteProperty(APP_CONFIG.PROPERTY_KEYS.BOOTSTRAP_ADMIN_PASSWORD);
    props.deleteProperty(APP_CONFIG.PROPERTY_KEYS.BOOTSTRAP_ADMIN_USERNAME);
    return { created: true, username: username, user_id: user.id, properties_removed: true };
  },

  verify: function() {
    var missing = SchemaService.ABAS_DO_PROJETO.filter(function(name) { return !SpreadsheetGateway.hasSheet(name); });
    return { ok: missing.length === 0, missing: missing };
  }
};

/**
 * Ponto de entrada para o editor do Apps Script (Executar > setupProject): cria as abas, papéis, permissões,
 * catálogos e o primeiro ADMIN (a partir das propriedades BOOTSTRAP_ADMIN_*). Idempotente.
 * Funções de topo também podem ser chamadas pela página; por isso há limite de execuções por hora.
 */
function setupProject() {
  RateLimitService.assertAllowed('setup:global', 10, 3600);
  return AppLockService.withScriptLock(function() { return SetupService.setupProject(); });
}

function permissionKey_(row) {
  return [row.role_code, row.entity, row.action].join('|');
}

/** Linhas de RolePermissions da matriz padrão: uma por papel, entidade e ação, mais os códigos avulsos. */
function defaultPermissionRows_() {
  var rows = [];
  var allEntities = Object.keys(getEntityRegistry_());
  Object.keys(ROLE_DEFINITIONS).forEach(function(role) {
    var grant = role === 'ADMIN'
      ? { read: allEntities, create: allEntities, update: allEntities, delete: allEntities, extra: ADMIN_EXTRA_PERMISSIONS }
      : DEFAULT_ROLE_PERMISSIONS[role];
    ['read', 'create', 'update', 'delete'].forEach(function(action) {
      (grant[action] || []).forEach(function(entity) {
        rows.push({ role_code: role, entity: entity, action: action, allowed: true });
      });
    });
    (grant.extra || []).forEach(function(code) {
      var dot = code.indexOf('.');
      rows.push({ role_code: role, entity: code.slice(0, dot), action: code.slice(dot + 1), allowed: true });
    });
  });
  return rows;
}

function componentContract_SetupService() {
  return {
    file: 'SetupService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
