/**
 * @file MaturityEvidence.gs
 * @description Evidências medidas no repositório para a ferramenta de maturidade.
 * @responsibilities Guardar contagens e nomes de arquivos que o Apps Script não consegue ler sozinho.
 * @integrations MaturityAssessmentService (único leitor).
 * @data Contagens, nomes de arquivos e booleanos. Nenhum valor de credencial.
 * @security Gerado por tools/gen-maturity-evidence.js: não editar. Credenciais detectadas aparecem só como arquivo:linha.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */

var MATURITY_EVIDENCE = {
  "gs": {
    "arquivos": 148,
    "linhas": 21832,
    "com_cabecalho": 134,
    "sem_cabecalho": [
      "CustomerRepository.gs",
      "EnvironmentalMonitoringRepository.gs",
      "HarvestRecordRepository.gs",
      "PriceReferenceRepository.gs",
      "ProcessingBatchRepository.gs",
      "ProcessingUnitRepository.gs",
      "ProductRepository.gs",
      "QualityCheckRepository.gs",
      "SaleItemRepository.gs",
      "SalesOrderRepository.gs",
      "StockLotRepository.gs",
      "StockMovementRepository.gs",
      "StorageUnitRepository.gs",
      "TaskRepository.gs"
    ],
    "com_contrato": 148,
    "acima_de_1000_linhas": [
      "AppsScriptEntryPoints.gs",
      "MaturityAssessmentService.gs",
      "RewardService.gs"
    ],
    "com_validacao": 5,
    "com_auditoria": 14
  },
  "funcoes": {
    "total": 1059,
    "com_jsdoc": 431,
    "longas": 21,
    "duplicadas": []
  },
  "endpoints": {
    "total": 152,
    "publicos": [
      "apiLogin",
      "apiHealthCheck",
      "apiLogout"
    ],
    "sem_controle_de_sessao": [
      "apiVisualAssessmentCalculate (AppsScriptEntryPoints.gs)",
      "apiSampleReport (AppsScriptEntryPoints.gs)",
      "apiPlotReport (AppsScriptEntryPoints.gs)",
      "apiExportCsv (AppsScriptEntryPoints.gs)",
      "apiMoedaMinhaConta (AppsScriptEntryPoints.gs)",
      "apiMoedaContrapartes (AppsScriptEntryPoints.gs)",
      "apiMoedaAbrirConta (AppsScriptEntryPoints.gs)",
      "apiMoedaCriarFundoComum (AppsScriptEntryPoints.gs)",
      "apiMoedaContasDoGrupo (AppsScriptEntryPoints.gs)",
      "apiMoedaInvariante (AppsScriptEntryPoints.gs)",
      "apiMoedaCatalogo (AppsScriptEntryPoints.gs)",
      "apiMoedaRegrasBonus (AppsScriptEntryPoints.gs)",
      "apiMoedaCalcular (AppsScriptEntryPoints.gs)",
      "apiMoedaSemearCatalogo (AppsScriptEntryPoints.gs)",
      "apiMoedaProporTroca (AppsScriptEntryPoints.gs)",
      "apiMoedaAssinarTroca (AppsScriptEntryPoints.gs)",
      "apiMoedaRecusarTroca (AppsScriptEntryPoints.gs)",
      "apiMoedaCancelarTroca (AppsScriptEntryPoints.gs)",
      "apiMoedaVerificarTroca (AppsScriptEntryPoints.gs)",
      "apiMoedaContestar (AppsScriptEntryPoints.gs)",
      "apiMoedaExtrato (AppsScriptEntryPoints.gs)",
      "apiMoedaPendencias (AppsScriptEntryPoints.gs)",
      "apiMoedaVerificarCadeia (AppsScriptEntryPoints.gs)",
      "apiMoedaSelo (AppsScriptEntryPoints.gs)",
      "apiMoedaLedgerPublico (AppsScriptEntryPoints.gs)",
      "apiMoedaPainelImpacto (AppsScriptEntryPoints.gs)",
      "apiMoedaDecisoes (AppsScriptEntryPoints.gs)",
      "apiMoedaCartaPrincipios (AppsScriptEntryPoints.gs)",
      "apiMoedaProporDecisao (AppsScriptEntryPoints.gs)",
      "apiMoedaRegistrarAssembleia (AppsScriptEntryPoints.gs)",
      "apiMoedaAplicarDecisao (AppsScriptEntryPoints.gs)",
      "apiMoedaRelatorioAssembleia (AppsScriptEntryPoints.gs)",
      "apiCerradoVerificacaoRegistrar (AppsScriptEntryPoints.gs)"
    ],
    "sem_contrato_resposta": []
  },
  "seguranca": {
    "credenciais_literais": [],
    "chamadas_rate_limit": 4,
    "auditoria_redige_senha": true,
    "arquivos_com_auditoria": 14
  },
  "arquitetura": {
    "spreadsheetapp_fora_do_gateway": [
      "SchemaService.gs"
    ],
    "html_com_spreadsheetapp": []
  },
  "integridade": {
    "validadores_de_referencia": 0,
    "exclusao_logica": true
  },
  "ui": {
    "carregamento_sob_demanda": true
  },
  "docs": {
    "README": true,
    "README_tamanho": 47818,
    "README_implantacao": true,
    "CHANGELOG": true,
    "ARQUITETURA": true,
    "API": true,
    "TESTES": false,
    "DEPLOY": false,
    "API_EM_DIA": true
  },
  "testes": {
    "unitarios_gas": 711,
    "smoke_checks": 180,
    "cobertura_linhas_pct": 94.97,
    "python_ferramentas": 115,
    "python_analise": 0,
    "e2e_ferramentas": 0
  },
  "ci": {
    "workflow": true,
    "auditoria": true,
    "unitarios": true,
    "smoke": true,
    "cobertura": true,
    "docs_api": true,
    "evidencias": true,
    "python_ferramentas": false
  },
  "projeto": {
    "git": false,
    "clasp": true,
    "pendencias_marcadas": 0
  }
};

function componentContract_MaturityEvidence() {
  return {
    file: 'MaturityEvidence.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'nenhuma (constante gerada por tools/gen-maturity-evidence.js)'
  };
}
