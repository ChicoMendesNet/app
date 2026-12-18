/**
 * @file ProvenanceService.gs
 * @description Validação da proveniência de resultados calculados offline (Python) antes de qualquer importação.
 * @responsibilities Confere SHA-256 do dado de entrada, timestamp UTC, versão do script e, para NCA e fsQCA, os
 *   parâmetros de calibração. Aceita os nomes que os scripts Python já emitem (sha256_entrada, timestamp_execucao_utc).
 *   Também decide se o resultado é de dado sintético de demonstração.
 * @data Bloco "proveniencia" do JSON importado. Nunca grava nada: quem importa chama validate() antes de gravar.
 * @security Importação sem proveniência válida é recusada com VALIDATION, sem gravação (prompts.md §1.2.4, D-17).
 *   Resultado calculado a partir de arquivo SINTETIC* nunca é tratado como dado real (D-18).
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var ProvenanceService = (function() {

  var SHA256 = /^[0-9a-f]{64}$/i;
  /** ISO 8601 em UTC: sufixo Z ou +00:00 (o que o Python emite com timespec='seconds'). */
  var ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|\+00:00)$/;
  /** Tipos cujo resultado depende de parâmetros de calibração (âncoras, limiares ou método de teto). */
  var TIPOS_COM_CALIBRACAO = ['nca', 'fsqca'];
  var TIPOS = ['nca', 'sem', 'fsqca', 'ahp', 'iqs_smaf'];

  function falha_(erros) {
    var erro = new Error('Proveniência inválida: ' + erros.join('; ') + '. Nada foi importado.');
    erro.code = 'VALIDATION';
    return erro;
  }

  /**
   * Confere a proveniência do tipo informado. Devolve uma cópia normalizada (com sha256_dados, gerado_em_utc
   * e sintetico preenchidos a partir dos aliases) ou lança VALIDATION listando todos os problemas de uma vez.
   * @param {Object} prov bloco "proveniencia" do payload
   * @param {string} tipo 'nca' | 'sem' | 'fsqca' | 'ahp' | 'iqs_smaf'
   */
  function validate(prov, tipo) {
    if (TIPOS.indexOf(tipo) === -1) throw falha_(['tipo de resultado desconhecido: ' + tipo]);
    if (!prov || typeof prov !== 'object' || Array.isArray(prov)) throw falha_(['bloco "proveniencia" ausente']);

    var p = Object.assign({}, prov);
    if (!p.sha256_dados && p.sha256_entrada) p.sha256_dados = p.sha256_entrada;
    var gerado = p.gerado_em_utc || p.timestamp_execucao_utc;
    var erros = [];

    if (!SHA256.test(String(p.sha256_dados || ''))) erros.push('sha256_dados ausente ou fora do formato SHA-256 (64 hexadecimais)');
    if (!ISO_UTC.test(String(gerado || ''))) erros.push('gerado_em_utc ausente ou fora do formato ISO 8601 em UTC');
    var versoes = p.versoes && typeof p.versoes === 'object' ? p.versoes : {};
    if (!p.versao_script && !versoes.python) erros.push('versão do script ausente (versao_script ou versoes.python)');
    if (p.sintetico !== undefined && typeof p.sintetico !== 'boolean') erros.push('sintetico deve ser verdadeiro ou falso');
    if (TIPOS_COM_CALIBRACAO.indexOf(tipo) !== -1) {
      var cal = p.parametros_calibracao;
      if (!cal || typeof cal !== 'object' || Array.isArray(cal) || !Object.keys(cal).length) {
        erros.push('parametros_calibracao ausentes (exigidos para ' + tipo + ')');
      }
    }
    if (erros.length) throw falha_(erros);

    // O conflito é medido antes de normalizar: depois disso o sintetico original já foi sobrescrito.
    var conflito = p.sintetico === false && /SINTETIC/i.test(nomeDoArquivo_(p));
    return Object.assign({}, p, {
      sha256_dados: String(p.sha256_dados).toLowerCase(),
      gerado_em_utc: String(gerado),
      sintetico: ehSintetico(p),
      conflito_proveniencia: conflito
    });
  }

  function nomeDoArquivo_(prov) {
    return String((prov && (prov.arquivo_dados || prov.arquivo_entrada)) || '');
  }

  /**
   * Dado sintético: arquivo de entrada com SINTETIC no nome, ou flag sintetico: true. O nome ganha sempre:
   * um sintetico: false explícito não torna um arquivo SINTETIC em dado real.
   */
  function ehSintetico(prov) {
    return prov.sintetico === true || /SINTETIC/i.test(nomeDoArquivo_(prov));
  }

  /** Valores aceitos em DecisionResults.origem_dados. Qualquer outro valor (inclusive célula vazia) é 'desconhecido'. */
  var ORIGENS = ['sintetico', 'real', 'calculo_interno', 'desconhecido'];
  var AVISO_SINTETICO = 'DEMONSTRAÇÃO COM DADOS SINTÉTICOS — NÃO UTILIZAR PARA DECISÃO REAL';
  var AVISO_DESCONHECIDO = 'ORIGEM DOS DADOS DESCONHECIDA — NÃO UTILIZAR PARA DECISÃO REAL';
  var AVISO_CONFLITO = 'Proveniência em conflito: o nome do arquivo indica dado sintético, mas o bloco declara sintetico: false. O resultado foi tratado como sintético.';
  var LIMITE_CELULA = 50000;

  /** Origem de uma proveniência JÁ validada por validate(). Sem proveniência, 'desconhecido' (nunca 'real'). */
  function origemDados(provValida) {
    if (!provValida || typeof provValida !== 'object') return 'desconhecido';
    return ehSintetico(provValida) ? 'sintetico' : 'real';
  }

  /** Lê o valor de uma célula: o que não for um valor do contrato (vazio, texto livre, nulo) é 'desconhecido'. */
  function normalizaOrigem(valor) {
    var v = String(valor == null ? '' : valor).trim();
    return ORIGENS.indexOf(v) !== -1 ? v : 'desconhecido';
  }

  /** Modo de um resumo guardado no ImportStore. Resumo sem a flag (importado antes do P5) é de origem desconhecida. */
  function modoDeResumo(stored) {
    if (!stored || typeof stored !== 'object') return 'origem_desconhecida';
    if (stored.sintetico === true) return 'demonstracao_sintetica';
    if (stored.sintetico === false) return 'dados_reais';
    return 'origem_desconhecida';
  }

  /** Texto do alerta que a interface exibe para a origem; vazio quando a origem não exige alerta. */
  function alertaDaOrigem(origem) {
    if (origem === 'sintetico') return AVISO_SINTETICO;
    if (origem === 'desconhecido') return AVISO_DESCONHECIDO;
    return '';
  }

  /**
   * Proveniência que vai para a planilha: só campos validados, em texto JSON. Acima do limite de uma célula
   * o registro é recusado (VALIDATION): truncar deixaria um JSON inválido que ninguém consegue auditar.
   */
  function registro(provValida) {
    if (!provValida || typeof provValida !== 'object') return '';
    var campos = ['arquivo_dados', 'arquivo_entrada', 'sha256_dados', 'gerado_em_utc', 'versao_script', 'versoes',
      'parametros_calibracao', 'sintetico', 'conflito_proveniencia'];
    var saida = {};
    campos.forEach(function(c) { if (provValida[c] !== undefined) saida[c] = provValida[c]; });
    var texto = JSON.stringify(saida);
    if (texto.length > LIMITE_CELULA) throw falha_(['proveniência com ' + texto.length + ' caracteres excede o limite de ' + LIMITE_CELULA + ' de uma célula']);
    return texto;
  }

  /** Resumo seguro para o cliente a partir do JSON gravado (hash abreviado; JSON inválido vira objeto vazio). */
  function resumoDoRegistro(texto) {
    var obj = {};
    try { obj = texto ? JSON.parse(texto) : {}; } catch (e) { obj = {}; }
    if (!obj || typeof obj !== 'object') obj = {};
    return {
      arquivo: String(obj.arquivo_dados || obj.arquivo_entrada || ''),
      sha256_curto: obj.sha256_dados ? String(obj.sha256_dados).slice(0, 12) : '',
      gerado_em_utc: String(obj.gerado_em_utc || ''),
      conflito: obj.conflito_proveniencia === true
    };
  }

  return {
    validate: validate, ehSintetico: ehSintetico, TIPOS: TIPOS, ORIGENS: ORIGENS,
    origemDados: origemDados, normalizaOrigem: normalizaOrigem, modoDeResumo: modoDeResumo,
    alertaDaOrigem: alertaDaOrigem, registro: registro, resumoDoRegistro: resumoDoRegistro,
    AVISO_CONFLITO: AVISO_CONFLITO
  };
})();

function componentContract_ProvenanceService() {
  return { file: 'ProvenanceService.gs', status: 'active', rootOnly: true, persistence: 'none' };
}
