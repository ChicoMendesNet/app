/**
 * @file AppConfig.gs
 * @description Configuração central, nomes de propriedades e parâmetros de negócio.
 * @responsibilities Define modo de autenticação, TTL de sessão, limites de paginação, idioma, pesos e custo de hash de senha.
 * @integrations EnvironmentService, SchemaService, SpreadsheetGateway, PasswordService, FertilityIndexService, UI.
 * @data APP_CONFIG, nomes de propriedades e pesos por domínio.
 * @security Não contém credenciais; valores operacionais podem ser substituídos por Script Properties.
 * @extension Adicionar feature flags e preferências por projeto.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var APP_CONFIG = {
  NAME: 'ChicoMendesNet — Gestão Comunitária Agroflorestal',
  SHORT_NAME: 'ChicoMendesNet',
  VERSION: '0.3.0-comunitario',
  ENVIRONMENT: 'piloto',
  LOCALE: 'pt-BR',
  AUTH_MODE: 'PLAINTEXT_SHEET',
  AUTH_MODES: ['PLAINTEXT_SHEET', 'SHEET_HASH'],
  SESSION_TTL_SECONDS: 3600,
  // D-28: idade máxima da sessão, mesmo com uso contínuo; e intervalo para reconferir o usuário na planilha.
  SESSION_MAX_SECONDS: 43200,
  SESSION_REVALIDATE_SECONDS: 60,
  // Iterações do hash de senha. Calibrar no ambiente real para ~200–300 ms por verificação (ver docs/DEPLOY.md).
  PASSWORD_ITERATIONS: 10000,
  MAX_PAGE_SIZE: 200,
  LIST_PAGE_SIZE: 25, // listas carregam sob demanda de 25 em 25 (AppClient.html: LIST_PAGE_SIZE)
  RATE_LIMIT: { LOGIN_PER_USER: 5, LOGIN_PER_USER_WINDOW_S: 900, LOGIN_GLOBAL: 50, LOGIN_GLOBAL_WINDOW_S: 300 },
  VISUAL_SCORE_MIN: 0,
  VISUAL_SCORE_MAX: 2,
  // Pesos operacionais do IQS (escolha metodológica da equipe, parametrizável). Físico e biológico ainda sem
  // referência validada: pesam 0 e não entram na nota. Deve bater com SoilQualityIndexService.DEFAULT_WEIGHTS.
  DEFAULT_DOMAIN_WEIGHTS: { chemical: 0.5, physical: 0, biological: 0, visual: 0.5 },
  /** Planilha central do projeto (Google Sheets). definirPlanilhaProjeto() grava este id em SPREADSHEETS_ID. */
  /** Pasta do Google Drive onde o notebook.py grava os PNGs; a galeria da tela inicial lê desta pasta. */
  GALERIA_PASTA_ID: '1Sijk7hjE1yJEKm_zszvA8kDzkJTw2hd5',
  PLANILHA_PROJETO_ID: '1ge8fHg-kBzTSpvxSG7DheE8yG26O_1aRHAW-qH8Xt7c',
  /**
   * Moeda social HR (novo_modulo.md §0.3.7). Valores de partida, a assembleia confirma ou muda: na aba Settings,
   * a chave MS_<NOME> (ex.: MS_LIMITE_DEBITO_PADRAO_HR) vale mais que este padrão (CurrencyConfigService).
   */
  MOEDA: {
    LIMITE_DEBITO_PADRAO_HR: 20,
    LIMITE_FUNDO_COMUM_HR: 100,
    TETO_BONUS_PCT: 100,
    PRAZO_PROPOSTA_DIAS: 14,
    PRAZO_CONTESTACAO_DIAS: 30,
    INTERVALO_ROTACAO_DIAS: 90,
    QUORUM_PCT: 25,
    DIAS_CONTA_PARADA: 90,
    ALERTA_LIMITE_PCT: 80,
    GRUPO_ASSEMBLEIA: ''
  },
  /**
   * Módulo Cerrado em Pé (aprimorar.md §0.10). Valores de partida, a assembleia confirma ou muda: na aba Settings,
   * a chave CP_<NOME> (ex.: CP_LIMITES_GEO) vale mais que este padrão (CerradoConfigService).
   */
  CERRADO: {
    LIMITES_GEO: { lat_min: -16.10, lat_max: -15.45, lon_min: -48.35, lon_max: -47.25 },
    RAIO_PROPRIEDADE_KM: 5,
    TOLERANCIA_AREA_PCT: 10,
    RESERVA_PERMANENCIA_PCT: 15,
    TETO_FAMILIA_CENTAVOS: null,
    PRAZO_VERIFICACAO_DIAS: 60,
    PERIODO: 'anual',
    TOLERANCIA_COBERTURA_PP: 5,
    RAIO_ALERTA_KM: 1,
    DIAS_SEM_VERIFICACAO_PENDENCIA: 180,
    // Janela de risco de fogo (meses 1-12, inclusive). Dentro dela, gleba sem verificação desde o início da janela vira
    // pendência "visita da seca": com uma visita só no fim das chuvas, o limiar de 180 dias estoura no pico do fogo.
    // null desliga a regra.
    VISITA_SECA: { mes_inicio: 8, mes_fim: 10 },
    TOLERANCIA_AREA_MANTIDA_PCT: 5,
    ALERTA_THRESHOLD_VISITA_HA: 0.5,
    ESPECIES_TOMBADAS: ['copaiba', 'sucupira-branca', 'pequi', 'buriti', 'baru', 'ipe', 'jacaranda', 'peroba'],
    INTERVALO_MIN_INVENTARIO_DIAS: 300,
    INCERTEZA_SOC_PCT: 30,
    PRAZO_CONTESTACAO_DIAS: 30,
    QUORUM_PCT: 25
  },
  PROPERTY_KEYS: {
    SPREADSHEETS_ID: 'SPREADSHEETS_ID',
    AUTH_MODE: 'AUTH_MODE',
    SESSION_TTL_SECONDS: 'SESSION_TTL_SECONDS',
    SESSION_MAX_SECONDS: 'SESSION_MAX_SECONDS',
    SESSION_REVALIDATE_SECONDS: 'SESSION_REVALIDATE_SECONDS',
    STRICT_SCHEMA: 'STRICT_SCHEMA',
    BOOTSTRAP_ADMIN_USERNAME: 'BOOTSTRAP_ADMIN_USERNAME',
    BOOTSTRAP_ADMIN_PASSWORD: 'BOOTSTRAP_ADMIN_PASSWORD',
    NCA_SEM_SUMMARY: 'NCA_SEM_SUMMARY',
    FSQCA_SUMMARY: 'FSQCA_SUMMARY',
    SEM_SUMMARY: 'SEM_SUMMARY',
    IQS_SMAF_SUMMARY: 'IQS_SMAF_SUMMARY',
    ATUALIZACAO_STATUS: 'ATUALIZACAO_STATUS'
  }
};

function componentContract_AppConfig() {
  return {
    file: 'AppConfig.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
