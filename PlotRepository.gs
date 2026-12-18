/**
 * @file PlotRepository.gs
 * @description Repository CRUD da entidade Plot.
 * @responsibilities Lista, consulta, cria, atualiza e remove registros da planilha Plots.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, QueryService, serviços do domínio.
 * @data Plots e relações por ID.
 * @security Usa apenas o gateway; validações e autorização são executadas nas camadas superiores.
 * @extension Adicionar regras específicas de integridade referencial e soft delete.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var PlotRepository = createRepository_('PLOTS', 'Plot');

function componentContract_PlotRepository() {
  return {
    file: 'PlotRepository.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
