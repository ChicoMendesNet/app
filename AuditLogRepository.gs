/**
 * @file AuditLogRepository.gs
 * @description Repository somente leitura da trilha de auditoria (aba AuditLogs).
 * @responsibilities Permite listar eventos para relatórios de conformidade e a tela de auditoria.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, ReportGeneratorService, AuditService.
 * @data AuditLogs.
 * @security Escrita só pelo AuditService; QueryService bloqueia create/update/remove via RPC.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var AuditLogRepository = createRepository_('AUDIT_LOGS', 'Audit log');

function componentContract_AuditLogRepository() {
  return {
    file: 'AuditLogRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
