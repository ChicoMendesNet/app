/**
 * @file FormSchemaService.gs
 * @description Descrição dos formulários de cadastro a partir do esquema real das abas.
 * @responsibilities Para cada entidade, lista os campos editáveis com rótulo em pt-BR, tipo de entrada, entidade de
 *   referência (listas de seleção) e opções fixas. A tela monta o formulário só com isso, então tudo que ela envia
 *   existe na aba e é gravado.
 * @integrations SchemaService (colunas), EntityRegistry (entidades válidas), AppClient (gerador de formulário), apiSchema.
 * @data Metadados de campo: { name, label, type, ref?, options?, required?, createOnly? }.
 * @security Nunca expõe colunas sensíveis (senhas) nem as preenchidas pelo servidor (id, datas de controle, dono).
 * @extension Coluna nova no SCHEMA aparece sozinha no formulário; dê um rótulo em LABELS e, se for número, data ou
 *   referência, inclua-a nas listas abaixo.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var FormSchemaService = (function() {

  /** Colunas preenchidas pelo servidor: não aparecem no formulário. */
  var OCULTAS = ['id', 'created_at', 'updated_at', 'deleted_at', 'owner_user_id', 'last_login_at'];

  /** Coluna de referência -> entidade cuja lista vira as opções do campo. */
  var REFERENCIAS = {
    assessment_id: 'visual_assessments', coordinator_member_id: 'members', criterion_id: 'decision_criteria',
    crop_id: 'crops', customer_id: 'customers', group_id: 'groups', harvest_id: 'harvest_records',
    indicator_id: 'visual_indicators', member_id: 'members', observation_id: 'field_observations',
    operator_member_id: 'members', order_id: 'sales_orders', output_product_id: 'products',
    plot_id: 'plots', processing_batch_id: 'processing_batches', product_id: 'products', property_id: 'properties',
    reference_plot_id: 'plots', role_id: 'roles', sample_id: 'soil_samples', scenario_id: 'decision_scenarios',
    source_id: 'literature_sources', species_id: 'species', stock_lot_id: 'stock_lots',
    storage_unit_id: 'storage_units', unit_id: 'processing_units', user_id: 'users', receiver_plot_id: 'plots'
  };

  /** Colunas que o formulário exige (o servidor também valida as regras de negócio). */
  var OBRIGATORIAS = {
    Users: ['username', 'role_id'], Properties: ['name'], Plots: ['property_id', 'name'],
    SoilSamples: ['plot_id', 'sample_date'], ChemicalAnalyses: ['sample_id'], PhysicalAnalyses: ['sample_id'],
    BiologicalAnalyses: ['sample_id'], SoilLayers: ['sample_id'], VisualAssessments: ['plot_id', 'assessment_date'],
    FieldObservations: ['assessment_id', 'indicator_id', 'score'], FireEvents: ['event_date'],
    HarvestRecords: ['plot_id', 'crop_id', 'member_id', 'harvest_date', 'quantity', 'unit'],
    Species: ['common_name'], LiteratureSources: ['title'], ManagementPractices: ['plot_id', 'practice_type'],
    AgroforestrySystems: ['plot_id', 'system_type'], Crops: ['plot_id', 'common_name'], Members: ['full_name']
  };

  var BOOLEANAS = ['active', 'legume', 'controlled', 'must_change_password', 'peer_reviewed', 'temp_control', 'allowed', 'requires_verification', 'low_sodium_soap'];

  var NUMEROS = [
    'latitude', 'longitude', 'quantity', 'density', 'value', 'weight', 'score', 'count', 'year', 'min_stock',
    'temperature_ideal', 'humidity_ideal', 'min_altitude', 'max_altitude', 'ph', 'organic_matter', 'organic_carbon',
    'n', 'p', 'k', 'ca', 'mg', 's', 'al', 'h_al', 'ctc', 'base_saturation', 'al_saturation', 'bulk_density', 'total_porosity',
    'aggregate_stability', 'penetration_resistance', 'cone_index', 'infiltration_rate', 'hydraulic_conductivity',
    'flocculation_index', 'microbial_biomass_c', 'microbial_biomass_n', 'qmic', 'qco2', 'basal_respiration', 'urease',
    'acid_phosphatase', 'arylsulfatase', 'beta_glucosidase', 'fda', 'score_min', 'score_max', 'effect_size',
    'records_found', 'records_selected', 'default_weight', 'numeric_value', 'consistency_ratio', 'input_qty', 'output_qty'
  ];
  var NUMERO_SUFIXO = /(_pct|_cm|_mm|_ha|_kg|_brl|_days|_year|_min|_minutes|_count|_qty|_index|_month|_hectare|_hr|_hours|_l_month|_cover_pct)$/;

  var TEXTO_LONGO = [
    'notes', 'description', 'rationale', 'observation', 'input_desc', 'quality_notes', 'capacity_desc', 'preferences',
    'field_protocol', 'sensitivity_notes', 'inclusion_criteria', 'exclusion_criteria', 'query_string',
    'research_question', 'wind_description', 'fuel_description', 'post_fire_monitoring', 'behavior', 'action',
    'micronutrients_json', 'weights_json', 'scores_json', 'payload_json', 'materials'
  ];

  /** Opções fixas onde o serviço só aceita certos valores. */
  var OPCOES = {
    severity: [['low', 'Baixa'], ['medium', 'Média'], ['high', 'Alta'], ['critical', 'Crítica']],
    direction: [['entrada', 'Entrada'], ['saída', 'Saída']],
    quality_grade: [['A', 'A'], ['B', 'B'], ['C', 'C'], ['rejeito', 'Rejeito']]
  };
  var OPCOES_POR_ABA = {
    HarvestRecords: { unit: [['kg', 'kg'], ['t', 't'], ['saca60', 'Saca de 60 kg'], ['L', 'Litro'], ['dúzia', 'Dúzia'], ['unid', 'Unidade']] }
  };

  var LABELS = {
    name: 'Nome', code: 'Código', description: 'Descrição', notes: 'Observações', status: 'Situação', active: 'Ativo',
    username: 'Usuário', display_name: 'Nome de exibição', email: 'E-mail', role_id: 'Papel',
    must_change_password: 'Trocar a senha no primeiro acesso', role_code: 'Papel', entity: 'Entidade', action: 'Ação',
    allowed: 'Permitido', community: 'Comunidade', coordinator_member_id: 'Coordenador(a)', user_id: 'Usuário',
    group_id: 'Grupo', role_in_group: 'Função no grupo', joined_at: 'Entrada no grupo', full_name: 'Nome completo',
    nickname: 'Apelido', cpf: 'CPF', phone: 'Telefone', property_id: 'Propriedade', dap_caf: 'DAP/CAF',
    join_date: 'Data de entrada', owner_name: 'Responsável', municipality: 'Município', state: 'UF', biome: 'Bioma',
    area_ha: 'Área (ha)', latitude: 'Latitude', longitude: 'Longitude', land_use: 'Uso do solo',
    soil_class: 'Classe de solo', slope_pct: 'Declividade (%)', reference_system: 'Sistema de referência',
    plot_id: 'Talhão', crop_id: 'Cultura', member_id: 'Membro', harvest_date: 'Data da colheita', quantity: 'Quantidade',
    unit: 'Unidade', quality_grade: 'Classificação', moisture_pct: 'Umidade (%)', destination: 'Destino', type: 'Tipo',
    capacity_desc: 'Capacidade', registration_ref: 'Registro', unit_id: 'Unidade de beneficiamento',
    process_type: 'Tipo de processo', input_desc: 'Entrada (descrição)', input_harvest_ids: 'Colheitas de origem',
    input_qty: 'Quantidade de entrada', input_unit: 'Unidade de entrada', output_product_id: 'Produto de saída',
    output_qty: 'Quantidade de saída', output_unit: 'Unidade de saída', yield_pct: 'Rendimento (%)',
    process_date: 'Data do processo', operator_member_id: 'Operador(a)', quality_notes: 'Observações de qualidade',
    category: 'Categoria', species_id: 'Espécie', processing_type: 'Tipo de beneficiamento',
    shelf_life_days: 'Validade (dias)', storage_requirement: 'Armazenamento', certification: 'Certificação',
    base_price_brl: 'Preço base (R$)', min_stock: 'Estoque mínimo', capacity_kg: 'Capacidade (kg)',
    temperature_ideal: 'Temperatura ideal', humidity_ideal: 'Umidade ideal', temp_control: 'Controle de temperatura',
    product_id: 'Produto', storage_unit_id: 'Armazém', processing_batch_id: 'Lote de beneficiamento',
    harvest_id: 'Colheita', entry_date: 'Data de entrada', expiry_date: 'Validade', quality_status: 'Situação de qualidade',
    stock_lot_id: 'Lote de estoque', movement_date: 'Data do movimento', direction: 'Direção', reason: 'Motivo',
    ref_id: 'Referência', contact: 'Contato', address: 'Endereço', customer_id: 'Cliente', order_date: 'Data do pedido',
    delivery_date: 'Data de entrega', channel: 'Canal', total_brl: 'Total (R$)', payment_method: 'Pagamento',
    order_id: 'Pedido', unit_price_brl: 'Preço unitário (R$)', subtotal_brl: 'Subtotal (R$)',
    target_type: 'Tipo de alvo', target_id: 'Alvo', check_date: 'Data da verificação', parameter: 'Parâmetro',
    value: 'Valor', limit_ref: 'Limite de referência', result: 'Resultado', checked_by: 'Verificado por',
    source: 'Fonte', price_brl: 'Preço (R$)', ref_date: 'Data de referência', mon_date: 'Data', method: 'Método',
    observer: 'Observador(a)', observation_id: 'Observação', task_type: 'Tipo de tarefa', planned_date: 'Data prevista',
    done_date: 'Data de conclusão', responsible: 'Responsável', system_type: 'Tipo de sistema', shade_pct: 'Sombra (%)',
    establishment_year: 'Ano de implantação', management_goal: 'Objetivo do manejo', common_name: 'Nome popular',
    scientific_name: 'Nome científico', family: 'Família', origin: 'Origem', economic_use: 'Uso econômico',
    ecological_role: 'Papel ecológico', functional_role: 'Função no SAF', propagation_method: 'Propagação',
    min_altitude: 'Altitude mínima', max_altitude: 'Altitude máxima', preferences: 'Preferências',
    legume: 'Leguminosa', flammability_class: 'Inflamabilidade', cultivar: 'Cultivar', planting_year: 'Ano de plantio',
    density: 'Densidade', season_start_month: 'Mês de início da safra', season_end_month: 'Mês de fim da safra',
    harvest_period_days: 'Período de colheita (dias)', yield_kg_per_hectare: 'Produtividade (kg/ha)',
    sample_date: 'Data da coleta', collector: 'Coletor(a)', horizon: 'Horizonte', depth_from_cm: 'Profundidade inicial (cm)',
    depth_to_cm: 'Profundidade final (cm)', sample_code: 'Código da amostra', laboratory: 'Laboratório',
    sample_id: 'Amostra', texture_class: 'Classe textural', colour: 'Cor', moisture: 'Umidade', ph: 'pH',
    organic_matter: 'Matéria orgânica (%)', organic_carbon: 'Carbono orgânico', n: 'Nitrogênio', p: 'Fósforo (mg/dm³)',
    k: 'Potássio (mg/dm³)', ca: 'Cálcio (cmolc/dm³)', mg: 'Magnésio (cmolc/dm³)', s: 'Enxofre', al: 'Alumínio (cmolc/dm³)',
    ctc: 'CTC (cmolc/dm³)', base_saturation: 'Saturação por bases V (%)', al_saturation: 'Saturação por alumínio (%)',
    micronutrients_json: 'Micronutrientes (JSON)', unit_system: 'Sistema de unidades', clay_pct: 'Argila (%)',
    silt_pct: 'Silte (%)', sand_pct: 'Areia (%)', bulk_density: 'Densidade do solo', total_porosity: 'Porosidade total',
    aggregate_stability: 'Estabilidade de agregados', penetration_resistance: 'Resistência à penetração',
    cone_index: 'Índice de cone', infiltration_rate: 'Taxa de infiltração', hydraulic_conductivity: 'Condutividade hidráulica',
    ada_pct: 'Argila dispersa em água (%)', flocculation_index: 'Índice de floculação', dmg_mm: 'DMG (mm)', dmp_mm: 'DMP (mm)',
    microbial_biomass_c: 'Carbono da biomassa microbiana', microbial_biomass_n: 'Nitrogênio da biomassa microbiana',
    qmic: 'Quociente microbiano', qco2: 'Quociente metabólico', basal_respiration: 'Respiração basal', urease: 'Urease',
    acid_phosphatase: 'Fosfatase ácida', arylsulfatase: 'Arilsulfatase', beta_glucosidase: 'Beta-glicosidase', fda: 'FDA',
    macrofauna_count: 'Macrofauna (contagem)', oligochaeta_count: 'Minhocas (contagem)', domain: 'Domínio',
    score_min: 'Nota mínima', score_max: 'Nota máxima', weight: 'Peso', field_protocol: 'Como avaliar no campo',
    sensitivity_notes: 'Sensibilidade', assessment_date: 'Data da avaliação', reference_plot_id: 'Talhão de referência',
    visual_index: 'IQV', relative_index: 'IQV relativo', assessment_id: 'Avaliação', indicator_id: 'Indicador',
    score: 'Nota (0 a 2)', observation: 'Observação', photo_url: 'Foto (link)', depth_cm: 'Profundidade (cm)',
    practice_type: 'Prática', start_date: 'Início', end_date: 'Fim', intensity: 'Intensidade', materials: 'Materiais',
    cover_type: 'Tipo de cobertura', revolvement: 'Revolvimento', event_date: 'Data do evento', event_type: 'Tipo de evento',
    controlled: 'Queima controlada', authorization_ref: 'Autorização', severity: 'Severidade', duration_min: 'Duração (min)',
    cause: 'Causa', wind_description: 'Vento', fuel_description: 'Combustível', post_fire_monitoring: 'Monitoramento pós-fogo',
    response_time_minutes: 'Tempo de resposta (min)', species_name: 'Espécie', species_category: 'Grupo',
    count: 'Quantidade', behavior: 'Comportamento', date_time: 'Data e hora', time_of_day: 'Período do dia',
    title: 'Título', authors: 'Autores', year: 'Ano', source_type: 'Tipo de fonte', journal_or_institution: 'Periódico ou instituição',
    doi_or_url: 'DOI ou link', region: 'Região', keywords: 'Palavras-chave', peer_reviewed: 'Revisado por pares',
    full_text: 'Texto completo (link)', research_question: 'Pergunta de pesquisa', database_name: 'Base de dados',
    query_string: 'Expressão de busca', search_date: 'Data da busca', inclusion_criteria: 'Critérios de inclusão',
    exclusion_criteria: 'Critérios de exclusão', records_found: 'Registros encontrados', records_selected: 'Registros selecionados',
    source_id: 'Fonte', system_a: 'Sistema A', system_b: 'Sistema B', indicator: 'Indicador', layer: 'Camada',
    result_direction: 'Direção do resultado', effect_size: 'Tamanho de efeito', priority: 'Prioridade', rationale: 'Justificativa',
    deadline: 'Prazo', created_by: 'Criado por', goal: 'Objetivo', scenario_id: 'Cenário', direction_criterion: 'Direção',
    default_weight: 'Peso padrão', criterion_id: 'Critério', criterion_a: 'Critério A', criterion_b: 'Critério B',
    alternative_a: 'Alternativa A', alternative_b: 'Alternativa B', linguistic_value: 'Julgamento (texto)',
    numeric_value: 'Julgamento (número)', expert_id: 'Especialista', key: 'Chave',
    // Módulo Cerrado em Pé (aprimorar.md)
    area_type: 'Tipo de área', phytophysiognomy: 'Fitofisionomia', legal_status: 'Situação legal',
    car_ref: 'CAR (referência)', uc_ref: 'Unidade de Conservação', sem_intervencao_desde: 'Sem intervenção desde',
    baseline_date: 'Data da base', baseline_cover_pct: 'Cobertura inicial (%)', geo_status: 'Situação geográfica',
    geo_issues_json: 'Problemas geográficos (JSON)', cleared_by: 'Liberado por', cleared_at: 'Liberado em',
    clear_reason: 'Justificativa da liberação', polygon_geojson: 'Polígono (GeoJSON)'
  };

  function rotulo_(coluna) {
    if (LABELS[coluna]) return LABELS[coluna];
    var texto = coluna.replace(/_/g, ' ');
    return texto.charAt(0).toUpperCase() + texto.slice(1);
  }

  function tipo_(coluna) {
    if (REFERENCIAS[coluna]) return 'reference';
    if (BOOLEANAS.indexOf(coluna) !== -1) return 'boolean';
    if (coluna === 'date_time') return 'datetime';
    if (/_date$|^deadline$|_at$/.test(coluna)) return 'date';
    if (NUMEROS.indexOf(coluna) !== -1 || NUMERO_SUFIXO.test(coluna)) return 'number';
    if (TEXTO_LONGO.indexOf(coluna) !== -1 || /_json$/.test(coluna)) return 'textarea';
    if (coluna === 'email') return 'email';
    if (/_url$|^doi_or_url$|^full_text$/.test(coluna)) return 'url';
    return 'text';
  }

  /**
   * Campos do formulário da entidade, na ordem das colunas da aba.
   * @param {string} entity
   * @returns {Array<{name,label,type,ref?,options?,required?,createOnly?}>}
   */
  function fieldsFor(entity) {
    var aba = SchemaService.sheetForEntity(entity);
    var obrigatorias = OBRIGATORIAS[aba] || [];
    var opcoesDaAba = OPCOES_POR_ABA[aba] || {};
    var campos = SchemaService.publicColumns(aba)
      .filter(function(coluna) { return OCULTAS.indexOf(coluna) === -1; })
      .map(function(coluna) {
        var campo = { name: coluna, label: rotulo_(coluna), type: tipo_(coluna) };
        if (campo.type === 'reference') campo.ref = REFERENCIAS[coluna];
        var opcoes = opcoesDaAba[coluna] || OPCOES[coluna];
        if (opcoes) {
          campo.type = 'select';
          campo.options = opcoes.map(function(o) { return { value: o[0], label: o[1] }; });
        }
        if (obrigatorias.indexOf(coluna) !== -1) campo.required = true;
        return campo;
      });
    // Usuário: a senha não é coluna pública; o formulário pede a senha inicial só na criação.
    if (aba === 'Users') {
      campos.splice(1, 0, { name: 'password', label: 'Senha inicial', type: 'password', required: true, createOnly: true });
    }
    return campos;
  }

  /** Colunas da aba que são numéricas para o formulário (mesma classificação de tipo_). */
  function numericColumns(aba) {
    return SchemaService.headers(aba).filter(function(coluna) { return tipo_(coluna) === 'number'; });
  }

  /** Colunas da aba que são datas para o formulário (mesma classificação de tipo_). */
  function dateColumns(aba) {
    return SchemaService.headers(aba).filter(function(coluna) { return tipo_(coluna) === 'date'; });
  }

  return {
    fieldsFor: fieldsFor,
    numericColumns: numericColumns,
    dateColumns: dateColumns,
    REFERENCIAS: REFERENCIAS,
    LABELS: LABELS
  };
})();

function componentContract_FormSchemaService() {
  return {
    file: 'FormSchemaService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'none'
  };
}
