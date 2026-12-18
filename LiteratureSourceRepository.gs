/**
 * @file LiteratureSourceRepository.gs
 * @description Repository CRUD da entidade Literature source.
 * @responsibilities Lista, consulta, cria, atualiza e remove registros da planilha LiteratureSources.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, QueryService, serviços do domínio.
 * @data LiteratureSources e relações por ID.
 * @security Usa apenas o gateway; validações e autorização são executadas nas camadas superiores.
 * @extension Adicionar regras específicas de integridade referencial e soft delete.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var LiteratureSourceRepository = createRepository_('LITERATURE_SOURCES', 'Literature source');

function componentContract_LiteratureSourceRepository() {
  return {
    file: 'LiteratureSourceRepository.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
