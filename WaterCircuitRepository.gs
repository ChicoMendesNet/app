/**
 * @file WaterCircuitRepository.gs
 * @description Repositório CRUD dos circuitos de água (Mapa da água da moeda social HR).
 * @responsibilities Dar à aba WaterCircuits a mesma interface dos demais repositórios.
 * @integrations BaseRepositoryFactory, SpreadsheetGateway, EntityRegistry (water_circuits), QueryService, WaterCircuitService.
 * @data WaterCircuits (escopo por grupo; a escrita passa pelo QueryService, que aplica as regras de segurança da água).
 * @security Não escreva aqui por serviço: a validação S1 a S6 mora no QueryService (VALIDADORES_DE_ESCRITA).
 * @extension Sem extensão prevista.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var WaterCircuitRepository = createRepository_('WATER_CIRCUITS', 'WaterCircuit');

function componentContract_WaterCircuitRepository() {
  return {
    file: 'WaterCircuitRepository.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
