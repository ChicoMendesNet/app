/**
 * @file SeedDataService.gs
 * @description Dados sementes: catálogo de espécies, produtos, unidades de armazenamento, culturas.
 * @responsibilities seedSpecies(), seedProducts(), seedStorageUnits(), seedCrops().
 * @integrations SpeciesRepository, ProductRepository, StorageUnitRepository, CropRepository.
 * @data 20 espécies Cerrado, 15 produtos, 5 unidades, culturas agrícolas.
 * @security Sem sensibilidade; pode ser rodado em desenvolvimento.
 * @extension Adicionar seed de clientes, fornecedores, preços.
 */

var SeedDataService = (function() {

  /** Grava só os registros que ainda não existem, em um único lote. Idempotente. */
  function insertMissing(repository, sheetName, records) {
    var missing = records.filter(function(record) { return !repository.getById(record.id); });
    SpreadsheetGateway.insertMany(sheetName, missing);
    return missing.length;
  }

  /**
   * Espécies do Cerrado que faltavam no seed inicial. Fonte única de espécies:
   * SpeciesCatalogService.seedCatalog delega para seedSpecies, que usa esta lista junto com a principal.
   */
  var CERRADO_SPECIES_EXTRA = [
    { id: 'ESP_MANGABA', common_name: 'Mangaba', scientific_name: 'Hancornia speciosa', functional_role: 'frutífera', legume: false, flammability_class: 'alta', notes: 'Espécie regional do Cerrado' },
    { id: 'ESP_IPE_AMARELO', common_name: 'Ipê Amarelo', scientific_name: 'Tabebuia vellosoi', functional_role: 'lenhosa', legume: false, flammability_class: 'baixa', notes: 'Espécie regional do Cerrado' },
    { id: 'ESP_IPE_ROXO', common_name: 'Ipê Roxo', scientific_name: 'Tabebuia impetiginosa', functional_role: 'lenhosa', legume: false, flammability_class: 'baixa', notes: 'Espécie regional do Cerrado' },
    { id: 'ESP_COPAIBA', common_name: 'Copaíba', scientific_name: 'Copaifera langsdorffii', functional_role: 'lenhosa', legume: true, flammability_class: 'baixa', notes: 'Espécie regional do Cerrado' },
    { id: 'ESP_ARROEIRA', common_name: 'Aroeira', scientific_name: 'Myracrodruon urundeuva', functional_role: 'lenhosa', legume: false, flammability_class: 'média', notes: 'Espécie regional do Cerrado' },
    { id: 'ESP_ANGICO', common_name: 'Angico', scientific_name: 'Anadenanthera colubrina', functional_role: 'lenhosa', legume: true, flammability_class: 'alta', notes: 'Espécie regional do Cerrado' },
    { id: 'ESP_EUCALIPTO', common_name: 'Eucalipto', scientific_name: 'Eucalyptus spp.', functional_role: 'lenhosa', legume: false, flammability_class: 'alta', origin: 'exótico', notes: 'Exótico (introduzido). Risco moderado de invasão e alta inflamabilidade: avaliar antes de plantar perto de nascentes.' },
    { id: 'ESP_LEUCENA', common_name: 'Leucena', scientific_name: 'Leucaena leucocephala', functional_role: 'adubação_verde', legume: true, flammability_class: 'alta', origin: 'exótica', notes: 'Exótica (introduzida). Risco alto de invasão em áreas abertas e alta inflamabilidade. Adubação verde sob controle.' },
    { id: 'ESP_GLIRICIDIA', common_name: 'Gliricídia', scientific_name: 'Gliricidia sepium', functional_role: 'adubação_verde', legume: true, flammability_class: 'alta', origin: 'exótica', notes: 'Exótica (introduzida). Risco moderado de naturalização. Adubação verde e sombra, com monitoramento da dispersão.' },
    { id: 'ESP_CROTALARIA', common_name: 'Crotalária', scientific_name: 'Crotalaria juncea', functional_role: 'adubação_verde', legume: true, flammability_class: 'alta', origin: 'exótica', notes: 'Exótica (introduzida), naturalizada em parte do Brasil. Adubação verde de risco baixo.' },
    { id: 'ESP_FEIJAO_DE_PORCO', common_name: 'Feijão de Porco', scientific_name: 'Canavalia ensiformis', functional_role: 'adubação_verde', legume: true, flammability_class: 'média', origin: 'exótico', notes: 'Exótico (introduzido). Risco moderado de invasão: adubação verde com controle de dispersão.' },
    { id: 'ESP_CAFE', common_name: 'Café', scientific_name: 'Coffea arabica', functional_role: 'cultivo', legume: false, flammability_class: 'média', origin: 'exótico', notes: 'Exótico (cultura introduzida). Risco baixo de invasão em sistemas manejados.' },
    { id: 'ESP_MAMAO', common_name: 'Mamão', scientific_name: 'Carica papaya', functional_role: 'cultivo', legume: false, flammability_class: 'alta', origin: 'exótico', notes: 'Exótico (cultura introduzida). Risco baixo de invasão em sistemas manejados.' }
  ];

  function seedSpecies() {
    var species = [
      {
        id: 'ESP_CUMARI',
        common_name: 'Cumari do Cerrado',
        // VALIDAR: nome científico do cumari-do-cerrado a confirmar (provável Capsicum baccatum var. praetermissum).
        scientific_name: 'Capsicum pubescens',
        family: 'Solanaceae',
        origin: 'Cerrado nativo',
        economic_use: 'fruto/especiaria',
        ecological_role: 'pioneira',
        propagation_method: 'sementes',
        min_altitude: 800,
        max_altitude: 1500,
        preferences: 'meia-sombra, bem drenado'
      },
      {
        id: 'ESP_BURITI',
        common_name: 'Buriti',
        scientific_name: 'Mauritia flexuosa',
        functional_role: 'frutífera',
        legume: false,
        flammability_class: 'média',
        family: 'Arecaceae',
        origin: 'Cerrado nativo',
        economic_use: 'fibra/óleo',
        ecological_role: 'estruturante',
        propagation_method: 'sementes',
        min_altitude: 500,
        max_altitude: 1200,
        preferences: 'solos hidromórficos'
      },
      {
        id: 'ESP_CAGAITA',
        common_name: 'Cagaita',
        scientific_name: 'Eugenia dysenterica',
        functional_role: 'frutífera',
        legume: false,
        flammability_class: 'alta',
        family: 'Myrtaceae',
        origin: 'Cerrado nativo',
        economic_use: 'fruto/cosmético',
        ecological_role: 'pioneira',
        propagation_method: 'sementes',
        min_altitude: 600,
        max_altitude: 1400,
        preferences: 'pleno sol, drenado'
      },
      {
        id: 'ESP_MURICI',
        common_name: 'Murici',
        scientific_name: 'Byrsonima crassifolia',
        family: 'Malpighiaceae',
        origin: 'Cerrado nativo',
        economic_use: 'fruto/cosmético',
        ecological_role: 'pioneira',
        propagation_method: 'sementes',
        min_altitude: 400,
        max_altitude: 1200,
        preferences: 'pleno sol, tolerante'
      },
      {
        id: 'ESP_PEQUI',
        common_name: 'Pequi',
        scientific_name: 'Caryocar brasiliense',
        functional_role: 'frutífera',
        legume: false,
        flammability_class: 'baixa',
        family: 'Caryocaraceae',
        origin: 'Cerrado nativo',
        economic_use: 'óleo/fruto',
        ecological_role: 'estruturante',
        propagation_method: 'sementes',
        min_altitude: 300,
        max_altitude: 1500,
        preferences: 'pleno sol, profundo'
      },
      {
        id: 'ESP_JATOBA',
        common_name: 'Jatobá',
        scientific_name: 'Hymenaea courbaril',
        functional_role: 'lenhosa',
        legume: true,
        flammability_class: 'baixa',
        family: 'Fabaceae',
        origin: 'Cerrado/Floresta',
        economic_use: 'frutos/resina',
        ecological_role: 'estruturante',
        propagation_method: 'sementes',
        min_altitude: 200,
        max_altitude: 1500,
        preferences: 'profundo, bem drenado'
      },
      {
        id: 'ESP_BARU',
        common_name: 'Barú',
        scientific_name: 'Dipteryx alata',
        functional_role: 'frutífera',
        legume: true,
        flammability_class: 'baixa',
        family: 'Fabaceae',
        origin: 'Cerrado nativo',
        economic_use: 'fruto/castanha',
        ecological_role: 'estruturante',
        propagation_method: 'sementes',
        min_altitude: 700,
        max_altitude: 1500,
        preferences: 'bem drenado, pH 5.5-7'
      },
      {
        id: 'ESP_GUARANA',
        common_name: 'Guaraná',
        scientific_name: 'Paullinia cupana',
        family: 'Sapindaceae',
        origin: 'Amazônia/Cerrado',
        economic_use: 'sementes/energético',
        ecological_role: 'trepadeira produtiva',
        propagation_method: 'sementes/mudas',
        min_altitude: 300,
        max_altitude: 1000,
        preferences: 'sombra parcial, moist'
      },
      {
        id: 'ESP_CAJU',
        common_name: 'Cajueiro',
        scientific_name: 'Anacardium occidentale',
        family: 'Anacardiaceae',
        origin: 'Nordeste/Cerrado',
        economic_use: 'castanha/fruto',
        ecological_role: 'média produtiva',
        propagation_method: 'sementes/enxertia',
        min_altitude: 0,
        max_altitude: 1000,
        preferences: 'pleno sol, tolerante seca'
      },
      {
        id: 'ESP_ACEROLA',
        common_name: 'Acerola',
        scientific_name: 'Malpighia emarginata',
        family: 'Malpighiaceae',
        origin: 'Nordeste/Cerrado',
        economic_use: 'fruto/vitamina',
        ecological_role: 'média produtiva',
        propagation_method: 'sementes/mudas',
        min_altitude: 0,
        max_altitude: 1200,
        preferences: 'pleno sol, bem drenado'
      },
      {
        id: 'ESP_GOIABA',
        common_name: 'Goiabeira',
        scientific_name: 'Psidium guajava',
        family: 'Myrtaceae',
        origin: 'Tropical adaptada',
        economic_use: 'fruto/processado',
        ecological_role: 'média produtiva',
        propagation_method: 'sementes/mudas',
        min_altitude: 0,
        max_altitude: 1500,
        preferences: 'pleno sol, tolerante'
      },
      {
        id: 'ESP_MANGA',
        common_name: 'Mangueira',
        scientific_name: 'Mangifera indica',
        family: 'Anacardiaceae',
        origin: 'Tropical introduzida',
        economic_use: 'fruto/processado',
        ecological_role: 'média produtiva',
        propagation_method: 'enxertia/mudas',
        min_altitude: 0,
        max_altitude: 1000,
        preferences: 'pleno sol, drenado'
      },
      {
        id: 'ESP_BANANA',
        common_name: 'Bananeira',
        scientific_name: 'Musa spp.',
        functional_role: 'cultivo',
        legume: false,
        flammability_class: 'alta',
        family: 'Musaceae',
        origin: 'Tropical introduzida',
        economic_use: 'fruto',
        ecological_role: 'sotobosque produtivo',
        propagation_method: 'mudas/rizomas',
        min_altitude: 0,
        max_altitude: 1000,
        preferences: 'sombra parcial, moist'
      },
      {
        id: 'ESP_ABACAXI',
        common_name: 'Abacaxizeiro',
        scientific_name: 'Ananas comosus',
        family: 'Bromeliaceae',
        origin: 'Tropical introduzida',
        economic_use: 'fruto',
        ecological_role: 'sotobosque produtivo',
        propagation_method: 'mudas/coroas',
        min_altitude: 0,
        max_altitude: 1200,
        preferences: 'pleno sol/meia-sombra, drenado'
      },
      {
        id: 'ESP_MILHO',
        common_name: 'Milho',
        scientific_name: 'Zea mays',
        family: 'Poaceae',
        origin: 'Tropical introduzida',
        economic_use: 'grão/ração',
        ecological_role: 'anual produtiva',
        propagation_method: 'sementes',
        min_altitude: 0,
        max_altitude: 1500,
        preferences: 'pleno sol, profundo'
      },
      {
        id: 'ESP_FEIJAO',
        common_name: 'Feijão',
        scientific_name: 'Phaseolus vulgaris',
        family: 'Fabaceae',
        origin: 'Tropical introduzida',
        economic_use: 'grão',
        ecological_role: 'anual fixadora N',
        propagation_method: 'sementes',
        min_altitude: 0,
        max_altitude: 1500,
        preferences: 'pleno sol, drenado'
      },
      {
        id: 'ESP_MORANGA',
        common_name: 'Moranga/Abóbora',
        scientific_name: 'Cucurbita moschata',
        family: 'Cucurbitaceae',
        origin: 'Tropical introduzida',
        economic_use: 'fruto',
        ecological_role: 'anual rasteira',
        propagation_method: 'sementes',
        min_altitude: 0,
        max_altitude: 1400,
        preferences: 'pleno sol, moist'
      },
      {
        id: 'ESP_INHAME',
        common_name: 'Inhame',
        scientific_name: 'Dioscorea cayenensis',
        family: 'Dioscoreaceae',
        origin: 'Tropical introduzida',
        economic_use: 'tubérculo',
        ecological_role: 'trepadeira produtiva',
        propagation_method: 'rizomas/mudas',
        min_altitude: 0,
        max_altitude: 1200,
        preferences: 'sombra parcial, moist'
      },
      {
        id: 'ESP_MANDIOCA',
        common_name: 'Mandioca/Macaxeira',
        scientific_name: 'Manihot esculenta',
        functional_role: 'cultivo',
        legume: false,
        flammability_class: 'média',
        family: 'Euphorbiaceae',
        origin: 'Tropical introduzida',
        economic_use: 'tubérculo/farinha',
        ecological_role: 'média produtiva',
        propagation_method: 'mudas/estacas',
        min_altitude: 0,
        max_altitude: 1200,
        preferences: 'pleno sol, tolerante seca'
      },
      {
        id: 'ESP_CACAU',
        common_name: 'Cacaueiro',
        scientific_name: 'Theobroma cacao',
        family: 'Malvaceae',
        origin: 'Amazônia adaptada',
        economic_use: 'amêndoa/chocolate',
        ecological_role: 'média sob sombra',
        propagation_method: 'sementes/enxertia',
        min_altitude: 200,
        max_altitude: 900,
        preferences: 'sombra parcial, moist pH 6-6.5'
      }
    ];

    return { species_seeded: insertMissing(SpeciesRepository, SHEET_NAMES.SPECIES, species.concat(CERRADO_SPECIES_EXTRA)) };
  }

  function seedProducts() {
    var products = [
      {
        id: 'PROD_CUMARI_FRESCO',
        name: 'Cumari Fresco',
        species_id: 'ESP_CUMARI',
        unit: 'kg',
        processing_type: 'in_natura',
        shelf_life_days: 14,
        storage_requirement: 'refrigerado 8-15°C'
      },
      {
        id: 'PROD_CUMARI_PO',
        name: 'Cumari em Pólvora',
        species_id: 'ESP_CUMARI',
        unit: 'kg',
        processing_type: 'dried_ground',
        shelf_life_days: 365,
        storage_requirement: 'seco, hermético'
      },
      {
        id: 'PROD_BURITI_FIBRA',
        name: 'Fibra de Buriti',
        species_id: 'ESP_BURITI',
        unit: 'kg',
        processing_type: 'processed_fiber',
        shelf_life_days: 730,
        storage_requirement: 'seco'
      },
      {
        id: 'PROD_CAGAITA_POLPA',
        name: 'Polpa de Cagaita',
        species_id: 'ESP_CAGAITA',
        unit: 'kg',
        processing_type: 'frozen_pulp',
        shelf_life_days: 365,
        storage_requirement: 'congelado -18°C'
      },
      {
        id: 'PROD_MURICI_SUCO',
        name: 'Suco de Murici',
        species_id: 'ESP_MURICI',
        unit: 'litro',
        processing_type: 'juice_bottled',
        shelf_life_days: 180,
        storage_requirement: 'refrigerado 4-8°C'
      },
      {
        id: 'PROD_PEQUI_OLEO',
        name: 'Óleo de Pequi',
        species_id: 'ESP_PEQUI',
        unit: 'litro',
        processing_type: 'oil_extracted',
        shelf_life_days: 365,
        storage_requirement: 'fresco, hermético'
      },
      {
        id: 'PROD_BARU_CASTANHA',
        name: 'Castanha de Barú',
        species_id: 'ESP_BARU',
        unit: 'kg',
        processing_type: 'nuts_raw',
        shelf_life_days: 180,
        storage_requirement: 'seco, 15-18°C'
      },
      {
        id: 'PROD_GUARANA_PO',
        name: 'Guaraná em Pó',
        species_id: 'ESP_GUARANA',
        unit: 'kg',
        processing_type: 'powder',
        shelf_life_days: 365,
        storage_requirement: 'seco, hermético'
      },
      {
        id: 'PROD_CAJU_CASTANHA',
        name: 'Castanha de Caju',
        species_id: 'ESP_CAJU',
        unit: 'kg',
        processing_type: 'nuts_roasted',
        shelf_life_days: 180,
        storage_requirement: 'seco, 15-20°C'
      },
      {
        id: 'PROD_ACEROLA_FRUTO',
        name: 'Acerola Fresco',
        species_id: 'ESP_ACEROLA',
        unit: 'kg',
        processing_type: 'in_natura',
        shelf_life_days: 7,
        storage_requirement: 'refrigerado 4-8°C'
      },
      {
        id: 'PROD_GOIABA_POLPA',
        name: 'Polpa de Goiaba',
        species_id: 'ESP_GOIABA',
        unit: 'kg',
        processing_type: 'frozen_pulp',
        shelf_life_days: 365,
        storage_requirement: 'congelado -18°C'
      },
      {
        id: 'PROD_MANGA_FRUTA',
        name: 'Manga Fresca',
        species_id: 'ESP_MANGA',
        unit: 'kg',
        processing_type: 'in_natura',
        shelf_life_days: 21,
        storage_requirement: 'ambiente 18-22°C'
      },
      {
        id: 'PROD_MILHO_GRAO',
        name: 'Milho Grão',
        species_id: 'ESP_MILHO',
        unit: 'kg',
        processing_type: 'grains_dried',
        shelf_life_days: 365,
        storage_requirement: 'seco, hermético'
      },
      {
        id: 'PROD_FEIJAO_GRAO',
        name: 'Feijão Grão',
        species_id: 'ESP_FEIJAO',
        unit: 'kg',
        processing_type: 'grains_dried',
        shelf_life_days: 365,
        storage_requirement: 'seco, hermético'
      },
      {
        id: 'PROD_MANDIOCA_FARINHA',
        name: 'Farinha de Mandioca',
        species_id: 'ESP_MANDIOCA',
        unit: 'kg',
        processing_type: 'flour',
        shelf_life_days: 365,
        storage_requirement: 'seco, hermético'
      }
    ];

    return { products_seeded: insertMissing(ProductRepository, SHEET_NAMES.PRODUCTS, products) };
  }

  function seedStorageUnits() {
    var units = [
      {
        id: 'STORAGE_COOL_ROOM_1',
        name: 'Câmara Fria 01',
        type: 'cold_room',
        temperature_ideal: 8,
        humidity_ideal: 65,
        capacity_kg: 1000,
        active: 'true'
      },
      {
        id: 'STORAGE_FREEZER_1',
        name: 'Congelador 01',
        type: 'freezer',
        temperature_ideal: -18,
        humidity_ideal: null,
        capacity_kg: 500,
        active: 'true'
      },
      {
        id: 'STORAGE_DRY_STORE_1',
        name: 'Armazém Seco 01',
        type: 'dry_store',
        temperature_ideal: 18,
        humidity_ideal: 50,
        capacity_kg: 2000,
        active: 'true'
      },
      {
        id: 'STORAGE_AMBIENT_1',
        name: 'Prateleira Ambiente 01',
        type: 'ambient',
        temperature_ideal: 20,
        humidity_ideal: 60,
        capacity_kg: 500,
        active: 'true'
      },
      {
        id: 'STORAGE_HERMETIC_1',
        name: 'Containers Herméticos 01',
        type: 'hermetic_containers',
        temperature_ideal: 15,
        humidity_ideal: 40,
        capacity_kg: 300,
        active: 'true'
      }
    ];

    return { storage_units_seeded: insertMissing(StorageUnitRepository, SHEET_NAMES.STORAGE_UNITS, units) };
  }

  function seedCrops() {
    var crops = [
      {
        id: 'CROP_MILHO',
        common_name: 'Milho',
        species_id: 'ESP_MILHO',
        season_start_month: 11,
        season_end_month: 3,
        harvest_period_days: 120,
        yield_kg_per_hectare: 3000
      },
      {
        id: 'CROP_FEIJAO',
        common_name: 'Feijão',
        species_id: 'ESP_FEIJAO',
        season_start_month: 11,
        season_end_month: 2,
        harvest_period_days: 90,
        yield_kg_per_hectare: 1500
      },
      {
        id: 'CROP_MORANGA',
        common_name: 'Moranga',
        species_id: 'ESP_MORANGA',
        season_start_month: 9,
        season_end_month: 1,
        harvest_period_days: 120,
        yield_kg_per_hectare: 20000
      },
      {
        id: 'CROP_MANDIOCA',
        common_name: 'Mandioca',
        species_id: 'ESP_MANDIOCA',
        season_start_month: 11,
        season_end_month: 6,
        harvest_period_days: 300,
        yield_kg_per_hectare: 15000
      },
      {
        id: 'CROP_INHAME',
        common_name: 'Inhame',
        species_id: 'ESP_INHAME',
        season_start_month: 10,
        season_end_month: 5,
        harvest_period_days: 240,
        yield_kg_per_hectare: 8000
      }
    ];

    return { crops_seeded: insertMissing(CropRepository, SHEET_NAMES.CROPS, crops) };
  }

  function seedCatalogs() {
    return {
      timestamp: DateService.nowIso(),
      results: {
        species: seedSpecies(),
        products: seedProducts(),
        storage_units: seedStorageUnits(),
        crops: seedCrops()
      }
    };
  }

  return { 
    seedCatalogs: seedCatalogs,
    runAll: seedCatalogs, 
    seedSpecies: seedSpecies, 
    seedProducts: seedProducts, 
    seedStorageUnits: seedStorageUnits,
    seedCrops: seedCrops
  };
})();

// apiSeedDataService removido (P05): o endpoint oficial é apiSeedData, em AppsScriptEntryPoints.gs.

function componentContract_SeedDataService() {
  return { 
    file: 'SeedDataService.gs', 
    status: 'active',
    rootOnly: true, 
    persistence: 'Google Sheets via repositories' 
  };
}
