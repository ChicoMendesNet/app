/**
 * @file EntityRegistry.gs
 * @description Mapa de entidades públicas para repositories de planilhas concretas.
 * @responsibilities Traduz nomes de domínio da API em repositories autorizados.
 * @integrations QueryService, todos os repositories.
 * @data Nomes de entidades lógicas.
 * @security Whitelist explícita e sem acesso direto a nomes de planilhas.
 * @extension Adicionar aliases versionados.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
function getEntityRegistry_() {
  return {
    users: UserRepository, roles: RoleRepository, permissions: PermissionRepository,
    role_permissions: RolePermissionRepository, groups: GroupRepository, user_groups: UserGroupRepository,
    members: MemberRepository, properties: PropertyRepository, plots: PlotRepository, agroforestry_systems: AgroforestryRepository,
    species: SpeciesRepository, crops: CropRepository, soil_samples: SoilSampleRepository,
    soil_layers: SoilLayerRepository, chemical_analyses: ChemicalAnalysisRepository,
    physical_analyses: PhysicalAnalysisRepository, biological_analyses: BiologicalAnalysisRepository,
    visual_indicators: VisualIndicatorRepository, visual_assessments: VisualAssessmentRepository,
    field_observations: FieldObservationRepository, management_practices: ManagementPracticeRepository,
    fire_events: FireEventRepository, literature_sources: LiteratureSourceRepository,
    review_searches: ReviewSearchRepository, comparisons: ComparisonRepository,
    recommendations: RecommendationRepository, decision_criteria: DecisionCriteriaRepository,
    decision_alternatives: DecisionAlternativeRepository, decision_judgments: DecisionJudgmentRepository,
    decision_results: DecisionResultRepository,
    harvest_records: HarvestRecordRepository, processing_units: ProcessingUnitRepository,
    processing_batches: ProcessingBatchRepository, products: ProductRepository,
    storage_units: StorageUnitRepository, stock_lots: StockLotRepository,
    stock_movements: StockMovementRepository, customers: CustomerRepository,
    sales_orders: SalesOrderRepository, sale_items: SaleItemRepository,
    quality_checks: QualityCheckRepository, price_references: PriceReferenceRepository,
    environmental_monitoring: EnvironmentalMonitoringRepository, tasks: TaskRepository,
    audit_logs: AuditLogRepository, fauna_sightings: FaunaSightingRepository, decision_scenarios: DecisionScenarioRepository,
    water_circuits: WaterCircuitRepository, native_areas: NativeAreaRepository, carbon_inventories: CarbonInventoryRepository,
    standing_checks: StandingCheckRepository
  };
}

var EntityRegistry = {};

function componentContract_EntityRegistry() {
  return {
    file: 'EntityRegistry.gs',
    status: 'scaffold',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
