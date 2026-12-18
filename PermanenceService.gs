/**
 * @file PermanenceService.gs
 * @description Fachada de permanência do Cerrado em Pé (CP-03): situação, pendências, alertas.
 * @responsibilities Agregar StandingCheckService e ExternalAlertService.
 * @integrations StandingCheckService, ExternalAlertService, TaskRepository.
 * @data Nenhuma aba própria; delega aos serviços.
 * @security Permissões verificadas nos endpoints (cerrado.read, cerrado.verify, cerrado.monitor).
 * @extension Adicionar análise de risco ou priorização.
 *
 * Este componente pertence à arquitetura plana do projeto.
 */
var PermanenceService = (function() {

  /**
   * Situação da gleba no período.
   * @param {string} areaId - ID da gleba
   * @param {Object} periodo - {ano} ou {inicio, fim}
   * @returns {Object} {situacao, elegivel_m2, fogo_nao_autorizado, verificacoes, alertas, explicacao}
   */
  function situacao(areaId, periodo) {
    return StandingCheckService.situacao(areaId, periodo);
  }

  /**
   * Pendências de verificação do grupo.
   * @param {string} groupId - ID do grupo
   * @param {Object} opcoes - opções de filtro
   * @returns {Array} [{area_id, area_nome, ultima_verificacao, dias_sem_verificacao}]
   */
  function pendenciasVerificacao(groupId, opcoes) {
    return StandingCheckService.pendenciasVerificacao(groupId, opcoes);
  }

  /**
   * Importar alertas externos.
   * @param {string} programId - ID do programa
   * @param {string} csv - texto CSV
   * @param {Object} user - sessão de quem importa
   * @returns {Object} {importados, duplicados, tasks_criadas, ignoradas}
   */
  function importarAlertas(programId, csv, user) {
    return ExternalAlertService.importarCSV(programId, csv, user);
  }

  return {
    situacao: situacao,
    pendenciasVerificacao: pendenciasVerificacao,
    importarAlertas: importarAlertas
  };
})();

function componentContract_PermanenceService() {
  return {
    file: 'PermanenceService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
