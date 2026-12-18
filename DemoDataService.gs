/**
 * @file DemoDataService.gs
 * @description Semeia e remove os dados SINTÉTICOS de demonstração da planilha do projeto (ids DEMO_...).
 * @responsibilities popular(), limpar(), resumo(). Transforma DEMO_DATASET (DemoDataSet.gs) em linhas das abas do esquema.
 * @integrations DemoDataSet, SpreadsheetGateway, SchemaService.
 * @data Grupo, 25 propriedades, 200 talhões com amostra de solo, análises química e física, avaliação visual, indicadores de
 *   campo, três práticas de manejo e um evento de fogo por talhão. Tudo sintético, com a marca no campo de observações.
 * @security Só mexe em linhas com id DEMO_...: dado real (qualquer outro id) nunca é lido para apagar nem alterado.
 *   Quem semeia é o administrador, pelo editor do Apps Script ou por endpoint de ADMIN (ver SchemaService.gs).
 * @extension Para outro conjunto de demonstração, regere DemoDataSet.gs (python notebook.py gerar-demo).
 *
 * O conjunto é o MESMO CSV sintético dos exemplos do Python (tools/exemplos/dados_cerrado_ne_goias_SINTETICO.csv). A base
 * analítica que o notebook.py monta a partir da planilha semeada reproduz esse CSV (testado em test_planilha_demo.py).
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var DemoDataService = (function() {

  var PREFIXO = 'DEMO_';
  var AVISO = 'DADO SINTÉTICO DE DEMONSTRAÇÃO: não é medição do Cerrado.';
  var N_PROPRIEDADES = 25;
  /** Dois grupos fictícios: cada um vê só as próprias propriedades (testa o escopo por grupo). */
  var GRUPOS = [
    { id: PREFIXO + 'G_A', letra: 'A', name: 'Grupo de demonstração A', community: 'Comunidade fictícia A (SINTÉTICA)' },
    { id: PREFIXO + 'G_B', letra: 'B', name: 'Grupo de demonstração B', community: 'Comunidade fictícia B (SINTÉTICA)' }
  ];
  /**
   * Usuários de demonstração: um técnico que atende os dois grupos e um produtor por grupo.
   * As senhas NÃO ficam no código: vêm da propriedade do script DEMO_SENHA (se definida) ou são geradas
   * na hora e devolvidas só ao editor do Apps Script. Todos entram com troca de senha obrigatória.
   */
  var USUARIOS = [
    { id: PREFIXO + 'U_TECNICO', username: 'tecnico_demo', papel: 'TECNICO', nome: 'Técnico de demonstração', grupos: ['A', 'B'] },
    { id: PREFIXO + 'U_PRODUTOR_A', username: 'produtor_demo_a', papel: 'PRODUTOR', nome: 'Produtor de demonstração A', grupos: ['A'] },
    { id: PREFIXO + 'U_PRODUTOR_B', username: 'produtor_demo_b', papel: 'PRODUTOR', nome: 'Produtor de demonstração B', grupos: ['B'] }
  ];
  var PROPRIEDADE_SENHA = 'DEMO_SENHA';

  /** Grupo da propriedade k (1 a 25): ímpares no A, pares no B. */
  function grupoDaPropriedade_(k) { return k % 2 === 1 ? GRUPOS[0].id : GRUPOS[1].id; }
  /** Produtor de demonstração de cada grupo: é o dono dos registros de campo daquele grupo. */
  function produtorDoGrupo_(grupoId) { return grupoId === GRUPOS[0].id ? PREFIXO + 'U_PRODUTOR_A' : PREFIXO + 'U_PRODUTOR_B'; }
  /** Ordem de gravação (pais antes dos filhos). A remoção usa a ordem inversa. */
  var TABELAS = ['Groups', 'Users', 'UserGroups', 'Members', 'Properties', 'Plots', 'AgroforestrySystems', 'SoilSamples',
    'ChemicalAnalyses', 'PhysicalAnalyses', 'VisualIndicators', 'VisualAssessments', 'FieldObservations', 'ManagementPractices',
    'FireEvents', 'LiteratureSources', 'DecisionScenarios', 'DecisionCriteria', 'DecisionAlternatives', 'DecisionJudgments',
    'DecisionResults', 'Recommendations', 'Settings', 'AuditLogs', 'AppEvents'];
  /** Indicadores de campo (0 a 100) que o notebook lê de FieldObservations: código -> coluna do conjunto de dados. */
  var INDICADORES = [
    { code: 'DIVERSIDADE_ESTRATOS', name: 'Diversidade de estratos', domain: 'ecologico', coluna: 'Diversidade_Estratos' },
    { code: 'TOLERANCIA_SECA', name: 'Tolerância à seca', domain: 'ecologico', coluna: 'Tolerancia_Seca' },
    { code: 'ESTABILIDADE_PRODUTIVA', name: 'Estabilidade produtiva', domain: 'produtivo', coluna: 'Estabilidade_Produtiva' },
    { code: 'BIOAS', name: 'Índice BioAS (bioindicadores do solo)', domain: 'biologico', coluna: 'Bioindicadores_BioAS' }
  ];
  /** Práticas de manejo: tipo gravado -> coluna do conjunto de dados (intensidade 0 a 100). */
  var PRATICAS = [
    { tipo: 'cobertura_morta', sufixo: 'C', coluna: 'Cobertura_Morta' },
    { tipo: 'adubacao_verde', sufixo: 'A', coluna: 'Adubacao_Verde' },
    { tipo: 'poda_estratificacao', sufixo: 'P', coluna: 'Podas_Estratificacao' }
  ];

  function pad_(n, largura) {
    var s = String(n);
    while (s.length < largura) s = '0' + s;
    return s;
  }

  /** Posição de cada coluna do conjunto de dados, para ler cada linha pelo nome. */
  function indices_() {
    var idx = {};
    DEMO_DATASET.colunas.forEach(function(nome, i) { idx[nome] = i; });
    return idx;
  }

  /** AAAA-MM-DD menos N dias (em UTC, sem depender do fuso do script). */
  function diasAntes_(referenciaIso, dias) {
    var base = Date.parse(referenciaIso + 'T00:00:00Z');
    return new Date(base - Math.round(dias) * 86400000).toISOString().slice(0, 10);
  }

  function num_(v) { return v === null || v === undefined ? '' : v; }

  /** Linhas de cada aba, prontas para o SpreadsheetGateway. */
  /**
   * Linhas de cada aba, prontas para o SpreadsheetGateway.
   * @param {Object} papeis  código do papel -> id da linha de Roles
   * @param {Function} credencial  usuário -> campos de senha (AuthService.credentialFields)
   */
  function construir_(papeis, credencial) {
    var ref = DEMO_DATASET.referencia;
    var ix = indices_();
    var t = {};
    TABELAS.forEach(function(nome) { t[nome] = []; });

    GRUPOS.forEach(function(g) {
      t['Groups'].push({ id: g.id, name: g.name, community: g.community, description: AVISO, active: true });
    });
    USUARIOS.forEach(function(u) {
      t['Users'].push(Object.assign({ id: u.id, username: u.username, display_name: u.nome, email: '', role_id: papeis[u.papel],
        active: true, must_change_password: true, last_login_at: '' }, credencial(u)));
      u.grupos.forEach(function(letra) {
        var g = GRUPOS.filter(function(x) { return x.letra === letra; })[0];
        t['UserGroups'].push({ id: PREFIXO + 'UG_' + u.id.slice(PREFIXO.length + 2) + '_' + letra, user_id: u.id, group_id: g.id,
          role_in_group: u.papel, joined_at: ref, active: true });
      });
      if (u.papel === 'PRODUTOR') {
        var gp = GRUPOS.filter(function(x) { return x.letra === u.grupos[0]; })[0];
        t['Members'].push({ id: PREFIXO + 'MB_' + gp.letra, user_id: u.id, full_name: u.nome, nickname: '', phone: '', group_id: gp.id,
          property_id: PREFIXO + 'PR_' + pad_(gp.letra === 'A' ? 1 : 2, 2), join_date: ref, status: 'ativo', active: true });
      }
    });
    for (var p = 1; p <= N_PROPRIEDADES; p++) {
      t['Properties'].push({ id: PREFIXO + 'PR_' + pad_(p, 2), name: 'Propriedade de demonstração ' + pad_(p, 2), owner_name: 'Produtor fictício ' + pad_(p, 2),
        municipality: 'Planaltina', state: 'DF', biome: 'Cerrado', notes: AVISO, group_id: grupoDaPropriedade_(p) });
    }
    INDICADORES.forEach(function(ind) {
      t['VisualIndicators'].push({ id: PREFIXO + 'IND_' + ind.code, code: ind.code, name: ind.name, domain: ind.domain,
        description: 'Indicador de campo de 0 a 100 usado nas análises (demonstração).', score_min: 0, score_max: 100, weight: 1, active: true,
        sensitivity_notes: AVISO });
    });

    DEMO_DATASET.linhas.forEach(function(l, i) {
      var n = pad_(i + 1, 3);
      var plotId = PREFIXO + 'PL_' + n;
      var sampleId = PREFIXO + 'S_' + n;
      var avalId = PREFIXO + 'AV_' + n;
      var k = (i % N_PROPRIEDADES) + 1;
      var propId = PREFIXO + 'PR_' + pad_(k, 2);
      var grupo = grupoDaPropriedade_(k);
      var dono = produtorDoGrupo_(grupo);
      var v = function(coluna) { return l[ix[coluna]]; };

      t['Plots'].push({ id: plotId, property_id: propId, name: 'Parcela de demonstração ' + n, land_use: v('uso_solo'), active: true, group_id: grupo });
      t['SoilSamples'].push({ id: sampleId, plot_id: plotId, sample_date: ref, collector: 'demonstração', depth_from_cm: 0, depth_to_cm: 20,
        sample_code: v('id_amostra'), laboratory: 'sintético', notes: AVISO + ' Camada 0 a 20 cm assumida.', group_id: grupo });
      t['ChemicalAnalyses'].push({ id: PREFIXO + 'QUI_' + n, sample_id: sampleId, ph: num_(v('pH_H2O')),
        organic_matter: v('Materia_Organica') === null ? '' : Math.round(v('Materia_Organica') * 100) / 1000,   // g/dm³ -> % (1 % = 10 g/dm³)
        p: num_(v('P_Mehlich_mg_dm3')), k: num_(v('K_mg_dm3')), ca: num_(v('Ca_cmolc_dm3')), mg: num_(v('Mg_cmolc_dm3')),
        al: num_(v('Al_cmolc_dm3')), base_saturation: num_(v('Saturacao_Bases_V')), method: 'Mehlich-1',
        unit_system: 'cmolc/dm³ e mg/dm³ (sintético)' });
      t['PhysicalAnalyses'].push({ id: PREFIXO + 'FIS_' + n, sample_id: sampleId, clay_pct: num_(v('Argila_pct')), silt_pct: num_(v('Silte_pct')),
        sand_pct: num_(v('Areia_pct')), bulk_density: num_(v('Densidade_solo_g_cm3')), infiltration_rate: num_(v('Infiltracao_mm_h')) });
      t['VisualAssessments'].push({ id: avalId, plot_id: plotId, owner_user_id: dono, assessment_date: ref, method: 'Protocolo visual (demonstração sintética)',
        visual_index: num_(v('Score_Visual_IQV')), observer: 'demonstração', notes: AVISO });
      INDICADORES.forEach(function(ind, ind_k) {
        if (v(ind.coluna) === null) return;
        t['FieldObservations'].push({ id: PREFIXO + 'OBS_' + n + '_' + (ind_k + 1), owner_user_id: dono, assessment_id: avalId, indicator_id: PREFIXO + 'IND_' + ind.code,
          score: v(ind.coluna), observation: AVISO });
      });
      PRATICAS.forEach(function(pr) {
        if (v(pr.coluna) === null) return;
        t['ManagementPractices'].push({ id: PREFIXO + 'MP_' + n + '_' + pr.sufixo, plot_id: plotId, owner_user_id: dono, practice_type: pr.tipo, start_date: '2026-01-01',
          intensity: v(pr.coluna), status: 'ativa', notes: AVISO });
      });
      if (v('uso_solo') === 'SAF_implantado') {
        t['AgroforestrySystems'].push({ id: PREFIXO + 'SAF_' + n, plot_id: plotId, system_type: 'SAF implantado (sintético)',
          shade_pct: 40 + (i % 4) * 10, establishment_year: 2026 - (3 + (i % 8)),
          management_goal: 'Renda e recuperação do solo (demonstração)', status: 'ativo', group_id: grupo });
      }
      if (v('Materia_Organica') !== null && v('Materia_Organica') < 15) {
        t['Recommendations'].push({ id: PREFIXO + 'REC_' + n, plot_id: plotId, assessment_id: avalId, priority: 'alta', category: 'solo',
          action: 'Aumentar cobertura morta e matéria orgânica (demonstração)',
          rationale: 'Matéria orgânica abaixo de 15 g/dm³ (dado sintético). ' + AVISO, deadline: '2026-12-31', status: 'pendente',
          created_by: 'demonstração' });
      }
      if (v('Anos_sem_fogo') !== null) {
        t['FireEvents'].push({ id: PREFIXO + 'FE_' + n, plot_id: plotId, owner_user_id: dono, event_date: diasAntes_(ref, v('Anos_sem_fogo') * 365.25),
          event_type: 'queimada (sintética)', notes: AVISO + ' Data calculada para representar o tempo sem fogo da amostra.', property_id: propId });
      }
    });

    // Decisão multicritério (AHP) de demonstração: um cenário, três critérios, três alternativas e julgamentos pareados
    // consistentes (CR = 0). O resultado é calculado aqui, a partir das matrizes, e marcado como sintético.
    var matrizJulgamentos = [[1, 3, 2], [1 / 3, 1, 2 / 3], [1 / 2, 3 / 2, 1]];
    var ALT = [{ id: PREFIXO + 'ALT_CROTALARIA', name: 'Crotalária (demonstração)' },
      { id: PREFIXO + 'ALT_GUANDU', name: 'Feijão-guandu (demonstração)' },
      { id: PREFIXO + 'ALT_MUCUNA', name: 'Mucuna-preta (demonstração)' }];
    var CRIT = [{ id: PREFIXO + 'CRI_CUSTO', code: 'CUSTO', name: 'Custo da semente', peso: 0.3, direction: 'minimizar', domain: 'economico' },
      { id: PREFIXO + 'CRI_CRESCIMENTO', code: 'CRESCIMENTO', name: 'Crescimento', peso: 0.4, direction: 'maximizar', domain: 'produtivo' },
      { id: PREFIXO + 'CRI_SECA', code: 'SECA', name: 'Tolerância à seca', peso: 0.3, direction: 'maximizar', domain: 'ecologico' }];
    var CEN = PREFIXO + 'CEN_1';
    var medias = matrizJulgamentos.map(function(linha) { return Math.pow(linha.reduce(function(a, b) { return a * b; }, 1), 1 / matrizJulgamentos.length); });
    var somaMedias = medias.reduce(function(a, b) { return a + b; }, 0);
    var locais = medias.map(function(m) { return m / somaMedias; });

    t['DecisionScenarios'].push({ id: CEN, goal: 'Escolher a leguminosa para adubação verde (DEMONSTRAÇÃO)', description: AVISO,
      status: 'ativo', created_at: ref, updated_at: ref });
    CRIT.forEach(function(c) {
      t['DecisionCriteria'].push({ id: c.id, scenario_id: CEN, code: c.code, name: c.name, domain: c.domain, direction: c.direction,
        description: AVISO, default_weight: c.peso, active: true, created_at: ref });
    });
    ALT.forEach(function(a) {
      t['DecisionAlternatives'].push({ id: a.id, scenario_id: CEN, name: a.name, description: AVISO, status: 'ativa', created_at: ref });
    });
    CRIT.forEach(function(c) {
      for (var i = 0; i < ALT.length; i++) {
        for (var j = i + 1; j < ALT.length; j++) {
          t['DecisionJudgments'].push({ id: PREFIXO + 'JUL_' + c.code + '_' + (i + 1) + (j + 1), scenario_id: CEN, criterion_id: c.id,
            alternative_a: ALT[i].id, alternative_b: ALT[j].id, numeric_value: matrizJulgamentos[i][j], linguistic_value: '',
            expert_id: PREFIXO + 'ESPECIALISTA', created_at: ref });
        }
      }
    });
    var ranking = ALT.map(function(a, k) { return { alternative_id: a.id, name: a.name, score: Math.round(locais[k] * 1e6) / 1e6 }; })
      .sort(function(a, b) { return b.score - a.score; });
    var pesosPorNome = {};
    CRIT.forEach(function(c) { pesosPorNome[c.name] = c.peso; });
    t['DecisionResults'].push({ id: PREFIXO + 'RES_1', scenario_id: CEN, method: 'AHP', weights_json: JSON.stringify(pesosPorNome),
      scores_json: JSON.stringify(ranking), consistency_ratio: 0, recommendation: ranking[0].name + ' (demonstração)', created_at: ref,
      origem_dados: 'sintetico', proveniencia_json: JSON.stringify({ arquivo_dados: 'DEMO_DATASET', sintetico: true, gerado_em_utc: ref + 'T00:00:00+00:00' }) });

    // Referências de demonstração: títulos fictícios e marcados. Nenhuma citação real é inventada aqui.
    [1, 2, 3].forEach(function(k) {
      t['LiteratureSources'].push({ id: PREFIXO + 'LIT_' + k, title: 'Referência de demonstração ' + k + ' (sintética, não citar)',
        authors: 'Autoria fictícia', year: 2026, source_type: 'demonstração', journal_or_institution: 'Dado sintético', doi_or_url: '',
        region: 'Cerrado (fictício)', keywords: 'demonstração', peer_reviewed: false, full_text: false, notes: AVISO });
    });

    // Registros de sistema da demonstração: uma auditoria e um evento, para as abas de log não ficarem vazias.
    t['AuditLogs'].push({ id: PREFIXO + 'AUD_1', user_id: '', action: 'SEMEADURA_DEMONSTRACAO', entity: 'Settings', entity_id: 'DEMO',
      payload_json: JSON.stringify({ aviso: AVISO }), created_at: ref + 'T00:00:00.000Z' });
    t['AppEvents'].push({ id: PREFIXO + 'EVT_1', event_type: 'SEMEADURA_DEMONSTRACAO', payload_json: JSON.stringify({ aviso: AVISO }),
      created_at: ref + 'T00:00:00.000Z', status: 'ok' });

    t['Settings'].push({ id: PREFIXO + 'SET_REFERENCIA', key: 'DEMO_REFERENCIA', value: ref,
      description: 'Data de referência dos dados sintéticos de demonstração (base do tempo sem fogo).', active: true });
    t['Settings'].push({ id: PREFIXO + 'SET_AVISO', key: 'DEMO_AVISO', value: AVISO,
      description: 'Os registros com id DEMO_ são sintéticos e podem ser removidos com limparDadosDemonstracao().', active: true });
    return t;
  }

  function ehDemo_(registro) { return String(registro.id || '').indexOf(PREFIXO) === 0; }

  /**
   * Grava o que ainda não existe, uma aba por vez e em lote. Idempotente: rodar de novo completa o que faltou e não duplica.
   * Devolve { tabela: { inseridos, ja_existiam } }.
   */
  function popular() {
    // Papéis e permissões precisam existir para os usuários de demonstração conseguirem entrar.
    SetupService.seedRoles();
    SetupService.seedRolePermissions();
    var papeis = {};
    ['TECNICO', 'PRODUTOR'].forEach(function(codigo) { papeis[codigo] = RoleRepository.list({ code: codigo })[0].id; });

    // Uma senha por usuário. Definida em DEMO_SENHA, ela vale para todos; senão cada usuário recebe uma gerada.
    var definida = String(PropertiesService.getScriptProperties().getProperty(PROPRIEDADE_SENHA) || '');
    if (definida) PasswordService.validate(definida);
    var geradas = {};
    var credenciais = {};
    USUARIOS.forEach(function(u) {
      credenciais[u.id] = definida ? { senha: definida, gerada: false }
        : { senha: 'Demo-' + Utilities.getUuid().replace(/-/g, '').slice(0, 16), gerada: true };
    });
    var linhas = construir_(papeis, function(u) { return AuthService.credentialFields(credenciais[u.id].senha); });

    var saida = {};
    TABELAS.forEach(function(nome) {
      var existentes = {};
      SpreadsheetGateway.list(nome, {}).forEach(function(r) { if (ehDemo_(r)) existentes[r.id] = true; });
      var novas = linhas[nome].filter(function(r) { return !existentes[r.id]; });
      SpreadsheetGateway.insertMany(nome, novas);
      if (nome === 'Users') novas.forEach(function(r) { if (credenciais[r.id] && credenciais[r.id].gerada) geradas[r.username] = credenciais[r.id].senha; });
      saida[nome] = { inseridos: novas.length, ja_existiam: linhas[nome].length - novas.length };
    });
    return {
      dados: saida,
      usuarios: USUARIOS.map(function(u) { return { usuario: u.username, papel: u.papel, grupos: u.grupos.map(function(l) { return 'Grupo ' + l; }) }; }),
      // só as senhas GERADAS nesta execução (e só para usuários criados agora); o chamador decide o que mostrar
      senhas_geradas: geradas,
      senha_definida: !!definida
    };
  }

  /** Remove só as linhas DEMO_. Devolve { tabela: removidas }. */
  function limpar() {
    var saida = {};
    TABELAS.slice().reverse().forEach(function(nome) {
      saida[nome] = SpreadsheetGateway.purgeWhere(nome, ehDemo_);
    });
    return saida;
  }

  /** Contagem por aba: linhas de demonstração e linhas reais (as que não são DEMO_). */
  function resumo() {
    var saida = {};
    Object.keys(SCHEMA).forEach(function(nome) {
      var registros = SpreadsheetGateway.hasSheet(nome) ? SpreadsheetGateway.list(nome, {}) : [];
      var demo = registros.filter(ehDemo_).length;
      saida[nome] = { demonstracao: demo, reais: registros.length - demo };
    });
    return saida;
  }

  return { popular: popular, limpar: limpar, resumo: resumo, TABELAS: TABELAS, PREFIXO: PREFIXO, AVISO: AVISO, USUARIOS: USUARIOS, GRUPOS: GRUPOS };
})();

function componentContract_DemoDataService() {
  return {
    file: 'DemoDataService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
