/**
 * @file HealthCheckService.gs
 * @description Verificações de saúde técnica e funcional da implantação.
 * @responsibilities Valida configuração, planilhas, schema, repositórios, serviços e o ciclo de hash de senha.
 * @integrations EnvironmentService, SetupService, SchemaService, EntityRegistry, PasswordService.
 * @data Health report com status geral e erros específicos.
 * @security Não devolve SPREADSHEETS_ID completo nem credenciais. Não cria sessões nem usuários de teste.
 * @extension Adicionar checks de quotas, performance e integridade de dados.
 */

var HealthCheckService = (function() {

  function run() {
    var checks = {
      timestamp: DateService.nowIso(),
      version: APP_CONFIG.VERSION,
      environment: APP_CONFIG.ENVIRONMENT,
      checks: {
        configuration: checkConfiguration(),
        spreadsheet: checkSpreadsheet(),
        schema: checkSchema(),
        repositories: checkRepositories(),
        services: checkServices(),
        passwords: checkPasswords()
      }
    };
    checks.overall_status = overallStatus(checks.checks);
    return checks;
  }

  // Versão pública: sem detalhes de configuração.
  function summary() {
    var full = run();
    return { version: full.version, overall_status: full.overall_status, timestamp: full.timestamp };
  }

  function overallStatus(results) {
    var statuses = Object.keys(results).map(function(key) { return results[key].status; });
    if (statuses.indexOf('error') !== -1) return 'degraded';
    if (statuses.indexOf('warning') !== -1) return 'warning';
    return 'healthy';
  }

  function checkConfiguration() {
    try {
      var missing = [];
      if (!PropertiesService.getScriptProperties().getProperty(APP_CONFIG.PROPERTY_KEYS.SPREADSHEETS_ID)) {
        missing.push(APP_CONFIG.PROPERTY_KEYS.SPREADSHEETS_ID);
      }
      return missing.length === 0
        ? { status: 'ok', message: 'Configuração obrigatória presente' }
        : { status: 'error', message: 'Propriedades faltando: ' + missing.join(', ') };
    } catch (e) {
      return { status: 'error', message: e.message };
    }
  }

  function checkSpreadsheet() {
    try {
      var verification = SetupService.verify();
      return verification.ok
        ? { status: 'ok', message: 'Todas as ' + SchemaService.ABAS_DO_PROJETO.length + ' abas do projeto existem' }
        : { status: 'error', message: 'Abas faltando: ' + verification.missing.join(', ') };
    } catch (e) {
      return { status: 'error', message: 'Erro acessando planilha: ' + e.message };
    }
  }

  function checkSchema() {
    try {
      var report = SchemaService.validate();
      var problems = report.missingSheets.concat(Object.keys(report.missingColumns).map(function(sheet) {
        return sheet + ' (colunas: ' + report.missingColumns[sheet].join(', ') + ')';
      }));
      return problems.length === 0
        ? { status: 'ok', message: 'Schema alinhado com a planilha' }
        : { status: 'warning', message: 'Divergências: ' + problems.join('; ') };
    } catch (e) {
      return { status: 'error', message: 'Erro verificando schema: ' + e.message };
    }
  }

  function checkRepositories() {
    try {
      var registry = getEntityRegistry_();
      var failed = [];
      Object.keys(registry).forEach(function(entity) {
        var repo = registry[entity];
        if (!repo || typeof repo.list !== 'function' || !SHEET_NAMES[repo.sheetKey]) {
          failed.push(entity);
        }
      });
      return failed.length === 0
        ? { status: 'ok', message: Object.keys(registry).length + ' repositórios resolvidos' }
        : { status: 'error', message: 'Repositórios sem aba válida: ' + failed.join(', ') };
    } catch (e) {
      return { status: 'error', message: 'Erro em repositories: ' + e.message };
    }
  }

  function checkServices() {
    var required = {
      soil: 'SoilQualityIndexService', recommendation: 'RecommendationService', fire: 'FireEventService',
      animal: 'AnimalEcologyService', trace: 'TraceService', ahp: 'AhpDecisionService',
      fuzzy: 'FuzzyDecisionService', report: 'ReportGeneratorService'
    };
    var failed = Object.keys(required).filter(function(key) { return typeof globalThis[required[key]] === 'undefined'; });
    return failed.length === 0
      ? { status: 'ok', message: Object.keys(required).length + ' serviços críticos carregados' }
      : { status: 'error', message: 'Serviços não carregados: ' + failed.join(', ') };
  }

  function checkPasswords() {
    try {
      var sample = 'teste-saude-' + Utilities.getUuid();
      var hashed = PasswordService.hashPassword(sample);
      var ok = PasswordService.verify(sample, hashed.salt, hashed.hash, hashed.iterations) &&
               !PasswordService.verify(sample + 'x', hashed.salt, hashed.hash, hashed.iterations);
      return ok
        ? { status: 'ok', message: 'Hash de senha funcional (' + hashed.iterations + ' iterações)' }
        : { status: 'error', message: 'Ciclo de hash de senha falhou' };
    } catch (e) {
      return { status: 'error', message: 'Erro no hash de senha: ' + e.message };
    }
  }

  return { run: run, summary: summary };
})();

function componentContract_HealthCheckService() {
  return {
    file: 'HealthCheckService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
