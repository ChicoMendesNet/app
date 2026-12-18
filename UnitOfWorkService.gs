/**
 * @file UnitOfWorkService.gs
 * @description Unidade de trabalho: várias escritas em abas diferentes, todas ou nenhuma.
 * @responsibilities Roda um bloco sob lock com desfazer (rollback) e expõe create/update/remove por repositório.
 * @integrations SpreadsheetGateway.transaction, BaseRepositoryFactory.
 * @data Qualquer entidade do EntityRegistry; o desfazer guarda o estado anterior das linhas alteradas.
 * @security Não ignora ScopeService/AuthorizationService: as permissões são checadas pelo endpoint antes de chamar.
 * @extension Para abortar sem erro, lance uma exceção; o resultado do bloco vira o retorno de run().
 *
 * Uso:
 *   UnitOfWorkService.run(function(uow) {
 *     var scenario = uow.create(DecisionScenarioRepository, { goal: 'X' });
 *     uow.create(DecisionCriteriaRepository, { scenario_id: scenario.id, name: 'Renda' });
 *     return scenario;   // se qualquer passo lançar erro, nada fica gravado
 *   });
 * Dentro do bloco use só uow.* (não os repositórios diretamente), para a escrita entrar no desfazer.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var UnitOfWorkService = (function() {
  function sheetOf(repository) {
    if (!repository || !repository.sheetKey) throw new Error('Repositório inválido para a unidade de trabalho.');
    return BaseRepositoryFactory.resolveSheetName(repository.sheetKey);
  }

  /** Executa work(uow) como uma transação. Em erro, desfaz as escritas e relança (error.rolledBack). */
  function run(work) {
    return SpreadsheetGateway.transaction(function(tx) {
      return work({
        getById: function(repository, id) { return tx.getById(sheetOf(repository), id); },
        list: function(repository, filters) { return tx.list(sheetOf(repository), filters || {}); },
        create: function(repository, payload) { return tx.insert(sheetOf(repository), payload || {}); },
        createMany: function(repository, payloads) { return tx.insertMany(sheetOf(repository), payloads || []); },
        update: function(repository, id, payload) { return tx.update(sheetOf(repository), id, payload || {}); },
        remove: function(repository, id) { return tx.remove(sheetOf(repository), id); }
      });
    });
  }

  return { run: run };
})();

function componentContract_UnitOfWorkService() {
  return {
    file: 'UnitOfWorkService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway.transaction'
  };
}
