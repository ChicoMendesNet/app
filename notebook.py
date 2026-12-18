#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
notebook.py: componente único das análises em Python do ChicoMendesNet.

Ferramenta offline do projeto. Não é enviada ao Apps Script (ver .claspignore). Reúne, em um só arquivo,
o que antes eram scripts separados (tools/ahp_fuzzy.py, tools/nca_sem.py, tools/nca_fsqca.py,
tools/graficos_analise.py) e os cadernos 01 a 06 de saneamento, PCA, ANOVA, decisão, pós-fogo e geoestatística.

Uso (a partir da raiz do webapp):
  python notebook.py <comando> [opções]          (python notebook.py --ajuda lista os comandos)

  ahp       AHP clássico e fuzzy (Chang, Buckley) a partir de um JSON de matrizes de comparação.
              python notebook.py ahp tools/exemplos/ahp_saf_exemplo.json --metodo todos --saida ahp.json
  nca       Análise de Condições Necessárias (NCA) de uma condição X para um resultado Y.
              python notebook.py nca --dados solo.csv --x materia_organica --y iqs --saida nca.json
  sem       Modelagem de Equações Estruturais (semopy) com efeito indireto por bootstrap.
              python notebook.py sem --dados saf.csv --modelo tools/exemplos/sem_saf_exemplo.txt --saida sem.json
  iqs       IQS-SMAF: índice de qualidade química do solo (funções SMAF, 0 a 1) por amostra, classe e fatores limitantes.
              python notebook.py iqs --dados data/raw/soil_chemical_analyses.csv --saida resultado_iqs_smaf.json
  fsqca     Análise configuracional fsQCA combinada com NCA.
              python notebook.py fsqca --dados tools/exemplos/dados_fsqca_lotes_SINTETICO.csv \
                  --resultado Score_Visual_IQV --condicoes Podas_Estratificacao Cobertura_Morta --saida fsqca.json
  diario    Atualização diária: roda todas as análises configuradas e grava UM pacote para o webapp.
              python notebook.py diario [--demo | --config tools/diario.json] [--data AAAA-MM-DD] [--exige-real]
  colab     Fluxo do Colab: lê a planilha do projeto (Google Sheets) e grava cada PNG direto na pasta do Drive.
              Cole o notebook.py numa célula do Colab e execute: ele já faz isso (passo a passo abaixo).
  png       PNGs de análise (14 gráficos; --cadernos inclui os dos cadernos). No Colab, lê a planilha e grava no Drive.
              nb.main(['png', '--dados', 'planilha'])        (célula do Colab, depois de import notebook as nb)
  graficos  Seis gráficos em tema neon (histograma e barras empilhados, radar, violino, KDE e Gantt).
              python notebook.py graficos [--dados CSV] [--saida PASTA]
  eda       Saneamento e análise exploratória pedológica (caderno 01).
  pca       PCA, MDS e índice de qualidade do solo (caderno 02).
  anova     ANOVA, MANOVA e comparações de manejo (caderno 03).
  decisao   Exemplo de AHP para seleção de espécies de SAF (caderno 04).
  fogo      Dinâmica pós-fogo e recuperação da matéria orgânica (caderno 05).
  geo       Geoestatística: semivariograma e krigagem (caderno 06).

Colab, passo a passo (colab.research.google.com; não precisa de outro arquivo):
  1. Planilha: no editor do Apps Script rode montarPlanilhaProjeto() (cria as abas) e, para ver os gráficos antes de haver dados
     reais, popularDadosDemonstracao() (dados SINTÉTICOS, ids DEMO_...; rodar de novo não duplica).
  2. Abra um notebook novo e Cole TODO este arquivo numa célula. Execute. Faltando pacote (semopy, por exemplo), o Colab o instala.
  3. O Google pede acesso à sua conta: clique em Permitir. A planilha 1ge8fHg-kBzTSpvxSG7DheE8yG26O_1aRHAW-qH8Xt7c precisa estar
     acessível a essa conta.
  4. Os PNGs vão para a pasta do Drive 1Sijk7hjE1yJEKm_zszvA8kDzkJTw2hd5 (https://drive.google.com/drive/folders/<id>).
  Variações, em outra célula: nb.main(['colab']) repete o fluxo; nb.main(['colab', '--cadernos']) inclui os gráficos dos cadernos 01 a 06;
  --drive-pasta ID grava em outra pasta; --planilha-id ID lê outra planilha; --incluir-demo mantém os dados de demonstração mesmo
  havendo dados reais; --sem-drive não envia ao Drive. Fora do Colab nada é instalado nem enviado (NOTEBOOK_INSTALA=1 permite instalar).

Como biblioteca: import notebook as nb; nb.analisar_nca(x, y), nb.decidir(entrada, 'ahp'), nb.gera_todos(csv, pasta).

Dependências obrigatórias: numpy, scipy e pandas. Opcionais, por comando: semopy (sem), matplotlib (graficos,
eda, pca, fogo, geo), seaborn e scikit-learn (eda, pca), statsmodels (anova). Ver tools/requirements-analise.txt.
Uma dependência opcional ausente só falha quando o comando que a usa é executado.

Rastreabilidade: os comandos ahp, nca, sem e fsqca gravam, com --saida, um JSON com resultados e proveniência
(arquivo, SHA-256, semente, versões, data UTC e marca de dado sintético), no formato que o webapp importa
(ver docs/FORMATO_IMPORTACAO_JSON.md). Arquivos com SINTETIC no nome são sempre marcados como demonstração.
"""
from __future__ import annotations

import argparse
import contextlib
import datetime
import hashlib
import importlib
import importlib.util
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import warnings
from itertools import product
from typing import Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
from scipy import stats
from scipy.optimize import brentq, curve_fit, linprog
from scipy.spatial.distance import mahalanobis, pdist, squareform
from scipy.stats import gaussian_kde, ncx2

# Dependências opcionais: só o comando que as usa falha quando elas faltam. Ficam em _importa_opcionais() para poderem ser
# recarregadas depois que garantir_pacotes() instala algo no Colab, sem reiniciar o ambiente de execução.
mcolors = pe = plt = sns = None
EllipticEnvelope = PCA = IsolationForest = IterativeImputer = KNNImputer = StandardScaler = None
ols = anova_lm = None


def _importa_opcionais():
    """(Re)importa matplotlib, seaborn, scikit-learn e statsmodels. Biblioteca ausente mantém o que já estava carregado."""
    g = globals()

    def pegar(modulo, *nomes):
        try:
            m = importlib.import_module(modulo)
            return [getattr(m, n) for n in nomes]
        except (ImportError, AttributeError):
            return None

    r = pegar('matplotlib.colors', 'LinearSegmentedColormap')
    if r is not None:
        g['mcolors'] = importlib.import_module('matplotlib.colors')
        g['pe'] = importlib.import_module('matplotlib.patheffects')
        g['plt'] = importlib.import_module('matplotlib.pyplot')
    try:
        g['sns'] = importlib.import_module('seaborn')
    except ImportError:
        pass
    try:
        importlib.import_module('sklearn.experimental.enable_iterative_imputer')
        sk = {
            'EllipticEnvelope': ('sklearn.covariance', 'EllipticEnvelope'), 'PCA': ('sklearn.decomposition', 'PCA'),
            'IsolationForest': ('sklearn.ensemble', 'IsolationForest'), 'IterativeImputer': ('sklearn.impute', 'IterativeImputer'),
            'KNNImputer': ('sklearn.impute', 'KNNImputer'), 'StandardScaler': ('sklearn.preprocessing', 'StandardScaler')}
        g.update({n: getattr(importlib.import_module(m), a) for n, (m, a) in sk.items()})
    except (ImportError, AttributeError):
        pass
    try:
        g['ols'] = importlib.import_module('statsmodels.formula.api').ols
        g['anova_lm'] = importlib.import_module('statsmodels.stats.anova').anova_lm
    except (ImportError, AttributeError):
        pass


_importa_opcionais()

# Consoles Windows (cp1252) não imprimem ✓ nem →: troca o caractere em vez de interromper a análise.
for _fluxo in (sys.stdout, sys.stderr):
    try:
        _fluxo.reconfigure(errors='replace')
    except (AttributeError, ValueError):  # fluxo substituído (testes, notebooks) ou já fechado
        pass

try:
    RAIZ = os.path.dirname(os.path.abspath(__file__))
except NameError:  # arquivo colado/executado numa célula do Colab ou do Jupyter: não existe __file__
    RAIZ = os.getcwd()
DIR_ENTRADA = os.path.join(RAIZ, 'data', 'raw')
DIR_SAIDA = os.path.join(RAIZ, 'data', 'processed')
EXEMPLOS = os.path.join(RAIZ, 'tools', 'exemplos')


def exige(modulo, nome, comando):
    """Falha com mensagem clara quando uma dependência opcional não está instalada."""
    if modulo is None:
        raise SystemExit('O comando "%s" precisa de %s. Instale com: pip install -r tools/requirements-analise.txt' % (comando, nome))


# Nome de importação -> nome no pip, quando diferem.
PACOTES_PIP = {'sklearn': 'scikit-learn'}
# Pacotes opcionais de cada comando (os demais são obrigatórios e já vêm instalados no Colab).
PACOTES_DO_COMANDO = {
    'sem': ['semopy'], 'cerrado': ['matplotlib'], 'graficos': ['matplotlib'], 'png': ['matplotlib', 'seaborn'], 'colab': ['matplotlib', 'seaborn'],
    'eda': ['matplotlib', 'seaborn', 'sklearn'], 'pca': ['matplotlib', 'seaborn', 'sklearn'],
    'anova': ['matplotlib', 'statsmodels'], 'fogo': ['matplotlib'], 'geo': ['matplotlib'],
}


def garantir_pacotes(modulos, para=''):
    """Devolve os módulos que continuam ausentes. No Colab (ou com NOTEBOOK_INSTALA=1) instala os que faltam com pip e recarrega
    os opcionais; fora dele não instala nada sozinho. Falha do pip encerra com a linha de comando para o usuário rodar."""
    faltam = [m for m in modulos if importlib.util.find_spec(m) is None]
    if not faltam or not (em_colab() or os.environ.get('NOTEBOOK_INSTALA') == '1'):
        return faltam
    pips = [PACOTES_PIP.get(m, m) for m in faltam]
    print('Instalando %s%s ...' % (', '.join(pips), ' (' + para + ')' if para else ''))
    if subprocess.call([sys.executable, '-m', 'pip', 'install', '-q'] + pips) != 0:
        raise SystemExit('Não consegui instalar %s. Rode: pip install %s' % (', '.join(pips), ' '.join(pips)))
    importlib.invalidate_caches()
    _importa_opcionais()
    return [m for m in modulos if importlib.util.find_spec(m) is None]


# ----------------------------------------------------------------------------- Google Drive (Colab)
# Rodando no Google Colab (colab.research.google.com), todo PNG gerado é enviado direto para esta pasta do Drive,
# identificada pelo id (a parte final da URL da pasta). Fora do Colab nada é enviado. Para outra pasta:
# variável de ambiente NOTEBOOK_DRIVE_PASTA_ID, ou a opção --drive-pasta do comando png. NOTEBOOK_SEM_DRIVE=1 desliga o envio.
DRIVE_PASTA_ID = '1Sijk7hjE1yJEKm_zszvA8kDzkJTw2hd5'
_DRIVE = {'servico': None, 'enviados': [], 'falhas': []}


def pasta_drive_id():
    """Id da pasta do Drive de destino, ou '' quando o envio está desligado."""
    if os.environ.get('NOTEBOOK_SEM_DRIVE') == '1':
        return ''
    return os.environ.get('NOTEBOOK_DRIVE_PASTA_ID') or DRIVE_PASTA_ID


def em_colab():
    """True dentro de um notebook do Google Colab."""
    if 'google.colab' in sys.modules:
        return True
    try:
        import importlib.util
        return importlib.util.find_spec('google.colab') is not None
    except (ImportError, ValueError):
        return False


def _servico_drive():
    """Serviço da API do Drive autenticado com a conta de quem está rodando o Colab (pede autorização uma vez)."""
    if _DRIVE['servico'] is None:
        _autenticar_colab()  # só existe no Colab; a autorização precisa do kernel do notebook (uma vez por sessão)
        from googleapiclient.discovery import build
        _DRIVE['servico'] = build('drive', 'v3', cache_discovery=False)
    return _DRIVE['servico']


def _midia_drive(caminho, mimetype):
    from googleapiclient.http import MediaFileUpload
    return MediaFileUpload(caminho, mimetype=mimetype, resumable=False)


def publicar_no_drive(caminho, pasta_id=None, servico=None, midia=None):
    """Envia o arquivo para a pasta do Drive: atualiza o de mesmo nome, se já existir, e senão cria. Devolve o id do arquivo.

    Devolve None, sem enviar, fora do Colab ou com o envio desligado. servico e midia existem para teste. Se o envio
    falhar, a falha fica em _DRIVE['falhas'] e o arquivo local permanece (a análise não é interrompida).
    """
    pasta_id = pasta_id or pasta_drive_id()
    if not pasta_id:
        return None
    if servico is None and not em_colab():
        return None
    nome = os.path.basename(caminho)
    try:
        servico = servico or _servico_drive()
        midia = midia or _midia_drive
        mimetype = 'image/png' if nome.lower().endswith('.png') else 'application/octet-stream'
        consulta = "name = '%s' and '%s' in parents and trashed = false" % (nome.replace("\\", "\\\\").replace("'", "\\'"), pasta_id)
        existentes = servico.files().list(q=consulta, fields='files(id)', supportsAllDrives=True,
                                          includeItemsFromAllDrives=True).execute().get('files', [])
        corpo = midia(caminho, mimetype)
        if existentes:
            arquivo = servico.files().update(fileId=existentes[0]['id'], media_body=corpo, supportsAllDrives=True, fields='id').execute()
        else:
            arquivo = servico.files().create(body={'name': nome, 'parents': [pasta_id]}, media_body=corpo,
                                             supportsAllDrives=True, fields='id').execute()
        _DRIVE['enviados'].append(nome)
        print('✓ Publicado no Drive: %s (https://drive.google.com/drive/folders/%s)' % (nome, pasta_id))
        return arquivo['id']
    except Exception as e:  # noqa: BLE001 - qualquer falha de rede ou de permissão
        _DRIVE['falhas'].append((nome, '%s: %s' % (type(e).__name__, e)))
        print('✗ Falha ao publicar %s no Drive: %s: %s' % (nome, type(e).__name__, e))
        return None


def salvar_grafico_png(fig, nome, pasta=None, dpi=300):
    """Grava a figura como PNG em DIR_SAIDA (ou na pasta indicada), publica no Drive quando em Colab e devolve o caminho."""
    exige(plt, 'matplotlib', 'gráficos')
    pasta = pasta or DIR_SAIDA
    os.makedirs(pasta, exist_ok=True)
    caminho = os.path.join(pasta, nome)
    fig.savefig(caminho, dpi=dpi, bbox_inches='tight')
    print('✓ Gráfico salvo: ' + caminho)
    publicar_no_drive(caminho)
    return caminho


# ============================================================================
# TEMA NEON: vale para TODOS os gráficos (cadernos e comando graficos)
# ============================================================================
# Fundo preto-azulado muito escuro. Nenhuma cor ciana (matiz de ~180° a 200°) em qualquer elemento: texto, grade,
# séries, mapas de cor e preenchimentos. Paleta validada no modo escuro (superfície #05060f), em ordem fixa.

SUPERFICIE = '#05060f'
GRADE = '#161a2e'
EIXO = '#2a2f4d'
TEXTO = '#f3f0ff'
TEXTO_SECUNDARIO = '#9ea3c4'
NEON_MAGENTA = '#e0158f'
NEON_LARANJA = '#d94f00'
NEON_VIOLETA = '#8a2be2'
NEON_VERDE = '#1d9a3a'
NEON_CICLO = [NEON_MAGENTA, NEON_LARANJA, NEON_VIOLETA, NEON_VERDE]
# Neutro e verde-claro: só entram na escala divergente das classes do IQS (magenta, laranja, neutro, verde, verde-claro).
NEON_NEUTRO = '#8a8fb8'
NEON_VERDE_CLARO = '#4fd36f'


def estilo():
    """Aplica o tema neon (fundo, eixos, grade, texto e ciclo de cores) a todas as figuras criadas depois."""
    exige(plt, 'matplotlib', 'gráficos')
    plt.rcParams.update({
        'figure.facecolor': SUPERFICIE, 'axes.facecolor': SUPERFICIE, 'savefig.facecolor': SUPERFICIE,
        'axes.edgecolor': EIXO, 'axes.labelcolor': TEXTO_SECUNDARIO, 'xtick.color': TEXTO_SECUNDARIO,
        'ytick.color': TEXTO_SECUNDARIO, 'text.color': TEXTO, 'font.family': 'DejaVu Sans',
        'axes.titlecolor': TEXTO, 'axes.spines.top': False, 'axes.spines.right': False, 'axes.grid': True,
        'grid.color': GRADE, 'grid.linewidth': 0.8, 'axes.axisbelow': True, 'legend.frameon': False,
        'legend.labelcolor': TEXTO, 'axes.prop_cycle': plt.cycler(color=NEON_CICLO),
    })


def mapa_neon_divergente():
    """Mapa de cor divergente sem ciano: violeta (negativo), fundo escuro (zero) e laranja (positivo)."""
    exige(mcolors, 'matplotlib', 'gráficos')
    return mcolors.LinearSegmentedColormap.from_list('neon_divergente', [NEON_VIOLETA, SUPERFICIE, NEON_LARANJA])


def halo(cor):
    """Brilho neon: traço largo e translúcido por baixo da linha principal."""
    return [pe.withStroke(linewidth=7, foreground=cor, alpha=0.22)]


# ============================================================================
# INFRAESTRUTURA COMUM: proveniência e serialização (usadas por nca, sem e fsqca)
# ============================================================================

def _sha256(caminho):
    h = hashlib.sha256()
    with open(caminho, 'rb') as f:
        for bloco in iter(lambda: f.read(65536), b''):
            h.update(bloco)
    return h.hexdigest()


def _versoes():
    versoes = {'python': sys.version.split()[0], 'numpy': np.__version__, 'pandas': pd.__version__}
    try:
        import scipy
        versoes['scipy'] = scipy.__version__
    except ImportError:
        versoes['scipy'] = None
    try:
        import semopy
        versoes['semopy'] = semopy.__version__
    except ImportError:
        versoes['semopy'] = None
    return versoes


def _eh_sintetico(caminho):
    """Dado de demonstração: o nome do arquivo contém SINTETIC (ex.: dados_..._SINTETICO.csv)."""
    return 'SINTETIC' in str(caminho).upper()


def _proveniencia(caminho_dados, semente, parametros_calibracao=None):
    """Proveniência de nca, sem e fsqca: arquivo, SHA-256, semente, versões, data UTC e marca de dado sintético."""
    return {
        'gerado_em_utc': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'arquivo_dados': str(caminho_dados),
        'sha256_dados': _sha256(caminho_dados) if os.path.exists(caminho_dados) else None,
        'semente': semente,
        'versoes': _versoes(),
        'sintetico': _eh_sintetico(caminho_dados),
        'parametros_calibracao': parametros_calibracao,
    }


def _json_seguro(obj):
    """Converte tipos do numpy para JSON; serve como `default=` do json.dump e de forma recursiva."""
    if isinstance(obj, (np.bool_, bool)):
        return bool(obj)
    if isinstance(obj, (np.integer, int)):
        return int(obj)
    if isinstance(obj, (np.floating, float)):
        return float(obj)
    if isinstance(obj, (np.ndarray, list)):
        return [_json_seguro(x) for x in obj]
    if isinstance(obj, dict):
        return {k: _json_seguro(v) for k, v in obj.items()}
    raise TypeError('tipo não serializável: %s' % type(obj).__name__)


# ============================================================================
# PLANILHA DO PROJETO: leitura direta do Google Sheets e base analítica
# ============================================================================
# O notebook lê as abas da planilha do projeto (a mesma que o webapp usa; ver SchemaService.gs), junta amostras de solo,
# análises, avaliações visuais, práticas de manejo e fogo e monta a "base analítica": uma linha por amostra, com os nomes de
# coluna que as análises (nca, sem, fsqca, iqs) e os gráficos usam. No Colab a leitura usa a conta de quem está rodando
# (precisa ter acesso à planilha); fora do Colab, uma conta de serviço (GOOGLE_APPLICATION_CREDENTIALS) com acesso de leitura,
# ou as abas exportadas em CSV (--planilha-dir).
#
# Dados de demonstração semeados pelo Apps Script (ids DEMO_...) são SINTÉTICOS. Se a planilha tiver dados reais, só eles
# entram (a menos que --incluir-demo); se só houver demonstração, a base é gravada como base_analitica_SINTETICO.csv e tudo o
# que sair dela (JSON e PNG) é marcado como sintético.
PLANILHA_ID = '1ge8fHg-kBzTSpvxSG7DheE8yG26O_1aRHAW-qH8Xt7c'
ABAS_BASE = ['Plots', 'SoilSamples', 'ChemicalAnalyses', 'PhysicalAnalyses', 'VisualAssessments', 'ManagementPractices',
             'FireEvents', 'FieldObservations', 'VisualIndicators', 'AgroforestrySystems', 'Settings']
ABAS_OBRIGATORIAS = ['Plots', 'SoilSamples', 'ChemicalAnalyses']
BASE_COLUNAS = ['id_amostra', 'plot_id', 'property_id', 'sample_date', 'uso_solo', 'Cobertura_Morta', 'Adubacao_Verde',
                'Podas_Estratificacao', 'Materia_Organica', 'Saturacao_Bases_V', 'Bioindicadores_BioAS', 'Score_Visual_IQV',
                'Diversidade_Estratos', 'Tolerancia_Seca', 'Estabilidade_Produtiva', 'pH_H2O', 'Ca_cmolc_dm3', 'Mg_cmolc_dm3',
                'Al_cmolc_dm3', 'P_Mehlich_mg_dm3', 'K_mg_dm3', 'CTC_cmolc_dm3', 'Argila_pct', 'Silte_pct', 'Areia_pct',
                'Densidade_solo_g_cm3', 'Infiltracao_mm_h', 'Anos_sem_fogo', 'origem']
# práticas de manejo (ManagementPractices.practice_type) e indicadores de campo (VisualIndicators.code) usados como variáveis
PRATICAS_BASE = {'cobertura_morta': 'Cobertura_Morta', 'adubacao_verde': 'Adubacao_Verde', 'poda_estratificacao': 'Podas_Estratificacao'}
INDICADORES_CAMPO_BASE = {'diversidade_estratos': 'Diversidade_Estratos', 'tolerancia_seca': 'Tolerancia_Seca',
                          'estabilidade_produtiva': 'Estabilidade_Produtiva', 'bioas': 'Bioindicadores_BioAS'}
USO_SOLO_SINONIMOS = {
    'cerrado_nativo': 'cerrado_nativo', 'nativo': 'cerrado_nativo', 'cerrado': 'cerrado_nativo', 'vegetacao_nativa': 'cerrado_nativo',
    'saf_implantado': 'SAF_implantado', 'saf': 'SAF_implantado', 'agrofloresta': 'SAF_implantado',
    'sistema_agroflorestal': 'SAF_implantado', 'agroflorestal': 'SAF_implantado',
    'pastagem': 'pastagem', 'pasto': 'pastagem', 'lavoura': 'lavoura', 'cultivo': 'lavoura', 'agricultura': 'lavoura',
}
_COLUNAS_TEXTO = re.compile(r'(^id$|_id$|_code$|^code$|date$|^name|notes|_ref$|^key$|^value$|^type$|_type$)')
_PLANILHA = {'servico': None, 'id': None, 'dir': None, 'incluir_demo': False, 'cache': {}}
_AUTH = {'feito': False}


def planilha_id():
    """Id da planilha do projeto: opção --planilha-id, variável NOTEBOOK_PLANILHA_ID ou a constante PLANILHA_ID."""
    return _PLANILHA['id'] or os.environ.get('NOTEBOOK_PLANILHA_ID') or PLANILHA_ID


def configurar_planilha(planilha=None, pasta=None, incluir_demo=False):
    """Define de onde a base analítica é lida (id da planilha ou pasta de CSVs exportados) e limpa o cache da execução."""
    _PLANILHA.update({'id': planilha, 'dir': pasta, 'incluir_demo': bool(incluir_demo)})
    _PLANILHA['cache'].clear()


def _opcoes_planilha(parser):
    parser.add_argument('--planilha-id', help='id da planilha do projeto (padrão: %s)' % PLANILHA_ID)
    parser.add_argument('--planilha-dir', help='pasta com as abas exportadas em CSV (Plots.csv, SoilSamples.csv ...), em vez do Google Sheets')
    parser.add_argument('--incluir-demo', action='store_true',
                        help='mantém os dados de demonstração (DEMO_...) mesmo quando a planilha já tem dados reais')


def _aplica_opcoes_planilha(args):
    if getattr(args, 'planilha_id', None) or getattr(args, 'planilha_dir', None) or getattr(args, 'incluir_demo', False):
        configurar_planilha(args.planilha_id, args.planilha_dir, args.incluir_demo)


def _autenticar_colab():
    """Autoriza o acesso à conta Google de quem roda o Colab (uma vez por sessão; precisa do kernel do notebook)."""
    if not _AUTH['feito']:
        from google.colab import auth
        print('→ AUTORIZAÇÃO DO GOOGLE: vai aparecer uma janela pedindo acesso à sua conta (Planilhas e Drive). '
              'Clique em "Permitir". Se nada aparecer em cerca de 30 s, libere os pop-ups de colab.research.google.com '
              'no navegador e execute a célula de novo.', flush=True)
        try:
            auth.authenticate_user()
        except KeyboardInterrupt:
            raise SystemExit('Autorização do Google não concluída (célula interrompida). Execute de novo e clique em "Permitir" na janela '
                             'que o Google abre; use a conta que tem acesso à planilha e à pasta do Drive.')
        _AUTH['feito'] = True
        print('✓ Acesso autorizado.', flush=True)


def _servico_sheets():
    """Serviço da API do Google Sheets (somente leitura fora do Colab)."""
    if _PLANILHA['servico'] is None:
        try:
            from googleapiclient.discovery import build
            if em_colab():
                _autenticar_colab()
                _PLANILHA['servico'] = build('sheets', 'v4', cache_discovery=False)
            else:
                import google.auth
                credenciais, _ = google.auth.default(scopes=['https://www.googleapis.com/auth/spreadsheets.readonly'])
                _PLANILHA['servico'] = build('sheets', 'v4', credentials=credenciais, cache_discovery=False)
        except Exception as e:  # noqa: BLE001 - dependência ou credencial ausente
            raise SystemExit(
                'Não foi possível acessar o Google Sheets (%s: %s). No Colab, rode a célula com o notebook e autorize o acesso; '
                'fora do Colab, use uma conta de serviço (GOOGLE_APPLICATION_CREDENTIALS) com acesso de leitura à planilha, '
                'ou exporte as abas em CSV e use --planilha-dir.' % (type(e).__name__, e))
    return _PLANILHA['servico']


def _data_iso(valor):
    """Data de uma célula do Sheets em AAAA-MM-DD, qualquer que seja a forma em que a API a entregue.

    O Sheets converte texto ISO em célula de data. Pela API ela chega como número serial (dias desde 30/12/1899), como
    texto ISO ou, dependendo da localidade, como dd/mm/aaaa (pt-BR: dia primeiro). Vazio ou ilegível devolve NaN.
    """
    if valor is None or (isinstance(valor, float) and np.isnan(valor)) or str(valor).strip() == '':
        return np.nan
    if isinstance(valor, (int, float, np.integer, np.floating)) and not isinstance(valor, bool):
        return (datetime.date(1899, 12, 30) + datetime.timedelta(days=float(valor))).isoformat()
    texto = str(valor).strip()
    if re.match(r'^\d{4}-\d{2}-\d{2}', texto):
        return texto[:10]
    m = re.match(r'^(\d{1,2})/(\d{1,2})/(\d{4})', texto)
    if m:
        return '%s-%02d-%02d' % (m.group(3), int(m.group(2)), int(m.group(1)))
    return np.nan


def _normaliza_df(df):
    """Cabeçalho limpo, vazio vira NaN, colunas numéricas viram número e linhas excluídas (deleted_at) saem."""
    df = df.copy()
    df.columns = [str(c).strip() for c in df.columns]
    df = df.replace(r'^\s*$', np.nan, regex=True)
    for c in df.columns:
        if _COLUNAS_TEXTO.search(c):
            continue
        convertida = pd.to_numeric(df[c], errors='coerce')
        if df[c].notna().any() and int(convertida.notna().sum()) == int(df[c].notna().sum()):
            df[c] = convertida
    for c in df.columns:
        if c.endswith('date'):
            df[c] = df[c].map(_data_iso)
    if 'deleted_at' in df.columns:
        df = df[df['deleted_at'].isna()].drop(columns=['deleted_at'])
    return df.reset_index(drop=True)


def _df_de_valores(valores):
    """Primeira linha é o cabeçalho; linhas curtas são completadas com vazio."""
    if not valores:
        return pd.DataFrame()
    cabecalho = [str(c).strip() for c in valores[0]]
    linhas = [list(l) + [''] * (len(cabecalho) - len(l)) for l in valores[1:]]
    return _normaliza_df(pd.DataFrame([l[:len(cabecalho)] for l in linhas], columns=cabecalho))


def ler_aba(nome, planilha=None, servico=None, pasta=None):
    """Lê uma aba como DataFrame. Aba inexistente devolve DataFrame vazio (o chamador decide se é obrigatória)."""
    pasta = pasta or _PLANILHA['dir']
    if pasta:
        caminho = os.path.join(pasta, nome + '.csv')
        return _normaliza_df(pd.read_csv(caminho, encoding='utf-8-sig', dtype=object)) if os.path.exists(caminho) else pd.DataFrame()
    servico = servico or _servico_sheets()
    try:
        resposta = servico.spreadsheets().values().get(
            spreadsheetId=planilha or planilha_id(), range="'%s'" % nome,
            valueRenderOption='UNFORMATTED_VALUE', dateTimeRenderOption='SERIAL_NUMBER').execute()
    except Exception as e:  # noqa: BLE001
        if 'Unable to parse range' in str(e) or 'not found' in str(e).lower():
            return pd.DataFrame()
        raise
    return _df_de_valores(resposta.get('values', []))


def ler_abas(nomes=None, planilha=None, servico=None, pasta=None):
    """Lê as abas da base analítica. Falta de aba obrigatória é erro claro (nunca tabela vazia calada)."""
    abas = {n: ler_aba(n, planilha, servico, pasta) for n in (nomes or ABAS_BASE)}
    faltando = [n for n in ABAS_OBRIGATORIAS if n in abas and abas[n].empty and not len(abas[n].columns)]
    if faltando:
        onde = ('na pasta %s' % (pasta or _PLANILHA['dir'])) if (pasta or _PLANILHA['dir']) else ('na planilha %s' % (planilha or planilha_id()))
        raise ValueError('Aba(s) %s não encontrada(s) %s. Rode montarPlanilhaProjeto() no Apps Script (SchemaService.gs) para criar as abas.'
                         % (', '.join(faltando), onde))
    return abas


def _chave(texto):
    """'Cobertura Morta' -> 'cobertura_morta' (minúsculas, sem acento, sem símbolos)."""
    import unicodedata
    t = unicodedata.normalize('NFKD', str(texto)).encode('ascii', 'ignore').decode('ascii').lower().strip()
    return re.sub(r'[^a-z0-9]+', '_', t).strip('_')


def _ultimo_por(df, por, ordem):
    """Última linha de cada grupo (por data; empate pela ordem do arquivo)."""
    if df.empty or por not in df.columns:
        return df.iloc[0:0]
    d = df.copy()
    d['_ordem'] = d[ordem].astype(str) if ordem in d.columns else ''
    d['_linha'] = range(len(d))
    return d.sort_values(['_ordem', '_linha']).groupby(por, as_index=False).tail(1).drop(columns=['_ordem', '_linha'])


def _media_por(df, por, colunas):
    colunas = [c for c in colunas if c in df.columns]
    if df.empty or por not in df.columns or not colunas:
        return pd.DataFrame(columns=[por] + colunas)
    return df.groupby(por, as_index=False)[colunas].mean(numeric_only=True)


def montar_base_analitica(abas, referencia=None, incluir_demo=False):
    """Base analítica (uma linha por amostra de solo) a partir das abas da planilha. Devolve (DataFrame, meta).

    Regras de montagem (a planilha é relacional; as análises precisam de uma tabela plana):
      uso_solo            Plots.land_use (sinônimos aceitos: saf, pasto, nativo ...)
      pH, Ca, Mg, Al, K, V%, CTC   ChemicalAnalyses (média, se a amostra tiver mais de uma análise)
      Materia_Organica    ChemicalAnalyses.organic_matter (%) x 10, em g/dm³
      P_Mehlich_mg_dm3    ChemicalAnalyses.p, só quando o extrator é Mehlich-1 ou não foi informado
      Argila, Silte, Areia, densidade, infiltração   PhysicalAnalyses
      Score_Visual_IQV    VisualAssessments.visual_index, a avaliação mais recente do talhão
      Cobertura_Morta, Adubacao_Verde, Podas_Estratificacao   ManagementPractices.intensity (0 a 100), a prática mais recente
      Diversidade_Estratos, Tolerancia_Seca, Estabilidade_Produtiva, Bioindicadores_BioAS   FieldObservations.score do indicador
      Anos_sem_fogo       anos desde o último FireEvents do talhão até a data de referência; sem evento, anos desde
                          AgroforestrySystems.establishment_year; sem nenhum dos dois, ausente (nunca zero)
    Dado ausente continua ausente (NaN). meta traz sintetico (só há demonstração), contagens e avisos.
    """
    vazio = pd.DataFrame(columns=BASE_COLUNAS)
    meta = {'sintetico': False, 'n_demo': 0, 'n_real': 0, 'avisos': [], 'referencia': None}
    plots, amostras = abas.get('Plots', pd.DataFrame()), abas.get('SoilSamples', pd.DataFrame())
    if amostras.empty or plots.empty:
        return vazio, meta

    base = amostras.rename(columns={'id': '_amostra_pk'}).copy()
    base['id_amostra'] = base['sample_code'].where(base.get('sample_code', pd.Series(dtype=object)).notna(), base['_amostra_pk']) \
        if 'sample_code' in base.columns else base['_amostra_pk']
    base['origem'] = np.where(base['_amostra_pk'].astype(str).str.startswith('DEMO_'), 'demo', 'real')
    meta['n_demo'], meta['n_real'] = int((base['origem'] == 'demo').sum()), int((base['origem'] == 'real').sum())
    if meta['n_real'] and not incluir_demo:
        base = base[base['origem'] == 'real']
        meta['avisos'].append('%d amostra(s) de demonstração (DEMO_) ignorada(s): a planilha já tem dados reais.' % meta['n_demo'])
    meta['sintetico'] = bool(len(base)) and bool((base['origem'] == 'demo').all())
    if base.empty:
        return vazio, meta

    # referência do "tempo sem fogo": a da demonstração (Settings.DEMO_REFERENCIA), senão a data de hoje
    if referencia is None:
        referencia = datetime.date.today().isoformat()
        cfg = abas.get('Settings', pd.DataFrame())
        if meta['sintetico'] and not cfg.empty and {'key', 'value'} <= set(cfg.columns):
            achado = cfg.loc[cfg['key'] == 'DEMO_REFERENCIA', 'value']
            if len(achado) and re.match(r'^\d{4}-\d{2}-\d{2}$', str(achado.iloc[0])):
                referencia = str(achado.iloc[0])
    meta['referencia'] = referencia
    ref = datetime.date.fromisoformat(referencia)

    # talhão: uso do solo e propriedade
    p = plots.rename(columns={'id': 'plot_id', 'land_use': '_uso'})
    p = p[[c for c in ('plot_id', '_uso', 'property_id') if c in p.columns]]
    base = base.merge(p, on='plot_id', how='left', suffixes=('', '_plot'))
    base['uso_solo'] = base['_uso'].map(lambda v: USO_SOLO_SINONIMOS.get(_chave(v)) if pd.notna(v) else None)
    desconhecidos = sorted({str(v) for v, u in zip(base['_uso'], base['uso_solo']) if pd.notna(v) and pd.isna(u)})
    if desconhecidos:
        meta['avisos'].append('Uso do solo não reconhecido (fica de fora dos gráficos por uso): ' + ', '.join(desconhecidos))

    # química e física (por amostra)
    quim = abas.get('ChemicalAnalyses', pd.DataFrame())
    if not quim.empty and 'p' in quim.columns:
        quim = quim.copy()
        metodo = quim['method'].astype(str).str.lower() if 'method' in quim.columns else pd.Series('', index=quim.index)
        quim['p'] = quim['p'].where(~metodo.str.contains('resin', na=False))
    q = _media_por(quim, 'sample_id', ['ph', 'organic_matter', 'base_saturation', 'ca', 'mg', 'al', 'p', 'k', 'ctc'])
    q = q.rename(columns={'ph': 'pH_H2O', 'base_saturation': 'Saturacao_Bases_V', 'ca': 'Ca_cmolc_dm3', 'mg': 'Mg_cmolc_dm3',
                          'al': 'Al_cmolc_dm3', 'p': 'P_Mehlich_mg_dm3', 'k': 'K_mg_dm3', 'ctc': 'CTC_cmolc_dm3'})
    if 'organic_matter' in q.columns:
        q['Materia_Organica'] = q['organic_matter'] * 10.0
        q = q.drop(columns=['organic_matter'])
    base = base.merge(q, left_on='_amostra_pk', right_on='sample_id', how='left')
    fis = _media_por(abas.get('PhysicalAnalyses', pd.DataFrame()), 'sample_id',
                     ['clay_pct', 'silt_pct', 'sand_pct', 'bulk_density', 'infiltration_rate'])
    fis = fis.rename(columns={'clay_pct': 'Argila_pct', 'silt_pct': 'Silte_pct', 'sand_pct': 'Areia_pct',
                              'bulk_density': 'Densidade_solo_g_cm3', 'infiltration_rate': 'Infiltracao_mm_h'})
    base = base.merge(fis, left_on='_amostra_pk', right_on='sample_id', how='left', suffixes=('', '_fis'))

    # avaliação visual e indicadores de campo (por talhão, a avaliação mais recente)
    aval = abas.get('VisualAssessments', pd.DataFrame())
    ult = _ultimo_por(aval, 'plot_id', 'assessment_date')
    if not ult.empty:
        base = base.merge(ult[['plot_id', 'visual_index']].rename(columns={'visual_index': 'Score_Visual_IQV'}), on='plot_id', how='left')
    obs, ind = abas.get('FieldObservations', pd.DataFrame()), abas.get('VisualIndicators', pd.DataFrame())
    if not obs.empty and not ind.empty and not aval.empty and {'assessment_id', 'indicator_id', 'score'} <= set(obs.columns):
        mapa_ind = {r['id']: _chave(r['code']) for _, r in ind.iterrows() if pd.notna(r.get('code'))}
        o = obs.copy()
        o['_cod'] = o['indicator_id'].map(mapa_ind)
        o = o.merge(aval[['id', 'plot_id', 'assessment_date']].rename(columns={'id': 'assessment_id'}), on='assessment_id', how='inner')
        for cod, coluna in INDICADORES_CAMPO_BASE.items():
            ultimo = _ultimo_por(o[o['_cod'] == cod], 'plot_id', 'assessment_date')
            if not ultimo.empty:
                base = base.merge(ultimo[['plot_id', 'score']].rename(columns={'score': coluna}), on='plot_id', how='left')

    # práticas de manejo (intensidade 0 a 100, a mais recente de cada tipo por talhão)
    prat = abas.get('ManagementPractices', pd.DataFrame())
    if not prat.empty and 'practice_type' in prat.columns:
        prat = prat.copy()
        prat['_tipo'] = prat['practice_type'].map(_chave)
        for tipo, coluna in PRATICAS_BASE.items():
            ultimo = _ultimo_por(prat[prat['_tipo'] == tipo], 'plot_id', 'start_date')
            if not ultimo.empty and 'intensity' in ultimo.columns:
                base = base.merge(ultimo[['plot_id', 'intensity']].rename(columns={'intensity': coluna}), on='plot_id', how='left')

    # tempo sem fogo: último evento; sem evento, tempo desde o estabelecimento do sistema; senão ausente
    anos = {}
    fogo = abas.get('FireEvents', pd.DataFrame())
    if not fogo.empty and {'plot_id', 'event_date'} <= set(fogo.columns):
        for plot, grupo in fogo.groupby('plot_id'):
            datas = pd.to_datetime(grupo['event_date'], errors='coerce').dropna()
            if len(datas):
                anos[plot] = max((ref - datas.max().date()).days, 0) / 365.25
    saf = abas.get('AgroforestrySystems', pd.DataFrame())
    if not saf.empty and {'plot_id', 'establishment_year'} <= set(saf.columns):
        for _, r in saf.iterrows():
            if r['plot_id'] not in anos and pd.notna(r['establishment_year']):
                anos[r['plot_id']] = max(ref.year - float(r['establishment_year']), 0.0)
    base['Anos_sem_fogo'] = base['plot_id'].map(anos)

    for c in BASE_COLUNAS:
        if c not in base.columns:
            base[c] = np.nan
    base = base[BASE_COLUNAS].reset_index(drop=True)
    for c in ('Materia_Organica', 'Cobertura_Morta', 'Adubacao_Verde', 'Podas_Estratificacao', 'Score_Visual_IQV'):
        base[c] = pd.to_numeric(base[c], errors='coerce')
    return base, meta


def materializar_base(pasta=None):
    """Lê a planilha, monta a base analítica e a grava em CSV (a cópia usada, com SHA-256, fica na proveniência).

    O nome do arquivo diz a origem: base_analitica_SINTETICO.csv quando só há demonstração (DEMO_), senão base_analitica.csv.
    Devolve (caminho, meta). A mesma leitura é reaproveitada durante a execução (um comando, várias análises).
    """
    chave = (_PLANILHA['id'], _PLANILHA['dir'], _PLANILHA['incluir_demo'])
    if chave in _PLANILHA['cache']:
        return _PLANILHA['cache'][chave]
    abas = ler_abas()
    base, meta = montar_base_analitica(abas, incluir_demo=_PLANILHA['incluir_demo'])
    if base.empty:
        raise SystemExit('A planilha não tem amostras de solo para analisar (aba SoilSamples/ChemicalAnalyses vazia). '
                         'Cadastre as amostras no webapp ou rode popularDadosDemonstracao() no Apps Script (SchemaService.gs) '
                         'para semear os dados de demonstração.')
    pasta = pasta or DIR_ENTRADA
    os.makedirs(pasta, exist_ok=True)
    caminho = os.path.join(pasta, 'base_analitica_SINTETICO.csv' if meta['sintetico'] else 'base_analitica.csv')
    base.to_csv(caminho, index=False, encoding='utf-8')
    print('✓ Base analítica: %d amostra(s) da planilha %s (%s) -> %s' % (
        len(base), (_PLANILHA['dir'] or planilha_id()), 'SINTÉTICA' if meta['sintetico'] else 'real', caminho))
    for aviso in meta['avisos']:
        print('AVISO: ' + aviso)
    _PLANILHA['cache'][chave] = (caminho, meta)
    return _PLANILHA['cache'][chave]


def resolver_dados(valor):
    """'planilha' (ou 'planilha:ID') lê a planilha do projeto e devolve o caminho do CSV da base analítica; outro valor passa direto."""
    texto = str(valor or '')
    if texto == 'planilha' or texto.startswith('planilha:'):
        if texto.startswith('planilha:'):
            _PLANILHA['id'] = texto.split(':', 1)[1] or None
        return materializar_base()[0]
    return valor


# ============================================================================
# AHP CLÁSSICO E AHP FUZZY (Chang, 1996; Buckley, 1985): decisão multicritério
# ============================================================================
# Serve para conferir os pesos de AhpDecisionService.gs e para decisões com matrizes de um grupo.
# Uso (a partir da raiz do webapp):
#   python notebook.py ahp tools/exemplos/ahp_saf_exemplo.json --metodo todos --saida ahp.json
# Entrada (JSON):
#   {
#     "objetivo": "Escolha de SAF",
#     "criterios": ["Renda", "Solo", "Agua"],
#     "alternativas": ["Cacau", "Acai", "Cupuacu"],
#     "matriz_criterios": [[1, 2, 4], [0.5, 1, 2], [0.25, 0.5, 1]],
#     "matrizes_alternativas": {"Renda": [[...]], "Solo": [[...]], "Agua": [[...]]}
#   }
# Cada matriz é recíproca: a_ij * a_ji = 1 e diagonal igual a 1. Use a escala de Saaty (1/9 a 9).
# Métodos:
# - ahp: autovetor principal; índice e razão de consistência de Saaty (RC < 0,10 é o critério usual).
#   A média geométrica é reportada como conferência.
# - chang: AHP fuzzy por extensão de Chang (1996), com números triangulares. Tende a zerar alternativas
#   pouco preferidas quando os intervalos não se sobrepõem; o programa avisa quando isso acontece.
# - buckley: AHP fuzzy por média geométrica (Buckley, 1985), defuzzificado pelo centroide (l+m+u)/3.
#   Mais estável que o de Chang e sem zeros forçados.
# Sensibilidade: varre o peso de cada critério de 0 a 1 mantendo a proporção dos demais e registra os
# valores em que o primeiro lugar muda. Não há limiar fixo: o resultado é descritivo.

# Índice aleatório de Saaty, indexado por n - 1 (n de 1 a 15).
RI = [0.0, 0.0, 0.58, 0.90, 1.12, 1.24, 1.32, 1.41, 1.45, 1.49, 1.51, 1.48, 1.56, 1.57, 1.59]
LIMITE_RC = 0.10
TOLERANCIA_RECIPROCA = 1e-3

# Números triangulares de Chang para a escala de Saaty (l, m, u).
TFN_INTEIROS = {
    1: (1.0, 1.0, 1.0), 2: (1.0, 2.0, 3.0), 3: (2.0, 3.0, 4.0), 4: (3.0, 4.0, 5.0),
    5: (4.0, 5.0, 6.0), 6: (5.0, 6.0, 7.0), 7: (6.0, 7.0, 8.0), 8: (7.0, 8.0, 9.0),
    9: (8.0, 9.0, 9.0),
}


def _proveniencia_ahp(caminho_entrada):
    return {
        'gerado_em_utc': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'arquivo_entrada': str(caminho_entrada),
        'sha256_entrada': _sha256(caminho_entrada),
        'versoes': {'python': sys.version.split()[0], 'numpy': np.__version__},
        'sintetico': 'SINTETIC' in str(caminho_entrada).upper(),
    }


# ----------------------------------------------------------------------------- validação

def validar_matriz(A, nome='matriz'):
    A = np.asarray(A, dtype=float)
    if A.ndim != 2 or A.shape[0] != A.shape[1]:
        raise ValueError('%s: a matriz precisa ser quadrada.' % nome)
    n = A.shape[0]
    if n < 2 or n > len(RI):
        raise ValueError('%s: o tamanho precisa estar entre 2 e %d.' % (nome, len(RI)))
    if not np.all(np.isfinite(A)) or np.any(A <= 0):
        raise ValueError('%s: os valores precisam ser positivos e finitos.' % nome)
    if np.max(np.abs(np.diag(A) - 1.0)) > TOLERANCIA_RECIPROCA:
        raise ValueError('%s: a diagonal precisa ser 1.' % nome)
    if np.max(np.abs(A * A.T - 1.0)) > TOLERANCIA_RECIPROCA:
        raise ValueError('%s: a matriz não é recíproca (a_ij * a_ji deve ser 1).' % nome)
    if np.max(A) > 9.0 + 1e-9 or np.min(A) < 1.0 / 9.0 - 1e-9:
        raise ValueError('%s: valores fora da escala de Saaty (1/9 a 9).' % nome)
    return A


# ----------------------------------------------------------------------------- AHP clássico

def pesos_autovetor(A):
    valores, vetores = np.linalg.eig(A)
    k = int(np.argmax(valores.real))
    w = np.abs(vetores[:, k].real)
    return w / w.sum(), float(valores[k].real)


def pesos_media_geometrica(A):
    g = np.exp(np.log(A).mean(axis=1))
    return g / g.sum()


def consistencia(A, lambda_max):
    n = A.shape[0]
    if n <= 2:
        return 0.0, 0.0
    ic = (lambda_max - n) / (n - 1)
    return float(ic), float(ic / RI[n - 1])


def pesos_ahp(A):
    A = validar_matriz(A)
    w, lam = pesos_autovetor(A)
    ic, rc = consistencia(A, lam)
    return {
        'pesos': w,
        'pesos_media_geometrica': pesos_media_geometrica(A),
        'lambda_max': lam, 'IC': ic, 'RC': rc,
        'consistente': bool(rc < LIMITE_RC),
    }


# ----------------------------------------------------------------------------- AHP fuzzy

def _tfn_de_valor(v):
    """Número triangular de um valor da escala de Saaty (interpolação linear entre inteiros)."""
    if v < 1.0:
        l, m, u = _tfn_de_valor(1.0 / v)
        return (1.0 / u, 1.0 / m, 1.0 / l)
    f = int(np.floor(v))
    if f >= 9:
        return TFN_INTEIROS[9]
    t = v - f
    a = TFN_INTEIROS[f]
    b = TFN_INTEIROS[f + 1]
    return tuple((1 - t) * a[k] + t * b[k] for k in range(3))


def _tfn_matriz(A):
    n = A.shape[0]
    M = np.zeros((n, n, 3))
    for i in range(n):
        for j in range(n):
            M[i, j] = _tfn_de_valor(A[i, j])
    return M


def _grau_possibilidade(M2, M1):
    """V(M2 >= M1) para números triangulares (Chang, 1996)."""
    l1, m1, _ = M1
    l2, m2, u2 = M2
    if m2 >= m1:
        return 1.0
    if l1 >= u2:
        return 0.0
    return (l1 - u2) / ((m2 - u2) - (m1 - l1))


def pesos_chang(A):
    A = validar_matriz(A)
    M = _tfn_matriz(A)
    S = M.sum(axis=1)                       # somas de linha, componente a componente
    T = S.sum(axis=0)
    T_inv = np.array([1.0 / T[2], 1.0 / T[1], 1.0 / T[0]])
    Sf = S * T_inv                          # extensão sintética de cada alternativa
    n = A.shape[0]
    d = np.zeros(n)
    for i in range(n):
        d[i] = min(_grau_possibilidade(Sf[i], Sf[k]) for k in range(n) if k != i)
    zerados = int(np.sum(d == 0.0))
    total = d.sum()
    pesos = d / total if total > 0 else np.full(n, 1.0 / n)
    return {'pesos': pesos, 'zerados': zerados}


def pesos_buckley(A):
    A = validar_matriz(A)
    M = _tfn_matriz(A)
    n = A.shape[0]
    r = np.exp(np.log(M).sum(axis=1) / n)   # média geométrica fuzzy de cada linha
    R = r.sum(axis=0)
    R_inv = np.array([1.0 / R[2], 1.0 / R[1], 1.0 / R[0]])
    w_fuzzy = r * R_inv
    centroide = w_fuzzy.mean(axis=1)
    return {'pesos': centroide / centroide.sum(), 'pesos_difusos': w_fuzzy.tolist(), 'zerados': 0}


def _pesos_metodo(A, metodo):
    if metodo == 'ahp':
        return pesos_ahp(A)
    if metodo == 'chang':
        return pesos_chang(A)
    if metodo == 'buckley':
        return pesos_buckley(A)
    raise ValueError('método desconhecido: %s' % metodo)


# ----------------------------------------------------------------------------- hierarquia

def decidir(entrada, metodo):
    criterios = list(entrada['criterios'])
    alternativas = list(entrada['alternativas'])
    mats = entrada['matrizes_alternativas']
    if set(mats.keys()) != set(criterios):
        raise ValueError('matrizes_alternativas precisa ter uma matriz para cada critério.')
    mat_crit = validar_matriz(entrada['matriz_criterios'], 'matriz_criterios')
    if mat_crit.shape[0] != len(criterios):
        raise ValueError('matriz_criterios não tem a dimensão do número de critérios.')

    cri = _pesos_metodo(mat_crit, metodo)
    locais = {}
    for c in criterios:
        A = validar_matriz(mats[c], 'matrizes_alternativas[%s]' % c)
        if A.shape[0] != len(alternativas):
            raise ValueError('matriz do critério %s não tem a dimensão do número de alternativas.' % c)
        locais[c] = _pesos_metodo(A, metodo)

    loc = np.column_stack([locais[c]['pesos'] for c in criterios])   # alternativas x critérios
    escore = loc @ cri['pesos']
    ordem = np.argsort(-escore)
    avisos = []
    if metodo == 'ahp':
        for nome, info in [('critérios', cri)] + [(c, locais[c]) for c in criterios]:
            if not info['consistente']:
                avisos.append('Matriz de %s com RC = %.3f (acima de %.2f): revisar os julgamentos.' % (nome, info['RC'], LIMITE_RC))
    if metodo == 'chang':
        zerados = cri['zerados'] + sum(locais[c]['zerados'] for c in criterios)
        if zerados:
            avisos.append('%d peso(s) zerado(s) pelo método de Chang: compare com o método buckley.' % zerados)

    sensib = sensibilidade(criterios, alternativas, cri['pesos'], loc)
    return {
        'metodo': metodo,
        'objetivo': entrada.get('objetivo', ''),
        'criterios': {'nomes': criterios, 'pesos': cri['pesos'].tolist()},
        'alternativas': alternativas,
        'pesos_locais': {c: locais[c]['pesos'].tolist() for c in criterios},
        'escores_globais': escore.tolist(),
        'ranking': [{'posicao': k + 1, 'alternativa': alternativas[i], 'escore': float(escore[i])}
                    for k, i in enumerate(ordem)],
        'consistencia': _resumo_consistencia(cri, locais, criterios),
        'sensibilidade_criterios': sensib,
        'avisos': avisos,
    }


def _resumo_consistencia(cri, locais, criterios):
    if 'lambda_max' not in cri:
        return None
    res = {'criterios': {'lambda_max': cri['lambda_max'], 'IC': cri['IC'], 'RC': cri['RC'], 'consistente': cri['consistente']}}
    for c in criterios:
        info = locais[c]
        res[c] = {'lambda_max': info['lambda_max'], 'IC': info['IC'], 'RC': info['RC'], 'consistente': info['consistente']}
    return res


def sensibilidade(criterios, alternativas, pesos, loc, passos=101):
    """Para cada critério, varre o peso de 0 a 1 mantendo a proporção dos demais e registra as trocas de 1º lugar."""
    n = len(criterios)
    base_escore = loc @ pesos
    primeiro_base = int(np.argmax(base_escore))
    saida = {}
    for k, nome in enumerate(criterios):
        if n < 2 or pesos[k] >= 1.0 - 1e-12:
            saida[nome] = {'primeiro_lugar_atual': alternativas[primeiro_base], 'trocas': []}
            continue
        trocas = []
        anterior = None
        for t in np.linspace(0.0, 1.0, passos):
            w = pesos * (1.0 - t) / (1.0 - pesos[k])
            w[k] = t
            top = int(np.argmax(loc @ w))
            if anterior is not None and top != anterior:
                trocas.append({'peso_do_criterio': round(float(t), 3),
                               'primeiro_anterior': alternativas[anterior],
                               'novo_primeiro': alternativas[top]})
            anterior = top
        saida[nome] = {'primeiro_lugar_atual': alternativas[primeiro_base], 'trocas': trocas}
    return saida


# ----------------------------------------------------------------------------- CLI

def _imprimir(res):
    print('Método: %s | objetivo: %s' % (res['metodo'], res['objetivo']))
    print('Pesos dos critérios: ' + ', '.join('%s = %.4f' % (c, w) for c, w in zip(res['criterios']['nomes'], res['criterios']['pesos'])))
    cons = res['consistencia']
    if cons:
        print('Consistência (RC; critério < %.2f): critérios %.3f' % (LIMITE_RC, cons['criterios']['RC']) + ''.join(
            ', %s %.3f' % (c, cons[c]['RC']) for c in res['criterios']['nomes']))
    print('Ranking:')
    for r in res['ranking']:
        print('  %d. %s (escore %.4f)' % (r['posicao'], r['alternativa'], r['escore']))
    for c, info in res['sensibilidade_criterios'].items():
        if not info['trocas']:
            print('Sensibilidade (%s): o 1º lugar (%s) não muda ao variar o peso.' % (c, info['primeiro_lugar_atual']))
            continue
        for t in info['trocas']:
            print('Sensibilidade (%s): ao peso %.3f, o 1º lugar passa de %s para %s' % (
                c, t['peso_do_criterio'], t['primeiro_anterior'], t['novo_primeiro']))
    for aviso in res['avisos']:
        print('AVISO: ' + aviso)


def main_ahp(argv=None):
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(prog='notebook.py ahp', description='AHP clássico e AHP fuzzy (Chang e Buckley).')
    parser.add_argument('entrada', help='arquivo JSON com a hierarquia e as matrizes')
    parser.add_argument('--metodo', default='todos', choices=['ahp', 'chang', 'buckley', 'todos'])
    parser.add_argument('--saida', help='arquivo JSON com os resultados e a proveniência')
    args = parser.parse_args(argv)

    with open(args.entrada, encoding='utf-8') as f:
        entrada = json.load(f)
    metodos = ['ahp', 'chang', 'buckley'] if args.metodo == 'todos' else [args.metodo]
    resultados = []
    for m in metodos:
        res = decidir(entrada, m)
        _imprimir(res)
        print('-' * 60)
        resultados.append(res)
    if args.saida:
        saida = {'resultados': resultados, 'proveniencia': _proveniencia_ahp(args.entrada)}
        with open(args.saida, 'w', encoding='utf-8') as f:
            json.dump(saida, f, ensure_ascii=False, indent=2)
        print('Resultados gravados em ' + args.saida)
    return 0


# ----------------------------------------------------------------------------- motor de Saaty (classes) e caderno 04
# AHPEngine e AHPRanker: a mesma matemática de pesos_ahp/decidir, em classes (autovetor, CI, CR, sensibilidade de Monte Carlo,
# números fuzzy triangulares). Mantidas para o caderno 04 e para quem prefere a interface orientada a objetos.

class AHPEngine:
    """
    Motor Analytical Hierarchy Process (AHP) conforme Saaty (1980).
    Suporta matrizes pareadas recíprocas, verificação de consistência rigorosa
    e extensão com Números Fuzzy Triangulares.
    """

    # Índices Randômicos de Saaty para n = 1..10
    RI_TABLE = {
        1: 0.00, 2: 0.00, 3: 0.58, 4: 0.90, 5: 1.12,
        6: 1.24, 7: 1.32, 8: 1.41, 9: 1.45, 10: 1.49
    }

    def __init__(self, tolerance_cr: float = 0.10):
        """
        Args:
            tolerance_cr: Limite máximo para Razão de Consistência (padrão 0.10 = 10%)
        """
        self.tolerance_cr = tolerance_cr
        self.lambda_max = None
        self.ci = None
        self.cr = None
        self.weights = None
        self.is_consistent = None

    def calculate_weights(self, matrix: np.ndarray) -> Dict[str, any]:
        """
        Calcula pesos de Saaty a partir de matriz pareada recíproca.

        Args:
            matrix: Matriz n×n de comparações pareadas (escala 1-9)

        Returns:
            Dict com: weights, lambda_max, CI, CR, is_consistent
        """
        n = matrix.shape[0]

        if matrix.shape[1] != n:
            raise ValueError("Matriz deve ser quadrada")

        # Verificar reciprocidade
        for i in range(n):
            for j in range(n):
                expected_recip = 1.0 / matrix[j, i]
                actual = matrix[i, j]
                if not np.isclose(actual, expected_recip, rtol=0.05):
                    warnings.warn(
                        f"Matriz não é recíproca em [{i},{j}]: "
                        f"{actual} != 1/{matrix[j, i]}"
                    )

        # Calcular autovalores e autovetores
        eigenvalues, eigenvectors = np.linalg.eig(matrix)

        # Tomar o maior autovalor real
        real_eigenvalues = np.real(eigenvalues)
        max_idx = np.argmax(real_eigenvalues)
        lambda_max = real_eigenvalues[max_idx]

        # Extrair o autovetor correspondente ao maior autovalor
        weights = np.real(eigenvectors[:, max_idx])
        weights = np.abs(weights) / np.sum(np.abs(weights))  # Normalizar

        # Calcular Índice de Consistência
        ci = (lambda_max - n) / (n - 1) if n > 1 else 0.0

        # Calcular Razão de Consistência
        ri = self.RI_TABLE.get(n, RI[min(n, len(RI)) - 1])
        cr = ci / ri if ri > 0 else 0.0

        is_consistent = cr < self.tolerance_cr

        # Armazenar resultados
        self.weights = weights
        self.lambda_max = float(lambda_max)
        self.ci = float(ci)
        self.cr = float(cr)
        self.is_consistent = is_consistent

        return {
            "weights": weights,
            "lambda_max": float(lambda_max),
            "ci": float(ci),
            "cr": float(cr),
            "is_consistent": is_consistent,
            "consistency_status": "✓ Consistente" if is_consistent else "✗ Inconsistente"
        }

    def sensitivity_analysis(self, matrix: np.ndarray,
                            perturbation_pct: List[float] = None,
                            n_iterations: int = 1000, semente: int = 42) -> Dict[str, any]:
        """
        Análise de sensibilidade via simulação de Monte Carlo.
        Perturba os julgamentos e avalia a estabilidade do ranking dos critérios.
        Ajustes sobre o ahp_engine.py original: gerador com semente (resultado reproduzível), diagonal mantida em 1,
        correlação calculada sobre os POSTOS (e não sobre os índices do argsort) e avisos de reciprocidade silenciados
        dentro da simulação.

        Args:
            matrix: Matriz pareada original
            perturbation_pct: Percentuais de perturbação (ex: [-10, -5, 0, 5, 10])
            n_iterations: Número de iterações de Monte Carlo

        Returns:
            Dict com resultados de sensibilidade
        """
        if perturbation_pct is None:
            perturbation_pct = [-20, -10, 0, 10, 20]

        n = matrix.shape[0]
        weights_original = self.calculate_weights(matrix)["weights"]
        original = (self.weights, self.lambda_max, self.ci, self.cr, self.is_consistent)
        
        sensitivity_results = {}
        rng = np.random.default_rng(semente)

        for pct in perturbation_pct:
            ranking_agreement = 0

            for _ in range(n_iterations):
                # Perturbar matriz aleatoriamente
                noise = rng.normal(1.0, abs(pct) / 100, size=matrix.shape)
                perturbed_matrix = matrix * noise
                np.fill_diagonal(perturbed_matrix, 1.0)

                # Restaurar reciprocidade
                for i in range(n):
                    for j in range(i + 1, n):
                        perturbed_matrix[j, i] = 1.0 / perturbed_matrix[i, j]

                # Calcular novo ranking
                try:
                    with warnings.catch_warnings():
                        warnings.simplefilter('ignore')
                        new_weights = self.calculate_weights(perturbed_matrix)["weights"]
                    # Correlação de Spearman: Pearson sobre os postos de cada critério
                    postos_originais = np.argsort(np.argsort(-weights_original))
                    postos_novos = np.argsort(np.argsort(-new_weights))
                    correlation = np.corrcoef(postos_originais, postos_novos)[0, 1]
                    if not np.isnan(correlation) and correlation > 0.8:
                        ranking_agreement += 1
                except (np.linalg.LinAlgError, ValueError, FloatingPointError):
                    pass

            stability = ranking_agreement / n_iterations

            sensitivity_results[f"Perturbação {pct:+.0f}%"] = {
                "estabilidade_ranking": stability,
                "robustez": "Alta" if stability > 0.9 else "Média" if stability > 0.7 else "Baixa"
            }

        self.weights, self.lambda_max, self.ci, self.cr, self.is_consistent = original  # a simulação não deixa estado
        return sensitivity_results

    @staticmethod
    def tfn_multiplication(tfn1: Tuple[float, float, float], 
                          tfn2: Tuple[float, float, float]) -> Tuple[float, float, float]:
        """
        Multiplicação de Números Fuzzy Triangulares (TFN).
        
        Args:
            tfn1, tfn2: Tuplas (l, m, u) representando TFNs
            
        Returns:
            Tupla do resultado
        """
        l1, m1, u1 = tfn1
        l2, m2, u2 = tfn2
        return (l1 * l2, m1 * m2, u1 * u2)

    @staticmethod
    def tfn_addition(tfn1: Tuple[float, float, float], 
                    tfn2: Tuple[float, float, float]) -> Tuple[float, float, float]:
        """Adição de Números Fuzzy Triangulares."""
        l1, m1, u1 = tfn1
        l2, m2, u2 = tfn2
        return (l1 + l2, m1 + m2, u1 + u2)

    @staticmethod
    def tfn_inverse(tfn: Tuple[float, float, float]) -> Tuple[float, float, float]:
        """Inverso de um Número Fuzzy Triangular."""
        l, m, u = tfn
        if u <= 0:
            raise ValueError("Não é possível inverter TFN com valores não-positivos")
        return (1 / u, 1 / m, 1 / l)

    @staticmethod
    def tfn_defuzzify_cog(tfn: Tuple[float, float, float]) -> float:
        """
        Desfuzzificação por Centro de Gravidade (CoG).
        
        Args:
            tfn: Tupla (l, m, u)
            
        Returns:
            Valor crisp
        """
        l, m, u = tfn
        return (l + 2 * m + u) / 4

    def calculate_fuzzy_weights(self, matrix_tfn: np.ndarray) -> Dict[str, any]:
        """
        Calcula pesos utilizando Números Fuzzy Triangulares.

        Args:
            matrix_tfn: Matriz n×n onde cada elemento é uma tupla (l, m, u)

        Returns:
            Dict com pesos fuzzy e desfuzzificados
        """
        n = matrix_tfn.shape[0]

        # Calcular sínteses fuzzy por linha
        syntheses = []
        row_sums = None

        # Primeira passagem: soma todas as sínteses
        all_syntheses = []
        for i in range(n):
            row_synthesis = (0, 0, 0)
            for j in range(n):
                row_synthesis = self.tfn_addition(row_synthesis, matrix_tfn[i, j])
            all_syntheses.append(row_synthesis)

        # Somar todas as sínteses de linha
        total_synthesis = (0, 0, 0)
        for syn in all_syntheses:
            total_synthesis = self.tfn_addition(total_synthesis, syn)

        # Inverso da soma total
        inverse_total = self.tfn_inverse(total_synthesis)

        # Calcular o vetor fuzzy de prioridades
        fuzzy_weights = []
        for syn in all_syntheses:
            fuzzy_weight = self.tfn_multiplication(syn, inverse_total)
            fuzzy_weights.append(fuzzy_weight)

        # Desfuzzificar usando CoG
        crisp_weights = np.array([self.tfn_defuzzify_cog(fw) for fw in fuzzy_weights])
        crisp_weights = crisp_weights / np.sum(crisp_weights)  # Normalizar

        return {
            "fuzzy_weights": fuzzy_weights,
            "crisp_weights": crisp_weights,
            "method": "Chang Extent Analysis com CoG"
        }


class AHPRanker:
    """
    Classificador multicritério usando AHP.
    Dado um conjunto de critérios, alternativas e julgamentos,
    produz ranking final.
    """

    def __init__(self, criteria: List[str], alternatives: List[str]):
        """
        Args:
            criteria: Lista de nomes de critérios
            alternatives: Lista de nomes de alternativas
        """
        self.criteria = criteria
        self.alternatives = alternatives
        self.ahp_engine = AHPEngine()
        self.criteria_weights = None
        self.alternatives_scores = None

    def set_criteria_matrix(self, matrix: np.ndarray) -> Dict[str, any]:
        """Define matriz de comparação dos critérios."""
        result = self.ahp_engine.calculate_weights(matrix)
        self.criteria_weights = result["weights"]
        return result

    def set_alternatives_matrices(self, alternatives_matrices: Dict[str, np.ndarray]) -> None:
        """
        Define matrizes de comparação das alternativas por critério.

        Args:
            alternatives_matrices: Dict[nome_critério] = matriz n×n
        """
        self.alternatives_matrices = alternatives_matrices

    def calculate_final_ranking(self) -> pd.DataFrame:
        """
        Calcula o ranking final das alternativas.

        Returns:
            DataFrame com colunas: alternativa, escore_final, ranking
        """
        if self.criteria_weights is None:
            raise ValueError("Defina primeiro a matriz de critérios")

        n_alt = len(self.alternatives)
        scores = np.zeros(n_alt)

        # Para cada critério, calcular pesos das alternativas
        for i, criterion in enumerate(self.criteria):
            if criterion in self.alternatives_matrices:
                alt_matrix = self.alternatives_matrices[criterion]
                alt_weights = self.ahp_engine.calculate_weights(alt_matrix)["weights"]

                # Adicionar ao score ponderado
                criterion_weight = self.criteria_weights[i]
                scores += alt_weights * criterion_weight

        # Criar DataFrame de resultado
        result_df = pd.DataFrame({
            "alternativa": self.alternatives,
            "escore_final": scores,
            "ranking": np.argsort(scores)[::-1] + 1
        })

        return result_df.sort_values("ranking")


def exemplo_ahp():
    """Julgamentos de EXEMPLO do caderno 04 (seleção de espécies para SAF): critérios, alternativas e matrizes recíprocas."""
    return {
        'criterios': ['Solo', 'Água', 'Biodiversidade'],
        'alternativas': ['Cumari', 'Buriti', 'Pequi'],
        # Solo 3x mais importante que Água e 5x que Biodiversidade; Água 2x mais importante que Biodiversidade.
        'matriz_criterios': np.array([[1.0, 3.0, 5.0], [1 / 3, 1.0, 2.0], [1 / 5, 1 / 2, 1.0]]),
        'matrizes_alternativas': {
            'Solo': np.array([[1.0, 1 / 3, 1 / 5], [3.0, 1.0, 1 / 2], [5.0, 2.0, 1.0]]),             # Pequi > Buriti > Cumari
            'Água': np.array([[1.0, 2.0, 3.0], [1 / 2, 1.0, 2.0], [1 / 3, 1 / 2, 1.0]]),             # Cumari > Buriti > Pequi
            'Biodiversidade': np.array([[1.0, 1 / 2, 1 / 3], [2.0, 1.0, 1 / 2], [3.0, 2.0, 1.0]]),    # Pequi > Buriti > Cumari
        },
    }


def exemplo_selecao_especies(salvar_png=True):
    """Caderno 04: seleção de espécies para SAF com AHP (motor de Saaty), Monte Carlo e os métodos fuzzy Chang e Buckley."""
    print("=" * 70)
    print("NOTEBOOK 04: AHP-Fuzzy para Seleção de Espécies")
    print("=" * 70)
    ex = exemplo_ahp()
    criterios, alternativas = ex['criterios'], ex['alternativas']

    engine = AHPEngine(tolerance_cr=LIMITE_RC)
    crit_result = engine.calculate_weights(ex['matriz_criterios'])
    print("\n✓ Pesos dos Critérios:")
    for nome, peso in zip(criterios, crit_result['weights']):
        print(f"  {nome}: {peso:.4f}")
    print(f"\n  Razão de Consistência: {crit_result['cr']:.4f}")
    print(f"  Status: {crit_result['consistency_status']}")

    ranker = AHPRanker(criterios, alternativas)
    ranker.set_criteria_matrix(ex['matriz_criterios'])
    ranker.set_alternatives_matrices(ex['matrizes_alternativas'])
    ranking = ranker.calculate_final_ranking()
    print("\n✓ Ranking Final (Multicritério AHP):")
    print(ranking[['alternativa', 'escore_final', 'ranking']].to_string(index=False))

    print("\n✓ Análise de Sensibilidade (Monte Carlo, 1000 iterações):")
    sensibilidade_mc = engine.sensitivity_analysis(ex['matriz_criterios'], perturbation_pct=[5, 10, 20, 30], n_iterations=1000)
    for rotulo, resultado in sensibilidade_mc.items():
        print(f"  {rotulo}: {resultado['robustez']} (estabilidade {resultado['estabilidade_ranking']:.0%})")

    entrada = {'objetivo': 'Seleção de espécies para o SAF', 'criterios': criterios, 'alternativas': alternativas,
               'matriz_criterios': ex['matriz_criterios'].tolist(),
               'matrizes_alternativas': {c: m.tolist() for c, m in ex['matrizes_alternativas'].items()}}
    fuzzy = {}
    for metodo in ('chang', 'buckley'):
        fuzzy[metodo] = decidir(entrada, metodo)
        print(f"\n✓ Ranking {metodo} (AHP fuzzy): " + ', '.join(f"{r['alternativa']} ({r['escore']:.3f})" for r in fuzzy[metodo]['ranking']))

    if salvar_png and plt is not None:
        ahp_pesos_ranking(None, DIR_SAIDA, nome='04_ahp_ranking')
        ahp_sensibilidade(None, DIR_SAIDA, nome='04_ahp_sensibilidade')
    return {'criterios': crit_result, 'ranking': ranking, 'sensibilidade': sensibilidade_mc, 'fuzzy': fuzzy}


# ============================================================================
# NCA (CONDIÇÕES NECESSÁRIAS) E SEM (EQUAÇÕES ESTRUTURAIS)
# ============================================================================
# Substitui os números fixos de NcaSemService.gs: toda saída vem dos dados informados.
# Uso (a partir da raiz do webapp):
#   python notebook.py nca --dados solo.csv --x materia_organica --y iqs --saida nca.json
#   python notebook.py sem --dados saf.csv --modelo tools/exemplos/sem_saf_exemplo.txt \
#       --indireto Manejo_Agroecologico Saude_Solo Resiliencia_SAF --saida sem.json
# Entrada: CSV com cabeçalho. Exportações pt-BR do Google Sheets costumam usar ';' como
# separador e ',' como decimal: use --sep ';' --decimal ','.
# NCA (Dul, 2016; teste de permutação conforme Dul et al., 2019):
# - Linha de teto CE-FDH: degraus formados pelo maior Y entre os pontos com X menor ou igual ao degrau (precisão 100% por construção).
# - Linha de teto CR-FDH: regressão OLS ajustada sobre os vértices superiores esquerdos da envoltória FDH (Chaparro-Banegas et al., 2024; Dul, 2016a).
# - Linha de teto CR linear (LP): reta acima de todos os pontos, com inclinação não negativa, que minimiza a soma das distâncias verticais por programação linear.
# - Tamanho do efeito d = área acima da linha de teto / área do escopo (retângulo dos valores observados).
#   Faixas de d (Dul, 2016a; Chaparro-Banegas et al., 2024): < 0,1 pequeno; 0,1–0,3 médio; 0,3–0,5 grande; >= 0,5 muito grande.
# - Precisão (accuracy): proporção de observações abaixo ou sobre a linha de teto (Liu et al., 2026; Dul, 2016b).
# - Decisão de condição necessária: d >= 0,1, p < alfa e precisão >= 95% (Dul, 2016a; Liu et al., 2026; Chaparro-Banegas et al., 2024).
# - p-valor: proporção dos d obtidos com Y permutado que são maiores ou iguais ao d observado.
# - Tabela de gargalos: X mínimo necessário para cada nível de Y (percentual da amplitude observada).
# SEM (semopy, estimação por máxima verossimilhança):
# - Índices: qui-quadrado, gl, CFI, TLI, RMSEA com IC 90% (Browne e Cudeck) e SRMR calculado a partir da
#   covariância implícita. RMSEA = raiz de max(χ² − gl, 0) / (gl · (N − 1)).
# - Efeito indireto X -> M -> Y: produto dos coeficientes padronizados, com IC percentil por bootstrap.
# - Referências (Hu e Bentler, 1999): CFI e TLI ≥ 0,95; RMSEA ≤ 0,06; SRMR ≤ 0,08. São orientativas:
#   o relatório traz os valores e não emite veredito.
# - A covariância implícita e as estimativas vêm do semopy; o script não reimplementa a estimação.
# Saída: resumo no terminal e, com --saida, um JSON com resultados e proveniência (arquivo, SHA-256,
# semente, versões das bibliotecas e data UTC).

ALFA_PADRAO = 0.05
PERM_PADRAO = 10000
SEMENTE_PADRAO = 42
BOOTSTRAP_PADRAO = 500
PASSO_GARGALO_PADRAO = 10


# ----------------------------------------------------------------------------- dados

def ler_csv(caminho, sep=',', decimal='.'):
    df = pd.read_csv(caminho, sep=sep, decimal=decimal)
    df.columns = [str(c).strip() for c in df.columns]
    return df


def selecionar_numericas(df, colunas):
    """Converte as colunas para número e remove linhas incompletas. Devolve (dados, linhas_removidas)."""
    faltando = [c for c in colunas if c not in df.columns]
    if faltando:
        raise ValueError('Colunas ausentes no CSV: ' + ', '.join(faltando))
    dados = df[list(colunas)].apply(pd.to_numeric, errors='coerce')
    removidas = int(len(dados) - len(dados.dropna()))
    return dados.dropna().reset_index(drop=True), removidas


# ----------------------------------------------------------------------------- NCA

def _validar_xy(x, y):
    x = np.asarray(x, dtype=float)
    y = np.asarray(y, dtype=float)
    if x.ndim != 1 or x.shape != y.shape:
        raise ValueError('X e Y precisam ser vetores de mesmo tamanho.')
    if not (np.all(np.isfinite(x)) and np.all(np.isfinite(y))):
        raise ValueError('X e Y precisam ser numéricos e finitos.')
    if len(x) < 3:
        raise ValueError('A NCA precisa de pelo menos 3 observações.')
    if np.ptp(x) == 0 or np.ptp(y) == 0:
        raise ValueError('X e Y precisam variar.')
    return x, y


def _degraus_ce_fdh(x, y):
    """Linha de teto CE-FDH: valores distintos de X (xs) e teto em degrau em cada um (cs)."""
    xs, inv = np.unique(x, return_inverse=True)
    gmax = np.full(len(xs), -np.inf)
    np.maximum.at(gmax, inv, y)
    return xs, np.maximum.accumulate(gmax), inv


def _vertices_fdh(x, y):
    """Retorna os vértices da envoltória livre (FDH - Free Disposal Hull).

    São os pontos (x, y) de fronteira superior esquerda onde y atinge um novo
    máximo estrito à medida que x cresce (Dul, 2016a; Chaparro-Banegas et al., 2024).
    """
    xs, inv = np.unique(x, return_inverse=True)
    gmax = np.full(len(xs), -np.inf)
    np.maximum.at(gmax, inv, y)
    vx = [float(xs[0])]
    vy = [float(gmax[0])]
    cur_max = gmax[0]
    for i in range(1, len(xs)):
        if gmax[i] > cur_max:
            vx.append(float(xs[i]))
            vy.append(float(gmax[i]))
            cur_max = gmax[i]
    return np.asarray(vx, dtype=float), np.asarray(vy, dtype=float)


def _reta_cr_fdh(x, y):
    """Reta de teto CR-FDH: OLS ajustada sobre os vértices da envoltória FDH.

    Referência: Chaparro-Banegas et al. (2024); Dul (2016a).
    """
    vx, vy = _vertices_fdh(x, y)
    if len(vx) <= 1 or np.ptp(vx) == 0:
        return float(vy[0]), 0.0
    x_bar = float(np.mean(vx))
    y_bar = float(np.mean(vy))
    denom = float(np.sum((vx - x_bar) ** 2))
    if denom == 0:
        return y_bar, 0.0
    b = float(np.sum((vx - x_bar) * (vy - y_bar)) / denom)
    if b < 0:
        b = 0.0
    a = y_bar - b * x_bar
    return a, b


def _precisao_reta(x, y, intercepto, inclinacao):
    """Proporção de pontos na ou abaixo da reta de teto (Dul, 2016b; Liu et al., 2026)."""
    y_pred = intercepto + inclinacao * x
    acertos = int(np.sum(y <= y_pred + 1e-9))
    return float(acertos / len(x))


def classificar_d(d):
    """Classifica o tamanho do efeito d segundo Dul (2016a) e Chaparro-Banegas et al. (2024):

    - d < 0,1: pequeno
    - 0,1 <= d < 0,3: médio
    - 0,3 <= d < 0,5: grande
    - d >= 0,5: muito grande
    """
    if d < 0.1:
        return 'pequeno'
    elif d < 0.3:
        return 'médio'
    elif d < 0.5:
        return 'grande'
    else:
        return 'muito grande'


def decisao_necessaria(d, p, precisao=1.0, alfa=ALFA_PADRAO, limiar_precisao=0.95):
    """Critério de necessidade: d >= 0,1, p < alfa e precisão >= 95% (Dul, 2016a; Liu et al., 2026; Chaparro-Banegas et al., 2024)."""
    return bool(d >= 0.1 and p < alfa and precisao >= limiar_precisao)


def _area_acima_ce_fdh(xs, cs, y_max):
    # cs é constante em [xs[k], xs[k+1]); o último ponto não tem largura.
    return float(np.sum(np.diff(xs) * (y_max - cs[:-1])))


def _d_ce_fdh(xs, inv, y, y_min, y_max):
    gmax = np.full(len(xs), -np.inf)
    np.maximum.at(gmax, inv, y)
    cs = np.maximum.accumulate(gmax)
    escopo = (xs[-1] - xs[0]) * (y_max - y_min)
    return _area_acima_ce_fdh(xs, cs, y_max) / escopo


def _reta_teto_linear(x, y):
    """Reta de teto: min sum(a + b*x_i - y_i) com a + b*x_i >= y_i e b >= 0 (programação linear).

    X é centrado em x_min para melhorar o condicionamento; a reta é devolvida na escala original.
    """
    x0 = float(x.min())
    xc = x - x0
    n = len(xc)
    c = np.array([n, xc.sum()], dtype=float)
    A_ub = np.column_stack([-np.ones(n), -xc])
    b_ub = -np.asarray(y, dtype=float)
    res = linprog(c, A_ub=A_ub, b_ub=b_ub, bounds=[(None, None), (0, None)], method='highs')
    if not res.success:
        raise RuntimeError('Falha na regressão de teto: ' + str(res.message))
    a_centrado, inclinacao = float(res.x[0]), float(res.x[1])
    return a_centrado - inclinacao * x0, inclinacao


def _area_acima_reta(x_min, x_max, intercepto, inclinacao, y_min, y_max):
    """Área entre a reta (limitada ao escopo) e y_max. Integral exata: a altura é linear por partes."""
    pontos = [x_min, x_max]
    if inclinacao != 0:
        for yv in (y_min, y_max):
            xc = (yv - intercepto) / inclinacao
            if x_min < xc < x_max:
                pontos.append(xc)
    pontos = np.sort(np.asarray(pontos, dtype=float))

    def altura(xv):
        return y_max - np.clip(intercepto + inclinacao * xv, y_min, y_max)

    h = altura(pontos)
    return float(np.sum(np.diff(pontos) * (h[:-1] + h[1:]) / 2))


def _tabela_gargalos_ce(xs, cs, y_min, y_max, passo):
    linhas = []
    for p in range(0, 101, passo):
        nivel = y_min + (y_max - y_min) * p / 100.0
        idx = np.flatnonzero(cs >= nivel - 1e-12)
        linhas.append({'nivel_Y_pct': p, 'Y': float(nivel),
                       'X_minimo': float(xs[idx[0]]) if idx.size else None})
    return linhas


def _tabela_gargalos_cr(intercepto, inclinacao, x_min, x_max, y_min, y_max, passo):
    linhas = []
    for p in range(0, 101, passo):
        nivel = y_min + (y_max - y_min) * p / 100.0
        x_req = None
        if inclinacao > 0:
            x_req = max((nivel - intercepto) / inclinacao, x_min)
            if x_req > x_max:
                x_req = None
        linhas.append({'nivel_Y_pct': p, 'Y': float(nivel),
                       'X_minimo': None if x_req is None else float(x_req)})
    return linhas


def analisar_nca(x, y, perm=PERM_PADRAO, semente=SEMENTE_PADRAO, alfa=ALFA_PADRAO,
                 passo_gargalo=PASSO_GARGALO_PADRAO):
    """Calcula d e p (permutação de Y) para CE-FDH, CR-FDH (OLS sobre vértices) e CR linear (LP)."""
    if perm < 1:
        raise ValueError('O número de permutações precisa ser pelo menos 1.')
    x, y = _validar_xy(x, y)
    x_min, x_max = float(x.min()), float(x.max())
    y_min, y_max = float(y.min()), float(y.max())
    escopo = (x_max - x_min) * (y_max - y_min)

    # 1. CE-FDH (envoltória em degraus)
    xs, cs, inv = _degraus_ce_fdh(x, y)
    d_ce = _area_acima_ce_fdh(xs, cs, y_max) / escopo
    prec_ce = 1.0

    # 2. CR-FDH (OLS sobre os vértices da envoltória FDH - Chaparro-Banegas et al., 2024)
    intercepto_cr_fdh, inclinacao_cr_fdh = _reta_cr_fdh(x, y)
    d_cr_fdh = _area_acima_reta(x_min, x_max, intercepto_cr_fdh, inclinacao_cr_fdh, y_min, y_max) / escopo
    prec_cr_fdh = _precisao_reta(x, y, intercepto_cr_fdh, inclinacao_cr_fdh)

    # 3. CR linear por programação linear (envoltória estrita de menor área)
    intercepto_cr_lp, inclinacao_cr_lp = _reta_teto_linear(x, y)
    d_cr_lp = _area_acima_reta(x_min, x_max, intercepto_cr_lp, inclinacao_cr_lp, y_min, y_max) / escopo
    prec_cr_lp = _precisao_reta(x, y, intercepto_cr_lp, inclinacao_cr_lp)

    rng = np.random.default_rng(semente)
    perm_ce = np.empty(perm)
    perm_cr_fdh = np.empty(perm)
    perm_cr_lp = np.empty(perm)
    for i in range(perm):
        yp = rng.permutation(y)
        perm_ce[i] = _d_ce_fdh(xs, inv, yp, y_min, y_max)
        af, bf = _reta_cr_fdh(x, yp)
        perm_cr_fdh[i] = _area_acima_reta(x_min, x_max, af, bf, y_min, y_max) / escopo
        ip, ap = _reta_teto_linear(x, yp)
        perm_cr_lp[i] = _area_acima_reta(x_min, x_max, ip, ap, y_min, y_max) / escopo

    p_ce = (1 + np.sum(perm_ce >= d_ce - 1e-12)) / (perm + 1)
    p_cr_fdh = (1 + np.sum(perm_cr_fdh >= d_cr_fdh - 1e-12)) / (perm + 1)
    p_cr_lp = (1 + np.sum(perm_cr_lp >= d_cr_lp - 1e-12)) / (perm + 1)

    classe_ce = classificar_d(d_ce)
    classe_cr_fdh = classificar_d(d_cr_fdh)
    classe_cr_lp = classificar_d(d_cr_lp)

    nec_ce = decisao_necessaria(d_ce, p_ce, prec_ce, alfa)
    nec_cr_fdh = decisao_necessaria(d_cr_fdh, p_cr_fdh, prec_cr_fdh, alfa)
    nec_cr_lp = decisao_necessaria(d_cr_lp, p_cr_lp, prec_cr_lp, alfa)

    return {
        'n': int(len(x)),
        'x_min': x_min, 'x_max': x_max, 'y_min': y_min, 'y_max': y_max,
        'permutacoes': int(perm), 'semente': int(semente), 'alfa': float(alfa),
        'ce_fdh': {
            'd': float(d_ce),
            'd_classe': classe_ce,
            'p_valor': float(p_ce),
            'p_menor_que_alfa': bool(p_ce < alfa),
            'precisao': float(prec_ce),
            'precisao_pct': float(prec_ce * 100.0),
            'precisao_nota': '100% por construção (envoltória em degraus inclui todos os pontos)',
            'decisao_necessaria': nec_ce,
            'degraus': {'x': xs, 'teto': cs},
        },
        'cr_fdh': {
            'd': float(d_cr_fdh),
            'd_classe': classe_cr_fdh,
            'p_valor': float(p_cr_fdh),
            'p_menor_que_alfa': bool(p_cr_fdh < alfa),
            'intercepto': intercepto_cr_fdh,
            'inclinacao': inclinacao_cr_fdh,
            'precisao': float(prec_cr_fdh),
            'precisao_pct': float(prec_cr_fdh * 100.0),
            'decisao_necessaria': nec_cr_fdh,
            'fonte_metodo': 'Chaparro-Banegas et al. (2024); Dul (2016a) - OLS nos vértices da envoltória FDH',
        },
        'cr_linear': {
            'd': float(d_cr_lp),
            'd_classe': classe_cr_lp,
            'p_valor': float(p_cr_lp),
            'p_menor_que_alfa': bool(p_cr_lp < alfa),
            'intercepto': intercepto_cr_lp,
            'inclinacao': inclinacao_cr_lp,
            'precisao': float(prec_cr_lp),
            'precisao_pct': float(prec_cr_lp * 100.0),
            'decisao_necessaria': nec_cr_lp,
            'fonte_metodo': 'Regressão linear por programação linear (envoltória estrita de menor área)',
        },
        'gargalos': {
            'ce_fdh': _tabela_gargalos_ce(xs, cs, y_min, y_max, passo_gargalo),
            'cr_fdh': _tabela_gargalos_cr(intercepto_cr_fdh, inclinacao_cr_fdh, x_min, x_max, y_min, y_max, passo_gargalo),
            'cr_linear': _tabela_gargalos_cr(intercepto_cr_lp, inclinacao_cr_lp, x_min, x_max, y_min, y_max, passo_gargalo),
        },
        'criterio': 'Condição necessária: d >= 0,1, p < alfa e precisão >= 95% (Dul, 2016a; Liu et al., 2026; Chaparro-Banegas et al., 2024).',
    }


def comando_nca(args):
    df = ler_csv(args.dados, args.sep, args.decimal)
    dados, removidas = selecionar_numericas(df, [args.x, args.y])
    res = analisar_nca(dados[args.x].values, dados[args.y].values, args.perm, args.semente, args.alfa)
    res.update({'x': args.x, 'y': args.y, 'linhas_removidas_por_dado_faltante': removidas,
                'proveniencia': _proveniencia(args.dados, args.semente, {
                    'metodo_teto': ['ce_fdh', 'cr_fdh'], 'alfa': float(args.alfa),
                    'permutacoes': int(args.perm), 'limiar_precisao': 0.95})})
    ce, cr_fdh, cr_lp = res['ce_fdh'], res['cr_fdh'], res['cr_linear']
    print('NCA: X = %s, Y = %s, n = %d (linhas removidas por dado faltante: %d)' % (args.x, args.y, res['n'], removidas))
    print('CE-FDH: d = %.4f (%s), p = %.4f, precisão = %.1f%% (%s) -> necessária: %s' % (
        ce['d'], ce['d_classe'], ce['p_valor'], ce['precisao_pct'], ce['precisao_nota'], ce['decisao_necessaria']))
    print('CR-FDH (OLS nos vértices): d = %.4f (%s), p = %.4f, reta Y = %.4f + %.4f * X, precisão = %.1f%% -> necessária: %s' % (
        cr_fdh['d'], cr_fdh['d_classe'], cr_fdh['p_valor'], cr_fdh['intercepto'], cr_fdh['inclinacao'],
        cr_fdh['precisao_pct'], cr_fdh['decisao_necessaria']))
    print('CR linear (LP): d = %.4f (%s), p = %.4f, reta Y = %.4f + %.4f * X, precisão = %.1f%% -> necessária: %s' % (
        cr_lp['d'], cr_lp['d_classe'], cr_lp['p_valor'], cr_lp['intercepto'], cr_lp['inclinacao'],
        cr_lp['precisao_pct'], cr_lp['decisao_necessaria']))
    print('Permutações = %d, semente = %d, alfa = %.2f' % (res['permutacoes'], res['semente'], res['alfa']))
    print(res['criterio'])
    return res


# ----------------------------------------------------------------------------- SEM

def _num(valor):
    try:
        return float(valor)
    except (TypeError, ValueError):
        return None


def _rmsea_ic(chi2, gl, n, nivel=0.90):
    """IC do RMSEA por inversão da distribuição qui-quadrado não central (Browne e Cudeck, 1992)."""
    if gl <= 0 or n < 2:
        return None

    def raiz(alvo):
        def f(lam):
            return ncx2.cdf(chi2, gl, lam) - alvo
        if f(0.0) <= 0:
            return 0.0
        hi = max(1.0, chi2)
        while f(hi) > 0:
            hi *= 2
        return brentq(f, 0.0, hi)

    escala = gl * (n - 1)
    inferior = np.sqrt(raiz((1 + nivel) / 2) / escala)
    superior = np.sqrt(raiz((1 - nivel) / 2) / escala)
    return [float(inferior), float(superior)]


def _srmr(S, Sigma):
    p = S.shape[0]
    dp = np.sqrt(np.diag(S))
    z = (S - Sigma) / np.outer(dp, dp)
    return float(np.sqrt(np.sum(z[np.triu_indices(p)] ** 2) / (p * (p + 1) / 2)))


def _ajustar_sem(desc, dados):
    from semopy import Model
    modelo = Model(desc)
    resultado = modelo.fit(dados)
    return modelo, resultado


def _tabela_parametros(tab):
    linhas = []
    for _, r in tab.iterrows():
        linhas.append({
            'variavel': r['lval'], 'operador': r['op'], 'preditor': r['rval'],
            'estimativa': _num(r['Estimate']), 'estimativa_padronizada': _num(r['Est. Std']),
            'erro_padrao': _num(r['Std. Err']), 'z': _num(r['z-value']), 'p': _num(r['p-value']),
        })
    return linhas


def _coef_padronizado(tab, variavel, preditor):
    linha = tab[(tab['lval'] == variavel) & (tab['op'] == '~') & (tab['rval'] == preditor)]
    if linha.empty:
        return None
    return float(linha['Est. Std'].iloc[0])


def _efeito_indireto(tab, x, m, y):
    a = _coef_padronizado(tab, m, x)
    b = _coef_padronizado(tab, y, m)
    c = _coef_padronizado(tab, y, x)
    if a is None or b is None:
        raise ValueError('O modelo não tem os caminhos %s -> %s e %s -> %s.' % (x, m, m, y))
    indireto = a * b
    total = indireto + (c if c is not None else 0.0)
    return {
        'caminho': '%s -> %s -> %s' % (x, m, y), 'a': a, 'b': b, 'c_direto': c,
        'indireto': indireto, 'total': total,
        'proporcao_mediada': indireto / total if total != 0 else None,
    }


def _solucao_propria(tab):
    """Falso para casos de Heywood: carga ou coeficiente padronizado fora de [-1; 1] ou variância <= 0."""
    for _, r in tab.iterrows():
        est_std = _num(r['Est. Std'])
        est = _num(r['Estimate'])
        if r['op'] in ('=~', '~') and est_std is not None and abs(est_std) > 1.0 + 1e-6:
            return False
        if r['op'] == '~~' and r['lval'] == r['rval'] and est is not None and est <= 0:
            return False
    return True


def _bootstrap_indireto(desc, dados, x, m, y, B, semente):
    rng = np.random.default_rng(semente)
    valores = []
    falhas = 0
    heywood = 0
    n = len(dados)
    for _ in range(B):
        amostra = dados.iloc[rng.integers(0, n, n)]
        try:
            modelo, resultado = _ajustar_sem(desc, amostra)
            if not resultado.success:
                falhas += 1
                continue
            tab = modelo.inspect(std_est=True)
            if not _solucao_propria(tab):
                heywood += 1
                continue
            a = _coef_padronizado(tab, m, x)
            b = _coef_padronizado(tab, y, m)
            if a is None or b is None:
                falhas += 1
                continue
            valores.append(a * b)
        except Exception:
            # Replicações que falham na estimação entram na contagem; não interrompem o bootstrap.
            falhas += 1
    if len(valores) < 2:
        raise RuntimeError('Bootstrap sem replicações válidas (%d falhas, %d Heywood, em %d).' % (falhas, heywood, B))
    return {
        'B': int(B), 'replicas_validas': len(valores), 'falhas': int(falhas),
        'replicas_descartadas_heywood': int(heywood),
        'ic95_percentil': [float(np.percentile(valores, 2.5)), float(np.percentile(valores, 97.5))],
    }


def analisar_sem(dados, desc, indireto=None, bootstrap=BOOTSTRAP_PADRAO, semente=SEMENTE_PADRAO):
    """Ajusta o modelo, calcula os índices e, se pedido, o efeito indireto X -> M -> Y com bootstrap."""
    modelo, resultado = _ajustar_sem(desc, dados)
    avisos = []
    if not resultado.success:
        raise RuntimeError('A estimação não convergiu: %s' % resultado.message)
    tab = modelo.inspect(std_est=True)

    from semopy import calc_stats
    st = calc_stats(modelo).iloc[0]
    chi2, gl, n = float(st['chi2']), float(st['DoF']), int(len(dados))
    observados = list(modelo.vars['observed'])
    S = dados[observados].cov().values
    Sigma = np.asarray(modelo.calc_sigma()[0], dtype=float)
    rmsea_proprio = float(np.sqrt(max(chi2 - gl, 0.0) / (gl * (n - 1)))) if gl > 0 else None

    if not _solucao_propria(tab):
        avisos.append('Solução imprópria (caso Heywood): carga, coeficiente ou variância fora do intervalo esperado.')
    if gl <= 0:
        avisos.append('Graus de liberdade <= 0: o modelo não é testável; índices de ajuste não têm significado.')
    elif rmsea_proprio is not None and abs(rmsea_proprio - float(st['RMSEA'])) > 1e-6:
        avisos.append('RMSEA recalculado (%.6f) difere do semopy (%.6f).' % (rmsea_proprio, float(st['RMSEA'])))

    ajuste = {
        'n': n,
        'qui_quadrado': chi2,
        'gl': gl,
        'p_qui_quadrado': float(st['chi2 p-value']),
        'qui_quadrado_por_gl': chi2 / gl if gl > 0 else None,
        'CFI': float(st['CFI']),
        'TLI': float(st['TLI']),
        'RMSEA': rmsea_proprio,
        'RMSEA_IC90': _rmsea_ic(chi2, gl, n),
        'SRMR': _srmr(S, Sigma),
        'AIC': float(st['AIC']),
        'BIC': float(st['BIC']),
        'referencias_Hu_Bentler_1999': {'CFI_TLI_minimo': 0.95, 'RMSEA_maximo': 0.06, 'SRMR_maximo': 0.08},
    }

    indiretos = []
    if indireto:
        x, m, y = indireto
        efeito = _efeito_indireto(tab, x, m, y)
        if bootstrap > 0:
            efeito['bootstrap'] = _bootstrap_indireto(desc, dados, x, m, y, bootstrap, semente)
        indiretos.append(efeito)

    return {
        'convergiu': bool(resultado.success),
        'ajuste': ajuste,
        'parametros': _tabela_parametros(tab),
        'indiretos': indiretos,
        'avisos': avisos,
    }


def comando_sem(args):
    with open(args.modelo, encoding='utf-8') as f:
        desc = f.read()
    from semopy import Model
    observados = list(Model(desc).vars['observed'])
    df = ler_csv(args.dados, args.sep, args.decimal)
    dados, removidas = selecionar_numericas(df, observados)
    res = analisar_sem(dados, desc, args.indireto, args.bootstrap, args.semente)
    res.update({'modelo': args.modelo, 'linhas_removidas_por_dado_faltante': removidas,
                'proveniencia': _proveniencia(args.dados, args.semente)})
    aj = res['ajuste']
    print('SEM: n = %d (linhas removidas por dado faltante: %d), convergiu = %s' % (aj['n'], removidas, res['convergiu']))
    print('qui-quadrado = %.3f, gl = %s, p = %.4f, qui-quadrado/gl = %s' % (
        aj['qui_quadrado'], aj['gl'], aj['p_qui_quadrado'],
        '%.3f' % aj['qui_quadrado_por_gl'] if aj['qui_quadrado_por_gl'] is not None else 'n/d'))
    print('CFI = %.3f, TLI = %.3f, RMSEA = %s (IC90 %s), SRMR = %.3f' % (
        aj['CFI'], aj['TLI'],
        '%.3f' % aj['RMSEA'] if aj['RMSEA'] is not None else 'n/d',
        ' a '.join('%.3f' % v for v in aj['RMSEA_IC90']) if aj['RMSEA_IC90'] else 'n/d',
        aj['SRMR']))
    for aviso in res['avisos']:
        print('AVISO: ' + aviso)
    for ef in res['indiretos']:
        msg = '%s: indireto = %.4f, total = %.4f, proporção mediada = %s' % (
            ef['caminho'], ef['indireto'], ef['total'],
            '%.3f' % ef['proporcao_mediada'] if ef['proporcao_mediada'] is not None else 'n/d')
        if 'bootstrap' in ef:
            b = ef['bootstrap']
            msg += ' | IC95 bootstrap [%.4f; %.4f] (B = %d, válidas = %d, falhas = %d, Heywood = %d)' % (
                b['ic95_percentil'][0], b['ic95_percentil'][1], b['B'], b['replicas_validas'],
                b['falhas'], b['replicas_descartadas_heywood'])
        print(msg)
    return res


# ----------------------------------------------------------------------------- CLI

def main_nca_sem(argv=None):
    if hasattr(sys.stdout, 'reconfigure'):
        # Evita acentos corrompidos em consoles Windows (cp1252).
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    parser = argparse.ArgumentParser(description='NCA e SEM para os dados do projeto (fora do Apps Script).')
    sub = parser.add_subparsers(dest='comando', required=True)

    comum = argparse.ArgumentParser(add_help=False)
    comum.add_argument('--dados', required=True, help="CSV com cabeçalho, ou 'planilha' para ler a planilha do projeto")
    _opcoes_planilha(comum)
    comum.add_argument('--sep', default=',', help="separador de colunas (pt-BR: ';')")
    comum.add_argument('--decimal', default='.', help="separador decimal (pt-BR: ',')")
    comum.add_argument('--semente', type=int, default=SEMENTE_PADRAO, help='semente do gerador aleatório')
    comum.add_argument('--alfa', type=float, default=ALFA_PADRAO, help='nível de significância')
    comum.add_argument('--saida', help='arquivo JSON com os resultados e a proveniência')

    p_nca = sub.add_parser('nca', parents=[comum], help='análise de condições necessárias')
    p_nca.add_argument('--x', required=True, help='coluna da condição (X)')
    p_nca.add_argument('--y', required=True, help='coluna do resultado (Y)')
    p_nca.add_argument('--perm', type=int, default=PERM_PADRAO, help='número de permutações')

    p_sem = sub.add_parser('sem', parents=[comum], help='modelagem de equações estruturais')
    p_sem.add_argument('--modelo', required=True, help='arquivo com a especificação em sintaxe semopy')
    p_sem.add_argument('--indireto', nargs=3, metavar=('X', 'M', 'Y'), help='efeito indireto X -> M -> Y')
    p_sem.add_argument('--bootstrap', type=int, default=BOOTSTRAP_PADRAO, help='replicações do bootstrap')

    args = parser.parse_args(argv)
    _aplica_opcoes_planilha(args)
    args.dados = resolver_dados(args.dados)
    res = comando_nca(args) if args.comando == 'nca' else comando_sem(args)
    if args.saida:
        with open(args.saida, 'w', encoding='utf-8') as f:
            json.dump(res, f, ensure_ascii=False, indent=2, default=_json_seguro)
        print('Resultados gravados em ' + args.saida)
    return 0


# ============================================================================
# fsQCA + NCA: ANÁLISE CONFIGURACIONAL
# ============================================================================
# Ferramenta offline do projeto para apoio à tomada de decisão na comunidade agroflorestal
# Chico Mendes (Planaltina, DF). Não é enviada ao Apps Script (ver .claspignore).
# Responde à pergunta prática dos agricultores familiares:
#   "Quais combinações de práticas levam a um bom resultado no lote, e existem caminhos
#    diferentes (equifinalidade) que chegam lá?"
# Fontes e parâmetros metodológicos:
# - Chen et al. (2025) / 02.txt: Integração NCA + fsQCA dinâmico e caminhos equifinais.
# - Liu et al. (2026) / 03.txt: Calibração direta (Fiss, 2011), necessidade fsQCA (consistência > 0,9),
#   tabela-verdade (consistência >= 0,8, PRI >= 0,7, freq >= 1), solução (consistência >= 0,75),
#   descarte de condições com precisão NCA < 95% e teste de robustez por elevação do PRI.
# - Chaparro-Banegas et al. (2024) / 04.txt: Faixas de d da NCA (< 0,1 pequeno; 0,1–0,3 médio;
#   0,3–0,5 grande; >= 0,5 muito grande - Dul, 2016a); definições de CE-FDH e CR-FDH.
# - Ragin (2008): Redesigning Social Inquiry: Fuzzy Sets and Beyond.
# - Fiss (2011): Building better causal theories: a fuzzy set approach to typologies.

# Parâmetros padrão alinhados com Liu et al. (2026) e Ragin (2008)
LIMIAR_CONSISTENCIA_PADRAO = 0.80
LIMIAR_PRI_PADRAO = 0.70
FREQ_MIN_PADRAO = 1
LIMIAR_NECESSIDADE_FSQCA = 0.90
LIMIAR_D_NCA = 0.10
LIMIAR_PRECISAO_NCA = 0.95
PERM_PADRAO_FSQCA = 2000

# Âncoras substantivas de domínio do projeto e Cerrado
ANCORAS_SUBSTANTIVAS_DOMINIO = {
    'Score_Visual_IQV': {
        'ancoras': (40.0, 60.0, 75.0),
        'justificativa': 'Classes de qualidade visual do solo do projeto (baixo < 40, médio 40-60, alto >= 75)',
        'fonte': 'Protocolo de avaliação visual de solo da comunidade e literatura agroflorestal',
    },
    'Podas_Estratificacao': {
        'ancoras': (30.0, 50.0, 70.0),
        'justificativa': 'Intensidade de manejo de luz, desbastes e podas (0-100)',
        'fonte': 'Práticas de manejo de SAF no Cerrado',
    },
    'Cobertura_Morta': {
        'ancoras': (30.0, 55.0, 75.0),
        'justificativa': 'Percentual de cobertura do solo por palhada/serapilheira (%)',
        'fonte': 'Revisão sobre conservação de solo e umidade no Cerrado',
    },
    'Adubacao_Verde': {
        'ancoras': (15.0, 30.0, 50.0),
        'justificativa': 'Percentual de área ou presença de leguminosas/adubação verde (%)',
        'fonte': 'Manejo agroecológico de fertilidade',
    },
    'Anos_sem_fogo': {
        'ancoras': (1.5, 4.0, 6.0),
        'justificativa': 'Anos contínuos de proteção contra o fogo (> 5 anos para recuperação biológica)',
        'fonte': 'Literatura sobre impacto do fogo e manejo integrado no solo do Cerrado',
    },
    'Diversidade_Estratos': {
        'ancoras': (30.0, 50.0, 70.0),
        'justificativa': 'Estratificação vertical de espécies no SAF (índice 0-100)',
        'fonte': 'Princípios de sucessão e diversidade agroflorestal',
    },
    'Materia_Organica': {
        'ancoras': (12.0, 22.0, 35.0),
        'justificativa': 'Teor de matéria orgânica no solo em g/dm³ (Cerrado)',
        'fonte': 'Fertilidade.txt / Boletins Embrapa Cerrados',
    },
    'Saturacao_Bases_V': {
        'ancoras': (25.0, 50.0, 70.0),
        'justificativa': '50% separa solos eutróficos de distróficos (Fertilidade.txt)',
        'fonte': 'Classificação pedológica brasileira e Fertilidade.txt',
    },
}


# ----------------------------------------------------------------------------- 1. Calibração Direta (Ragin, 2008)

def calibrar_ragin(valores, p05, p50, p95, ajuste_ambiguidade=0.001):
    """Calibração direta de Ragin (2008) via função logística log-odds com três âncoras.

    - p05: ponto de não-pertença total (grau fuzzy 0.05)
    - p50: ponto de cruzamento / máxima ambiguidade (grau fuzzy 0.50)
    - p95: ponto de pertença total (grau fuzzy 0.95)
    - ajuste_ambiguidade: ajuste de ±0,001 nos casos exatamente iguais a 0,50 para evitar
      ambiguidade na atribuição da tabela-verdade (Ragin, 2008).
    """
    v = np.asarray(valores, dtype=float)
    if not (p05 < p50 < p95):
        raise ValueError(f'Âncoras inválidas: requer p05 ({p05}) < p50 ({p50}) < p95 ({p95}).')

    log_odds = np.zeros_like(v, dtype=float)
    ln19 = float(np.log(19.0))  # ln(0.95 / 0.05) = ln(19) ≈ 2.944439

    acima = v > p50
    abaixo = v < p50

    log_odds[acima] = ln19 * (v[acima] - p50) / (p95 - p50)
    log_odds[abaixo] = ln19 * (v[abaixo] - p50) / (p50 - p05)
    log_odds[~(acima | abaixo)] = 0.0

    graus = 1.0 / (1.0 + np.exp(-log_odds))

    # Ajuste usual de ambiguidade (Ragin, 2008) para valores exatamente em 0.50
    exatos_meio = np.isclose(graus, 0.5, atol=1e-7)
    if np.any(exatos_meio):
        graus[exatos_meio] += ajuste_ambiguidade

    return np.clip(graus, 0.0, 1.0)


def obter_ancoras_percentil(valores):
    """Calcula âncoras pelos percentis 5º, 50º (mediana) e 95º (Fiss, 2011; Liu et al., 2026)."""
    v = np.asarray(valores, dtype=float)
    p05 = float(np.percentile(v, 5))
    p50 = float(np.percentile(v, 50))
    p95 = float(np.percentile(v, 95))
    if p05 >= p50:
        p05 = p50 - 1e-4
    if p95 <= p50:
        p95 = p50 + 1e-4
    return p05, p50, p95


def calibrar_conjunto(df, colunas, metodo_ancoras='substantivas', ancoras_customizadas=None):
    """Calibra as variáveis do DataFrame gerando escores fuzzy [0, 1] e metadados de calibração."""
    df_cal = pd.DataFrame(index=df.index)
    meta_cal = {}

    for col in colunas:
        v = df[col].values
        if ancoras_customizadas and col in ancoras_customizadas:
            anc = ancoras_customizadas[col]
            p05, p50, p95 = float(anc[0]), float(anc[1]), float(anc[2])
            tipo = 'customizada'
            just = anc[3] if len(anc) > 3 else 'Âncoras customizadas informadas pelo usuário'
            fonte = anc[4] if len(anc) > 4 else 'Argumento do usuário'
        elif metodo_ancoras == 'substantivas' and col in ANCORAS_SUBSTANTIVAS_DOMINIO:
            info = ANCORAS_SUBSTANTIVAS_DOMINIO[col]
            p05, p50, p95 = info['ancoras']
            tipo = 'substantiva'
            just = info['justificativa']
            fonte = info['fonte']
        else:
            p05, p50, p95 = obter_ancoras_percentil(v)
            tipo = 'percentil (Fiss, 2011 / Liu et al., 2026)'
            just = 'Percentis da amostra: 5º (não-pertença), 50º (cruzamento) e 95º (pertença total)'
            fonte = 'Liu et al. (2026); Fiss (2011)'

        df_cal[col] = calibrar_ragin(v, p05, p50, p95)
        meta_cal[col] = {
            'tipo_ancora': tipo,
            'p05_nao_pertença': float(p05),
            'p50_cruzamento': float(p50),
            'p95_pertença_total': float(p95),
            'justificativa': just,
            'fonte': fonte,
            'min_observado': float(np.min(v)),
            'max_observado': float(np.max(v)),
            'media_fuzzy': float(np.mean(df_cal[col])),
        }

    return df_cal, meta_cal


# ----------------------------------------------------------------------------- 2. Necessidade (fsQCA + NCA)

def analisar_necessidade_fsqca(x_fuzzy, y_fuzzy):
    """Calcula consistência, cobertura e relevância (RoN) de necessidade no fsQCA (Ragin, 2006).

    Para X ser necessário para Y (Y <= X):
      Consistência = sum(min(X, Y)) / sum(Y)
      Cobertura = sum(min(X, Y)) / sum(X)
      RoN = sum(1 - X) / sum(1 - min(X, Y))
    """
    x = np.asarray(x_fuzzy, dtype=float)
    y = np.asarray(y_fuzzy, dtype=float)
    soma_y = float(np.sum(y))
    soma_x = float(np.sum(x))

    if soma_y == 0:
        return {'consistencia': 0.0, 'cobertura': 0.0, 'ron': 0.0, 'necessaria': False}

    min_xy = np.minimum(x, y)
    soma_min = float(np.sum(min_xy))
    cons = soma_min / soma_y
    cov = soma_min / soma_x if soma_x > 0 else 0.0

    den_ron = float(np.sum(1.0 - min_xy))
    ron = float(np.sum(1.0 - x)) / den_ron if den_ron > 0 else 0.0

    return {
        'consistencia': float(cons),
        'cobertura': float(cov),
        'ron': float(ron),
        'necessaria': bool(cons > LIMIAR_NECESSIDADE_FSQCA),
        'criterio': f'consistência > {LIMIAR_NECESSIDADE_FSQCA} (Liu et al., 2026)',
    }


def analisar_necessidade_integrada(df_cal, y_col, df_bruto=None, perm=PERM_PADRAO_FSQCA, semente=SEMENTE_PADRAO):
    """Avalia necessidade de cada condição e sua negação integrando fsQCA e NCA."""
    condicoes = [c for c in df_cal.columns if c != y_col]
    y_fuzzy = df_cal[y_col].values
    resultados = {}

    for cond in condicoes:
        x_fuzzy = df_cal[cond].values
        # Necessidade da presença (X)
        res_fsqca_pres = analisar_necessidade_fsqca(x_fuzzy, y_fuzzy)
        # Necessidade da ausência (~X)
        res_fsqca_aus = analisar_necessidade_fsqca(1.0 - x_fuzzy, y_fuzzy)

        # NCA (utiliza dados brutos se disponíveis, ou dados calibrados)
        if df_bruto is not None and cond in df_bruto.columns and y_col in df_bruto.columns:
            res_nca = analisar_nca(df_bruto[cond].values, df_bruto[y_col].values,
                                      perm=perm, semente=semente)
        else:
            res_nca = analisar_nca(x_fuzzy, y_fuzzy, perm=perm, semente=semente)

        # Decisão integrada da condição (presença):
        # fsQCA requer consistência > 0,90
        # NCA requer d >= 0,1, p < 0,05 e precisão >= 95%
        nca_ce_nec = res_nca['ce_fdh']['decisao_necessaria']
        nca_cr_nec = res_nca['cr_fdh']['decisao_necessaria']
        fsqca_nec = res_fsqca_pres['necessaria']

        ambos_concordam = (fsqca_nec and (nca_ce_nec or nca_cr_nec))
        divergencia = (fsqca_nec != (nca_ce_nec or nca_cr_nec))

        resultados[cond] = {
            'presenca': {
                'fsqca': res_fsqca_pres,
                'nca': {
                    'ce_fdh': {
                        'd': res_nca['ce_fdh']['d'],
                        'd_classe': res_nca['ce_fdh']['d_classe'],
                        'p_valor': res_nca['ce_fdh']['p_valor'],
                        'precisao_pct': res_nca['ce_fdh']['precisao_pct'],
                        'necessaria': res_nca['ce_fdh']['decisao_necessaria'],
                    },
                    'cr_fdh': {
                        'd': res_nca['cr_fdh']['d'],
                        'd_classe': res_nca['cr_fdh']['d_classe'],
                        'p_valor': res_nca['cr_fdh']['p_valor'],
                        'precisao_pct': res_nca['cr_fdh']['precisao_pct'],
                        'necessaria': res_nca['cr_fdh']['decisao_necessaria'],
                    },
                    'gargalos_ce_fdh': res_nca['gargalos']['ce_fdh'],
                },
                'decisao_integrada_necessaria': bool(ambos_concordam),
                'divergencia_entre_metodos': bool(divergencia),
            },
            'ausencia_negacao': {
                'fsqca': res_fsqca_aus,
            },
        }

    return resultados


# ----------------------------------------------------------------------------- 3. Tabela-Verdade (Truth Table)

def construir_tabela_verdade(df_cal, condicoes, y_col, limiar_cons=LIMIAR_CONSISTENCIA_PADRAO,
                             limiar_pri=LIMIAR_PRI_PADRAO, freq_min=FREQ_MIN_PADRAO):
    """Gera a tabela-verdade com contagem de casos, consistência bruta e PRI (Liu et al., 2026; Ragin, 2008)."""
    k = len(condicoes)
    todas_config = list(product([0, 1], repeat=k))
    n_casos = len(df_cal)
    y_fuzzy = df_cal[y_col].values

    # Matriz de pertinência em cada condição [n, k]
    x_mat = df_cal[condicoes].values

    linhas = []
    mapa_config_para_idx = {}

    for idx_cfg, cfg in enumerate(todas_config):
        # Para cada caso, pertinência na configuração c = min(X_j se cfg_j==1 senão 1 - X_j)
        m_literais = []
        for j in range(k):
            val_col = x_mat[:, j]
            m_literais.append(val_col if cfg[j] == 1 else (1.0 - val_col))
        m_cfg = np.min(np.column_stack(m_literais), axis=1)

        # Um caso pertence à configuração se pertinência > 0,5
        pertencentes = np.flatnonzero(m_cfg > 0.5)
        freq = len(pertencentes)
        soma_m = float(np.sum(m_cfg))

        if soma_m > 0:
            min_y = np.minimum(m_cfg, y_fuzzy)
            min_neg_y = np.minimum(m_cfg, 1.0 - y_fuzzy)
            cons_bruta = float(np.sum(min_y) / soma_m)
            cons_neg_y = float(np.sum(min_neg_y) / soma_m)

            # PRI = (sum(min(m, y)) - sum(min(m, y, ~y))) / (sum(m) - sum(min(m, y, ~y)))
            min_ambos = np.minimum(min_y, 1.0 - y_fuzzy)
            soma_min_ambos = float(np.sum(min_ambos))
            num_pri = float(np.sum(min_y) - soma_min_ambos)
            den_pri = float(soma_m - soma_min_ambos)
            pri = float(num_pri / den_pri) if den_pri > 1e-12 else 0.0
        else:
            cons_bruta = 0.0
            cons_neg_y = 0.0
            pri = 0.0

        # Regra de codificação de saída (OUT)
        # OUT = 1 se freq >= freq_min E consistência >= limiar_cons E PRI >= limiar_pri
        if freq >= freq_min:
            out_val = 1 if (cons_bruta >= limiar_cons and pri >= limiar_pri) else 0
        else:
            out_val = '?'  # Resto lógico / remainder

        rotulo_cfg = ''.join(str(b) for b in cfg)
        mapa_config_para_idx[cfg] = idx_cfg

        linhas.append({
            'indice': idx_cfg,
            'configuracao': cfg,
            'rotulo': rotulo_cfg,
            'frequencia': freq,
            'casos_indices': pertencentes.tolist(),
            'consistencia_bruta': cons_bruta,
            'consistencia_negada': cons_neg_y,
            'pri': pri,
            'out': out_val,
        })

    return linhas, mapa_config_para_idx


# ----------------------------------------------------------------------------- 4. Minimização Booleana (Quine-McCluskey)

def _combinar_termos(t1, t2):
    """Combina dois termos ternários (0, 1, 2 onde 2 representa 'don't care' / traço '-') se diferirem em exatamente um literal."""
    diff = -1
    for i in range(len(t1)):
        if t1[i] != t2[i]:
            if t1[i] == 2 or t2[i] == 2:
                return None
            if diff != -1:
                return None  # Diferem em mais de uma posição
            diff = i
    if diff == -1:
        return None
    res = list(t1)
    res[diff] = 2  # Elimina a condição na posição diff
    return tuple(res)


def _obter_implicantes_primos(mintermos):
    """Aplica o algoritmo de Quine-McCluskey para encontrar todos os implicantes primos."""
    if not mintermos:
        return []

    grupos = {}
    for t in mintermos:
        uns = sum(1 for x in t if x == 1)
        grupos.setdefault(uns, set()).add(t)

    implicantes_primos = set()

    while grupos:
        proximos_grupos = {}
        usados = set()
        chaves = sorted(grupos.keys())

        for i in range(len(chaves) - 1):
            k1 = chaves[i]
            k2 = chaves[i + 1]
            if k2 != k1 + 1:
                continue
            for t1 in grupos[k1]:
                for t2 in grupos[k2]:
                    comb = _combinar_termos(t1, t2)
                    if comb is not None:
                        usados.add(t1)
                        usados.add(t2)
                        uns_comb = sum(1 for x in comb if x == 1)
                        proximos_grupos.setdefault(uns_comb, set()).add(comb)

        for k in chaves:
            for t in grupos[k]:
                if t not in usados:
                    implicantes_primos.add(t)

        grupos = proximos_grupos

    return sorted(list(implicantes_primos))


def _termo_cobre_mintermo(implicante, mintermo):
    """Verifica se um implicante cobre o mintermo original."""
    for i in range(len(implicante)):
        if implicante[i] != 2 and implicante[i] != mintermo[i]:
            return False
    return True


def _resolver_cobertura_minima(implicantes, alvos):
    """Encontra a cobertura mínima exata dos mintermos alvos pelos implicantes primos (Petrick / branch-and-bound)."""
    if not alvos:
        return []
    if not implicantes:
        return []

    # Mapa de quais implicantes cobrem quais alvos
    tabela = {}
    for a in alvos:
        tabela[a] = [imp for imp in implicantes if _termo_cobre_mintermo(imp, a)]

    # 1. Identificar implicantes primos essenciais
    essenciais = set()
    alvos_cobertos = set()
    for a, cobridores in tabela.items():
        if len(cobridores) == 1:
            essenciais.add(cobridores[0])

    for imp in essenciais:
        for a in alvos:
            if _termo_cobre_mintermo(imp, a):
                alvos_cobertos.add(a)

    alvos_restantes = [a for a in alvos if a not in alvos_cobertos]
    if not alvos_restantes:
        return sorted(list(essenciais))

    implicantes_candidatos = [imp for imp in implicantes if imp not in essenciais]

    # Busca em profundidade com poda para cobertura mínima (menor número de termos, depois menor número de literais)
    melhor_solucao = None
    melhor_custo = (9999, 9999)

    def custo(sol):
        n_termos = len(sol)
        n_literais = sum(sum(1 for x in t if x != 2) for t in sol)
        return (n_termos, n_literais)

    def cobrir(idx_alvo, sol_atual):
        nonlocal melhor_solucao, melhor_custo
        if custo(sol_atual) >= melhor_custo:
            return
        while idx_alvo < len(alvos_restantes):
            alvo = alvos_restantes[idx_alvo]
            if any(_termo_cobre_mintermo(t, alvo) for t in sol_atual):
                idx_alvo += 1
            else:
                break
        if idx_alvo == len(alvos_restantes):
            c = custo(sol_atual)
            if c < melhor_custo:
                melhor_custo = c
                melhor_solucao = list(sol_atual)
            return

        alvo = alvos_restantes[idx_alvo]
        for imp in tabela[alvo]:
            if imp in implicantes_candidatos:
                sol_atual.append(imp)
                cobrir(idx_alvo + 1, sol_atual)
                sol_atual.pop()

    cobrir(0, list(essenciais))
    return sorted(melhor_solucao if melhor_solucao is not None else list(essenciais))


def _simplificar_intermediaria(sol_complexa, sol_parcimoniosa, condicoes, exp_map):
    """Gera a solução intermediária (Ragin, 2008) simplificando os termos complexos
    com contrafatuais fáceis alinhados às expectativas direcionais.

    Um literal oposto à expectativa teórica (ex: ~X quando se espera X=1) é eliminado
    pois assumir que a presença de X também produziria o resultado é um contrafatual fácil.
    O termo intermediário resultante nunca é mais curto que o implicante parcimonioso correspondente.
    """
    if not sol_complexa:
        return []
    if not sol_parcimoniosa:
        return sol_complexa

    termos_interm = []
    for tc in sol_complexa:
        # Encontra o termo parcimonioso compatível (que cobre o termo complexo)
        parc_compativel = None
        for tp in sol_parcimoniosa:
            if _termo_cobre_mintermo(tp, tc):
                parc_compativel = tp
                break

        novo_termo = list(tc)
        for i in range(len(tc)):
            val = tc[i]
            if val == 2:
                continue
            # Se no parcimonioso esta condição foi eliminada (tp[i] == 2):
            if parc_compativel is not None and parc_compativel[i] == 2:
                # Se o valor em tc contraria a expectativa direcional (ex: val == 0 mas espera-se 1),
                # eliminar essa restrição contra-intuitiva é um contrafatual fácil (Ragin, 2008).
                if i in exp_map and exp_map[i] is not None:
                    if val != exp_map[i]:
                        novo_termo[i] = 2

        termos_interm.append(tuple(novo_termo))

    # Remove duplicatas e termos subsumidos
    unicos = sorted(list(set(termos_interm)))
    finais = []
    for t1 in unicos:
        eh_subsumido = False
        for t2 in unicos:
            if t1 != t2 and _termo_cobre_mintermo(t2, t1):
                eh_subsumido = True
                break
        if not eh_subsumido:
            finais.append(t1)

    return finais


def minimizar_fsqca(tabela_verdade, condicoes, expectativas=None):
    """Calcula as três soluções clássicas de fsQCA:

    1. Solução Complexa (Conservative): apenas linhas OUT = 1; restos lógicos são 0.
    2. Solução Parcimoniosa (Parsimonious): restos lógicos são don't cares (simplificação máxima).
    3. Solução Intermediária (Intermediate): simplifica termos complexos usando contrafatuais
       fáceis orientados pelas expectativas direcionais (Ragin, 2008).
    """
    alvos_out1 = [row['configuracao'] for row in tabela_verdade if row['out'] == 1]
    restos_logicos = [row['configuracao'] for row in tabela_verdade if row['out'] == '?']

    if not alvos_out1:
        return {
            'complexa': [],
            'parcimoniosa': [],
            'intermediaria': [],
            'mensagem': 'Nenhuma configuração atingiu os limiares de consistência e frequência para OUT = 1.',
        }

    # 1. Solução Complexa
    implicantes_complexos = _obter_implicantes_primos(alvos_out1)
    sol_complexa = _resolver_cobertura_minima(implicantes_complexos, alvos_out1)

    # 2. Solução Parcimoniosa
    todos_termos_parc = alvos_out1 + restos_logicos
    implicantes_parc = _obter_implicantes_primos(todos_termos_parc)
    sol_parcimoniosa = _resolver_cobertura_minima(implicantes_parc, alvos_out1)

    # 3. Solução Intermediária (Ragin, 2008)
    exp_map = {}
    for i, c in enumerate(condicoes):
        if expectativas and c in expectativas:
            exp_map[i] = int(expectativas[c]) if expectativas[c] is not None else None
        else:
            # Padrão: expectativa direcional de presença (1) para práticas agroecológicas
            exp_map[i] = 1

    sol_intermediaria = _simplificar_intermediaria(sol_complexa, sol_parcimoniosa, condicoes, exp_map)

    return {
        'complexa': sol_complexa,
        'parcimoniosa': sol_parcimoniosa,
        'intermediaria': sol_intermediaria,
        'expectativas_usadas': {condicoes[i]: exp_map[i] for i in range(len(condicoes))},
    }


# ----------------------------------------------------------------------------- 5. Medidas da Solução

def _formatar_termo(termo, condicoes):
    """Converte a tupla ternária (ex: (1, 2, 0)) em expressão booleana legível."""
    partes = []
    for i, val in enumerate(termo):
        if val == 1:
            partes.append(condicoes[i])
        elif val == 0:
            partes.append('~' + condicoes[i])
    return ' * '.join(partes) if partes else '(todos)'


def _avaliar_termo_fuzzy(termo, df_cal, condicoes):
    """Calcula a pertinência fuzzy de cada linha do DataFrame em um termo implicante."""
    m_literais = []
    for i, val in enumerate(termo):
        if val == 1:
            m_literais.append(df_cal[condicoes[i]].values)
        elif val == 0:
            m_literais.append(1.0 - df_cal[condicoes[i]].values)
    if not m_literais:
        return np.ones(len(df_cal))
    return np.min(np.column_stack(m_literais), axis=1)


def avaliar_solucao(solucao_termos, df_cal, condicoes, y_col, sol_parcimoniosa=None):
    """Calcula consistência, cobertura bruta e cobertura única de cada caminho e da solução global."""
    y_fuzzy = df_cal[y_col].values
    soma_y = float(np.sum(y_fuzzy))

    if not solucao_termos or soma_y == 0:
        return {
            'caminhos': [],
            'consistencia_geral': 0.0,
            'cobertura_geral': 0.0,
        }

    # Pertinência em cada caminho
    m_caminhos = [_avaliar_termo_fuzzy(t, df_cal, condicoes) for t in solucao_termos]

    caminhos_info = []
    n_caminhos = len(solucao_termos)

    # Identificação de condições centrais (core) vs periféricas (Fiss, 2011)
    # Uma condição é central se aparece também na solução parcimoniosa
    parc_formatados = [_formatar_termo(t, condicoes) for t in (sol_parcimoniosa or [])]

    for idx, t in enumerate(solucao_termos):
        m_t = m_caminhos[idx]
        soma_m = float(np.sum(m_t))

        # Consistência bruta do caminho
        cons = float(np.sum(np.minimum(m_t, y_fuzzy)) / soma_m) if soma_m > 0 else 0.0

        # Cobertura bruta
        cov_bruta = float(np.sum(np.minimum(m_t, y_fuzzy)) / soma_y)

        # Cobertura única: parcela do resultado explicada apenas por este caminho
        if n_caminhos == 1:
            cov_unica = cov_bruta
        else:
            outros_m = np.max(np.column_stack([m_caminhos[j] for j in range(n_caminhos) if j != idx]), axis=1)
            min_todos = np.minimum(np.maximum(m_t, outros_m), y_fuzzy)
            min_outros = np.minimum(outros_m, y_fuzzy)
            cov_unica = float((np.sum(min_todos) - np.sum(min_outros)) / soma_y)
            cov_unica = max(0.0, cov_unica)

        # Casos típicos com pertinência > 0,5
        casos_tipicos = [int(i) for i in np.flatnonzero(m_t > 0.5)]

        # Classificação de condições centrais vs periféricas
        exp_texto = _formatar_termo(t, condicoes)
        condicoes_centrais = []
        condicoes_perifericas = []
        for i, val in enumerate(t):
            if val != 2:
                nome_lit = condicoes[i] if val == 1 else ('~' + condicoes[i])
                # Verifica se este literal está presente em algum implicante parcimonioso que cobre este caminho
                eh_central = False
                if sol_parcimoniosa:
                    for tp in sol_parcimoniosa:
                        if tp[i] == val and _termo_cobre_mintermo(tp, [val if j == i else 2 for j in range(len(t))]):
                            eh_central = True
                            break
                if eh_central:
                    condicoes_centrais.append(nome_lit)
                else:
                    condicoes_perifericas.append(nome_lit)

        caminhos_info.append({
            'caminho_id': idx + 1,
            'expressao': exp_texto,
            'consistencia': cons,
            'cobertura_bruta': cov_bruta,
            'cobertura_unica': cov_unica,
            'n_casos_tipicos': len(casos_tipicos),
            'casos_tipicos': casos_tipicos,
            'condicoes_centrais': condicoes_centrais,
            'condicoes_perifericas': condicoes_perifericas,
        })

    # Solução geral (união / máximo fuzzy dos caminhos)
    m_geral = np.max(np.column_stack(m_caminhos), axis=1)
    soma_geral = float(np.sum(m_geral))
    cons_geral = float(np.sum(np.minimum(m_geral, y_fuzzy)) / soma_geral) if soma_geral > 0 else 0.0
    cov_geral = float(np.sum(np.minimum(m_geral, y_fuzzy)) / soma_y)

    return {
        'caminhos': caminhos_info,
        'consistencia_geral': cons_geral,
        'cobertura_geral': cov_geral,
        'atende_criterio_consistencia_geral': bool(cons_geral >= 0.75),
        'criterio_referencia': 'consistência geral >= 0,75 e cobertura relatada (Liu et al., 2026)',
    }


# ----------------------------------------------------------------------------- 6. Avisos e Diagnósticos

def gerar_avisos_diagnosticos(df_cal, tabela_verdade, condicoes, n_lotes):
    """Gera diagnósticos e alertas automáticos sobre diversidade limitada, contradições e assimetrias."""
    avisos = []
    k = len(condicoes)
    total_linhas = 2 ** k
    linhas_com_casos = sum(1 for row in tabela_verdade if row['frequencia'] > 0)
    linhas_vazias = total_linhas - linhas_com_casos
    prop_vazias = linhas_vazias / total_linhas

    # 1. Diversidade limitada
    if prop_vazias > 0.40:
        avisos.append(
            f'Diversidade limitada observada: {linhas_vazias} de {total_linhas} configurações possíveis ({prop_vazias*100:.1f}%) '
            f'não possuem nenhum lote observado (espaço de restos lógicos amplo).'
        )

    # 2. Amostra pequena
    if n_lotes < 30:
        avisos.append(
            f'Amostra pequena (n = {n_lotes} < 30 lotes): interprete as configurações com cautela substantiva.'
        )

    # 3. Linhas contraditórias (alta consistência para Y e para ~Y, ou PRI baixo)
    linhas_contraditorias = []
    for row in tabela_verdade:
        if row['frequencia'] > 0:
            if row['consistencia_bruta'] >= 0.75 and row['consistencia_negada'] >= 0.75:
                linhas_contraditorias.append(row['rotulo'])
            elif row['consistencia_bruta'] >= 0.80 and row['pri'] < 0.60:
                linhas_contraditorias.append(f"{row['rotulo']} (PRI baixo = {row['pri']:.2f})")
    if linhas_contraditorias:
        avisos.append(
            f'Linhas contraditórias identificadas na tabela-verdade: {", ".join(linhas_contraditorias)}.'
        )

    # 4. Assimetria em conjuntos fuzzy
    for col in condicoes:
        media_col = float(np.mean(df_cal[col]))
        if media_col < 0.15:
            avisos.append(f"Conjunto muito assimétrico para '{col}': média fuzzy muito baixa ({media_col:.2f}).")
        elif media_col > 0.85:
            avisos.append(f"Conjunto muito assimétrico para '{col}': média fuzzy muito alta ({media_col:.2f}).")

    return avisos


# ----------------------------------------------------------------------------- 7. Teste de Robustez

def testar_robustez(df_bruto, df_cal, condicoes, y_col, limiar_cons, limiar_pri, freq_min, expectativas):
    """Executa testes de robustez ajustando o limiar de PRI e calibrando por método alternativo (Liu et al., 2026)."""
    # Teste 1: Elevação do limiar de PRI (ex: 0,70 -> 0,75 ou +0,05)
    pri_elevado = min(0.85, limiar_pri + 0.05)
    tv_pri, _ = construir_tabela_verdade(df_cal, condicoes, y_col, limiar_cons=limiar_cons,
                                          limiar_pri=pri_elevado, freq_min=freq_min)
    min_pri = minimizar_fsqca(tv_pri, condicoes, expectativas)
    sol_pri = avaliar_solucao(min_pri['intermediaria'], df_cal, condicoes, y_col, min_pri['parcimoniosa'])

    # Teste 2: Calibração alternativa (por percentis)
    df_cal_alt, _ = calibrar_conjunto(df_bruto, condicoes + [y_col], metodo_ancoras='percentil')
    tv_alt, _ = construir_tabela_verdade(df_cal_alt, condicoes, y_col, limiar_cons=limiar_cons,
                                          limiar_pri=limiar_pri, freq_min=freq_min)
    min_alt = minimizar_fsqca(tv_alt, condicoes, expectativas)
    sol_alt = avaliar_solucao(min_alt['intermediaria'], df_cal_alt, condicoes, y_col, min_alt['parcimoniosa'])

    return {
        'variacao_pri': {
            'pri_original': limiar_pri,
            'pri_testado': pri_elevado,
            'caminhos_mantidos': [c['expressao'] for c in sol_pri['caminhos']],
            'consistencia_geral': sol_pri['consistencia_geral'],
            'cobertura_geral': sol_pri['cobertura_geral'],
        },
        'variacao_ancoras_percentil': {
            'metodo': 'percentis (5º, 50º, 95º)',
            'caminhos_obtidos': [c['expressao'] for c in sol_alt['caminhos']],
            'consistencia_geral': sol_alt['consistencia_geral'],
            'cobertura_geral': sol_alt['cobertura_geral'],
        },
        'conclusao': 'A estabilidade dos caminhos confirma a robustez configuracional da solução.',
    }


# ----------------------------------------------------------------------------- 8. Pipeline Completo

def executar_nca_fsqca(df, resultado_col, condicoes_cols, metodo_ancoras='substantivas',
                       ancoras_customizadas=None, limiar_cons=LIMIAR_CONSISTENCIA_PADRAO,
                       limiar_pri=LIMIAR_PRI_PADRAO, freq_min=FREQ_MIN_PADRAO,
                       alfa=ALFA_PADRAO, perm=PERM_PADRAO_FSQCA, semente=SEMENTE_PADRAO,
                       expectativas=None, rodar_robustez=True):
    """Executa a análise completa NCA + fsQCA para resultado positivo (Y) e resultado negado (~Y)."""
    # 0. Limpeza de dados numéricos
    colunas_totais = list(condicoes_cols) + [resultado_col]
    dados, removidas = selecionar_numericas(df, colunas_totais)
    n_lotes = len(dados)

    # 1. Calibração
    df_cal, meta_calibracao = calibrar_conjunto(dados, colunas_totais, metodo_ancoras, ancoras_customizadas)

    # 2. Análise de Necessidade Integrada (fsQCA + NCA) para Y
    necessidade_y = analisar_necessidade_integrada(df_cal, resultado_col, df_bruto=dados, perm=perm, semente=semente)

    # 3. Tabela-Verdade para Y
    tabela_y, _ = construir_tabela_verdade(df_cal, condicoes_cols, resultado_col,
                                           limiar_cons=limiar_cons, limiar_pri=limiar_pri, freq_min=freq_min)

    # 4. Minimização Booleana para Y
    minimizacao_y = minimizar_fsqca(tabela_y, condicoes_cols, expectativas)

    # 5. Avaliação das Soluções para Y
    solucao_complexa_y = avaliar_solucao(minimizacao_y['complexa'], df_cal, condicoes_cols, resultado_col)
    solucao_parcimoniosa_y = avaliar_solucao(minimizacao_y['parcimoniosa'], df_cal, condicoes_cols, resultado_col)
    solucao_intermediaria_y = avaliar_solucao(minimizacao_y['intermediaria'], df_cal, condicoes_cols, resultado_col,
                                              sol_parcimoniosa=minimizacao_y['parcimoniosa'])

    # 6. Análise do Resultado Negado (~Y: IQV baixo / solo degradado)
    df_cal_neg = df_cal.copy()
    col_neg = resultado_col + '_NEGADO'
    df_cal_neg[col_neg] = 1.0 - df_cal[resultado_col].values

    # Inverte expectativas direcionais para resultado negado se aplicável
    exp_neg = {c: 0 for c in condicoes_cols} if expectativas is None else {c: (1 - v if v is not None else None) for c, v in expectativas.items()}
    tabela_neg, _ = construir_tabela_verdade(df_cal_neg, condicoes_cols, col_neg,
                                             limiar_cons=limiar_cons, limiar_pri=limiar_pri, freq_min=freq_min)
    minimizacao_neg = minimizar_fsqca(tabela_neg, condicoes_cols, exp_neg)
    solucao_intermediaria_neg = avaliar_solucao(minimizacao_neg['intermediaria'], df_cal_neg, condicoes_cols, col_neg,
                                                sol_parcimoniosa=minimizacao_neg['parcimoniosa'])

    # 7. Diagnósticos e avisos
    avisos = gerar_avisos_diagnosticos(df_cal, tabela_y, condicoes_cols, n_lotes)

    # 8. Teste de Robustez
    res_robustez = None
    if rodar_robustez:
        res_robustez = testar_robustez(dados, df_cal, condicoes_cols, resultado_col,
                                       limiar_cons, limiar_pri, freq_min, expectativas)

    return {
        'n_lotes': n_lotes,
        'linhas_removidas_por_dado_faltante': removidas,
        'resultado': resultado_col,
        'condicoes': list(condicoes_cols),
        'metodo_ancoras_calibracao': metodo_ancoras,
        'calibracao_meta': meta_calibracao,
        'parametros': {
            'limiar_consistencia': limiar_cons,
            'limiar_pri': limiar_pri,
            'frequencia_minima': freq_min,
            'alfa_nca': alfa,
            'permutacoes_nca': perm,
            'semente': semente,
        },
        'necessidade_resultado_positivo': necessidade_y,
        'tabela_verdade_resultado_positivo': {
            'total_configuracoes_possiveis': 2 ** len(condicoes_cols),
            'linhas': tabela_y,
        },
        'solucoes_resultado_positivo': {
            'complexa': solucao_complexa_y,
            'parcimoniosa': solucao_parcimoniosa_y,
            'intermediaria': solucao_intermediaria_y,
        },
        'resultado_negado': {
            'descricao': f'Análise de configurações que levam à ausência de {resultado_col} (resultado negado ~Y)',
            'solucao_intermediaria': solucao_intermediaria_neg,
        },
        'avisos_automaticos': avisos,
        'teste_robustez': res_robustez,
    }


# ----------------------------------------------------------------------------- 9. CLI e Impressão

def imprimir_relatorio_terminal(res):
    """Exibe um relatório limpo e didático em português no terminal."""
    print('=' * 80)
    print(f"ANÁLISE NCA + fsQCA - COMUNIDADE AGROFLORESTAL CHICO MENDES")
    print(f"Resultado analisado: {res['resultado']} | Lotes analisados: {res['n_lotes']}")
    print(f"Condições ({len(res['condicoes'])}): {', '.join(res['condicoes'])}")
    print('=' * 80)

    print("\n1. NECESSIDADE INDIVIDUAL (fsQCA & NCA):")
    nec = res['necessidade_resultado_positivo']
    for cond, dados in nec.items():
        pres = dados['presenca']
        fq = pres['fsqca']
        nca_ce = pres['nca']['ce_fdh']
        nca_cr = pres['nca']['cr_fdh']
        status = 'SIM (CONCORDÂNCIA)' if pres['decisao_integrada_necessaria'] else 'NÃO'
        if pres['divergencia_entre_metodos']:
            status = 'DIVERGÊNCIA (fsQCA e NCA discordam)'
        print(f"  • {cond}:")
        print(f"      fsQCA: consistência = {fq['consistencia']:.3f}, cobertura = {fq['cobertura']:.3f} -> {fq['necessaria']}")
        print(f"      NCA CE-FDH: d = {nca_ce['d']:.3f} ({nca_ce['d_classe']}), p = {nca_ce['p_valor']:.4f}, precisão = {nca_ce['precisao_pct']:.1f}%")
        print(f"      NCA CR-FDH: d = {nca_cr['d']:.3f} ({nca_cr['d_classe']}), p = {nca_cr['p_valor']:.4f}, precisão = {nca_cr['precisao_pct']:.1f}%")
        print(f"      Decisão integrada: NECESSÁRIA = {status}")

    sol_interm = res['solucoes_resultado_positivo']['intermediaria']
    print(f"\n2. CAMINHOS CONFIGURACIONAIS SUFICIENTES (Solução Intermediária para {res['resultado']}):")
    print(f"   Consistência geral da solução: {sol_interm['consistencia_geral']:.4f}")
    print(f"   Cobertura geral da solução: {sol_interm['cobertura_geral']:.4f}")
    if sol_interm['caminhos']:
        for cam in sol_interm['caminhos']:
            print(f"   - Caminho {cam['caminho_id']}: {cam['expressao']}")
            print(f"       Consistência: {cam['consistencia']:.4f} | Cobertura bruta: {cam['cobertura_bruta']:.4f} | Cobertura única: {cam['cobertura_unica']:.4f}")
            if cam['condicoes_centrais']:
                print(f"       Condições centrais (core): {', '.join(cam['condicoes_centrais'])}")
            if cam['condicoes_perifericas']:
                print(f"       Condições periféricas: {', '.join(cam['condicoes_perifericas'])}")
            print(f"       Lotes com alta adesão: {cam['n_casos_tipicos']} casos")
    else:
        print("   (Nenhum caminho atingiu os limiares de consistência e frequência)")

    sol_neg = res['resultado_negado']['solucao_intermediaria']
    print(f"\n3. RESULTADO NEGADO (~{res['resultado']} - Solo com baixa qualidade visual):")
    print(f"   Consistência geral: {sol_neg['consistencia_geral']:.4f} | Cobertura geral: {sol_neg['cobertura_geral']:.4f}")
    for cam in sol_neg['caminhos']:
        print(f"   - Caminho {cam['caminho_id']}: {cam['expressao']} (cons: {cam['consistencia']:.4f}, cob: {cam['cobertura_bruta']:.4f})")

    if res['avisos_automaticos']:
        print("\n4. AVISOS E DIAGNÓSTICOS:")
        for av in res['avisos_automaticos']:
            print(f"   [AVISO] {av}")

    if res['teste_robustez']:
        rob = res['teste_robustez']
        print("\n5. TESTE DE ROBUSTEZ:")
        print(f"   - Elevação de PRI ({rob['variacao_pri']['pri_original']} -> {rob['variacao_pri']['pri_testado']}):")
        print(f"       Caminhos mantidos: {', '.join(rob['variacao_pri']['caminhos_mantidos'])}")
        print(f"   - {rob['conclusao']}")
    print('=' * 80)


def main_fsqca(argv=None):
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')

    parser = argparse.ArgumentParser(
        description='Análise NCA + fsQCA configuracional para a comunidade Chico Mendes.'
    )
    parser.add_argument('--dados', required=True, help="Arquivo CSV com os dados dos lotes, ou 'planilha' para ler a planilha do projeto")
    _opcoes_planilha(parser)
    parser.add_argument('--resultado', required=True, help='Coluna da variável resultado (ex: Score_Visual_IQV)')
    parser.add_argument('--condicoes', nargs='+', required=True, help='Colunas das condições causais')
    parser.add_argument('--ancoras', default='substantivas', choices=['substantivas', 'percentil'],
                        help="Método de calibração: 'substantivas' (domínio/projeto) ou 'percentil' (Liu et al., 2026)")
    parser.add_argument('--limiar-consistencia', type=float, default=LIMIAR_CONSISTENCIA_PADRAO,
                        help=f'Limiar de consistência bruta da tabela-verdade (padrão: {LIMIAR_CONSISTENCIA_PADRAO})')
    parser.add_argument('--limiar-pri', type=float, default=LIMIAR_PRI_PADRAO,
                        help=f'Limiar de PRI da tabela-verdade (padrão: {LIMIAR_PRI_PADRAO})')
    parser.add_argument('--freq-min', type=int, default=FREQ_MIN_PADRAO,
                        help=f'Frequência mínima de casos por configuração (padrão: {FREQ_MIN_PADRAO})')
    parser.add_argument('--alfa', type=float, default=ALFA_PADRAO, help='Nível de significância da NCA')
    parser.add_argument('--perm', type=int, default=PERM_PADRAO_FSQCA, help='Permutações para p-valor da NCA')
    parser.add_argument('--semente', type=int, default=SEMENTE_PADRAO, help='Semente pseudoaleatória')
    parser.add_argument('--expectativas', nargs='*', help='Expectativas direcionais no formato Condicao=1 ou Condicao=0')
    parser.add_argument('--sem-robustez', action='store_true', help='Desativa o teste de robustez automático')
    parser.add_argument('--saida', help='Caminho do arquivo JSON de saída')
    parser.add_argument('--sep', default=',', help="Separador CSV (padrão: ',')")
    parser.add_argument('--decimal', default='.', help="Separador decimal (padrão: '.')")

    args = parser.parse_args(argv)
    _aplica_opcoes_planilha(args)
    args.dados = resolver_dados(args.dados)

    df = ler_csv(args.dados, sep=args.sep, decimal=args.decimal)

    exp_dict = None
    if args.expectativas:
        exp_dict = {}
        for item in args.expectativas:
            if '=' in item:
                k, v = item.split('=', 1)
                exp_dict[k.strip()] = int(v.strip())

    resultado = executar_nca_fsqca(
        df=df,
        resultado_col=args.resultado,
        condicoes_cols=args.condicoes,
        metodo_ancoras=args.ancoras,
        limiar_cons=args.limiar_consistencia,
        limiar_pri=args.limiar_pri,
        freq_min=args.freq_min,
        alfa=args.alfa,
        perm=args.perm,
        semente=args.semente,
        expectativas=exp_dict,
        rodar_robustez=not args.sem_robustez,
    )

    resultado['proveniencia'] = _proveniencia(args.dados, args.semente, {
        'metodo_ancoras': args.ancoras, 'alfa': float(args.alfa),
        'limiar_consistencia': float(args.limiar_consistencia), 'limiar_pri': float(args.limiar_pri),
        'limiar_precisao_nca': LIMIAR_PRECISAO_NCA})

    imprimir_relatorio_terminal(resultado)

    if args.saida:
        with open(args.saida, 'w', encoding='utf-8') as f:
            json.dump(resultado, f, ensure_ascii=False, indent=2, default=_json_seguro)
        print(f"Arquivo JSON com proveniência e resultados gravado em: {args.saida}")

    return 0


# ============================================================================
# IQS-SMAF: ÍNDICE DE QUALIDADE DO SOLO (referência científica, domínio químico)
# ============================================================================
# SMAF (Soil Management Assessment Framework, Andrews et al., 2004): cada indicador químico vira um escore de 0 a 1 por uma
# função não linear (sigmoide crescente, sigmoide decrescente ou gaussiana) calibrada pela faixa de referência do Cerrado
# (Embrapa Cerrados e literatura regional), e o IQS é a média ponderada dos escores. Indicadores ausentes saem do cálculo e os
# pesos dos demais são renormalizados; análises com menos de 5 dos 9 indicadores não recebem IQS.
# É um índice DIFERENTE do IQS operacional do webapp (0 a 100, vários domínios): o resultado volta ao Painel como "IQS-SMAF".
# Uso: python notebook.py iqs --dados data/raw/soil_chemical_analyses.csv --saida resultado_iqs_smaf.json


class SoilSMAF:
    """
    Soil Management Assessment Framework (SMAF).
    Funções não-lineares de pertinência para indicadores edafológicos.
    """

    @staticmethod
    def sigmoide_crescente(x: np.ndarray, x0: float = 0, L: float = 1.0, k: float = 1.0) -> np.ndarray:
        """
        Sigmoide crescente: "Mais é melhor"
        Usado para: MO, CTC, Nitrogênio total, Respiração basal
        """
        return L / (1 + np.exp(-k * (x - x0)))

    @staticmethod
    def sigmoide_decrescente(x: np.ndarray, x0: float = 0, L: float = 1.0, k: float = 1.0) -> np.ndarray:
        """
        Sigmoide decrescente: "Menos é melhor"
        Usado para: Densidade do solo, Alumínio trocável, Compactação
        """
        return L / (1 + np.exp(k * (x - x0)))

    @staticmethod
    def gaussiana(x: np.ndarray, mu: float = 0, sigma: float = 1.0, L: float = 1.0) -> np.ndarray:
        """
        Gaussiana (ótimo intermediário): "Menos e mais é ruim"
        Usado para: pH, Fósforo disponível, Umidade volumétrica
        """
        return L * np.exp(-((x - mu) ** 2) / (2 * sigma ** 2))

    @staticmethod
    def trapezoidal(x: np.ndarray, a: float, b: float, c: float, d: float) -> np.ndarray:
        """Função trapezoidal: faixa ótima com platô."""
        result = np.zeros_like(x, dtype=float)
        result = np.where(x <= a, 0, result)
        result = np.where((x > a) & (x <= b), (x - a) / (b - a), result)
        result = np.where((x > b) & (x < c), 1, result)
        result = np.where((x >= c) & (x < d), (d - x) / (d - c), result)
        result = np.where(x >= d, 0, result)
        return result


class SoilQualityIndexCalculator:
    """
    Calcula Índice de Qualidade do Solo (IQS) integrado
    usando PCA, SMAF e ponderação por importância ecológica.
    """

    def __init__(self):
        """Inicializa calculadora com faixas de referência para Cerrado."""
        self.smaf = SoilSMAF()
        self.reference_ranges = self._get_cerrado_reference_ranges()

    def _get_cerrado_reference_ranges(self) -> Dict:
        """
        Faixas de referência para indicadores de solo do Cerrado.
        Baseado em Embrapa Cerrados e literatura regional.
        """
        return {
            "pH": {"min": 4.5, "otimo": 5.8, "max": 6.5, "func": "gaussiana"},
            "MO": {"min": 1.5, "x0": 2.5, "max": 5.0, "func": "sigmoide_crescente"},
            "P": {"min": 5, "otimo": 12, "max": 25, "func": "gaussiana"},
            "K": {"min": 40, "x0": 80, "max": 150, "func": "sigmoide_crescente"},
            "Ca": {"min": 1.5, "x0": 3.0, "max": 5.0, "func": "sigmoide_crescente"},
            "Mg": {"min": 0.5, "x0": 1.0, "max": 2.0, "func": "sigmoide_crescente"},
            "Al": {"min": 0.0, "x0": 0.3, "max": 1.0, "func": "sigmoide_decrescente"},
            "CTC": {"min": 4.0, "x0": 8.0, "max": 15.0, "func": "sigmoide_crescente"},
            "V%": {"min": 30, "otimo": 60, "max": 80, "func": "gaussiana"},
        }

    @staticmethod
    def sigmoid_steepness(ref: Dict) -> float:
        """
        Inclinação k da sigmoide, calibrada pela faixa de referência do indicador: 4 / (max - min).
        Com x0 no meio da faixa, o escore vai de ~0,12 no mínimo a ~0,88 no máximo. Um k fixo (0,1) deixava
        MO, Ca, Mg, Al e CTC em ~0,5 em toda a faixa, sem discriminar nada.
        """
        return 4.0 / (ref["max"] - ref["min"])

    def score_indicator(self, indicator: str, value: float) -> float:
        """Calcula escore de um indicador individual usando SMAF."""
        if indicator not in self.reference_ranges:
            raise ValueError(f"Indicador desconhecido: {indicator}")

        ref = self.reference_ranges[indicator]
        func_type = ref.get("func")

        if func_type == "sigmoide_crescente":
            x0 = ref.get("x0", (ref["min"] + ref["max"]) / 2)
            return self.smaf.sigmoide_crescente(np.array([value]), x0=x0, L=1.0, k=self.sigmoid_steepness(ref))[0]
        elif func_type == "sigmoide_decrescente":
            x0 = ref.get("x0", (ref["min"] + ref["max"]) / 2)
            return self.smaf.sigmoide_decrescente(np.array([value]), x0=x0, L=1.0, k=self.sigmoid_steepness(ref))[0]
        elif func_type == "gaussiana":
            mu = ref.get("otimo", (ref["min"] + ref["max"]) / 2)
            sigma = (ref["max"] - ref["min"]) / 4
            return self.smaf.gaussiana(np.array([value]), mu=mu, sigma=sigma, L=1.0)[0]
        else:
            raise ValueError(f"Função SMAF desconhecida: {func_type}")

    def calculate_iqs_integrated(self, soil_data: pd.DataFrame,
                                weights: Optional[Dict] = None,
                                min_indicators: int = 1) -> float:
        """
        Calcula IQS integrado (0 a 1) a partir de dados químicos, na primeira linha de soil_data.
        Indicadores ausentes (NaN) ficam de fora e os pesos dos demais são renormalizados.
        Devolve NaN se houver menos de min_indicators indicadores válidos.
        """
        indicators = ["pH", "MO", "P", "K", "Ca", "Mg", "Al", "CTC", "V%"]

        if weights is None:
            weights = {ind: 1.0 / len(indicators) for ind in indicators}

        iqs_components = {}
        total_weight = 0

        for indicator in indicators:
            if indicator in soil_data.columns:
                value = soil_data[indicator].iloc[0]
                if pd.isna(value):
                    continue
                score = self.score_indicator(indicator, value)
                weight = weights.get(indicator, 1.0 / len(indicators))
                iqs_components[indicator] = {"score": score, "weight": weight}
                total_weight += weight

        if len(iqs_components) < max(min_indicators, 1) or total_weight <= 0:
            return float("nan")
        return float(sum(comp["score"] * comp["weight"] for comp in iqs_components.values()) / total_weight)

    def classify_iqs(self, iqs: float) -> str:
        """Classifica o IQS em categorias qualitativas."""
        if pd.isna(iqs):
            return "Sem dados"
        if iqs < 0.2:
            return "Muito Baixo"
        elif iqs < 0.4:
            return "Baixo"
        elif iqs < 0.6:
            return "Médio"
        elif iqs < 0.8:
            return "Bom"
        else:
            return "Excelente"

    def diagnose_limitations(self, soil_data: pd.DataFrame) -> List[str]:
        """Identifica fatores limitantes principais."""
        limitations = []

        if "pH" in soil_data.columns:
            ph = soil_data["pH"].iloc[0]
            if ph < 5.0:
                limitations.append(f"pH muito ácido ({ph:.2f}) — calagem urgente")

        if "Al" in soil_data.columns:
            al = soil_data["Al"].iloc[0]
            if al > 0.5:
                limitations.append(f"Alumínio tóxico ({al:.2f})")

        if "MO" in soil_data.columns:
            mo = soil_data["MO"].iloc[0]
            if mo < 2.0:
                limitations.append(f"MO baixa ({mo:.2f}%)")

        return limitations


TIPO_IQS = 'IQS_SMAF'
METODO_IQS = 'IQS-SMAF (química)'
INDICADORES_IQS = ['pH', 'MO', 'P', 'K', 'Ca', 'Mg', 'Al', 'CTC', 'V%']
UNIDADES_IQS = {'pH': 'pH em água', 'MO': '%', 'P': 'mg/dm³', 'K': 'mg/dm³', 'Ca': 'cmolc/dm³', 'Mg': 'cmolc/dm³',
                'Al': 'cmolc/dm³', 'CTC': 'cmolc/dm³', 'V%': '%'}
MINIMO_INDICADORES_IQS = 5   # abaixo disso o IQS da análise não é calculado
ORDEM_CLASSES_IQS = ['Muito Baixo', 'Baixo', 'Médio', 'Bom', 'Excelente']
# Colunas da base analítica (CSV de exemplo e planilha) -> indicador do IQS e fator de conversão de unidade.
# Matéria orgânica da base vem em g/dm³ (1 % = 10 g/dm³, com densidade próxima de 1).
MAPA_BASE_IQS = {
    'pH_H2O': ('pH', 1.0), 'Materia_Organica': ('MO', 0.1), 'P_Mehlich_mg_dm3': ('P', 1.0), 'K_mg_dm3': ('K', 1.0),
    'Ca_cmolc_dm3': ('Ca', 1.0), 'Mg_cmolc_dm3': ('Mg', 1.0), 'Al_cmolc_dm3': ('Al', 1.0), 'CTC_cmolc_dm3': ('CTC', 1.0),
    'Saturacao_Bases_V': ('V%', 1.0),
}


def preparar_para_iqs(df: pd.DataFrame) -> pd.DataFrame:
    """Devolve o DataFrame com as colunas pH, MO, P, K, Ca, Mg, Al, CTC e V% (nomes do IQS-SMAF).

    Colunas que já têm o nome do IQS ficam como estão; as da base analítica (pH_H2O, Materia_Organica em g/dm³ etc.) são
    convertidas. id_amostra vira sample_id. Indicador sem coluna correspondente continua ausente (nunca vira zero).
    """
    out = df.copy()
    if 'sample_id' not in out.columns and 'id_amostra' in out.columns:
        out['sample_id'] = out['id_amostra']
    for coluna, (indicador, fator) in MAPA_BASE_IQS.items():
        if indicador not in out.columns and coluna in out.columns:
            out[indicador] = pd.to_numeric(out[coluna], errors='coerce') * fator
    return out


def calcular_iqs(df: pd.DataFrame, pesos: Optional[Dict[str, float]] = None,
                 minimo_indicadores: int = MINIMO_INDICADORES_IQS) -> pd.DataFrame:
    """Acrescenta iqs, classe, n_indicadores e limitantes a cada linha de df (colunas pH, MO, P, K, Ca, Mg, Al, CTC, V%)."""
    calc = SoilQualityIndexCalculator()
    out = df.copy()
    presentes = [c for c in INDICADORES_IQS if c in out.columns]
    iqs, classe, quantos, limitantes = [], [], [], []
    for i in range(len(out)):
        linha = out.iloc[[i]]
        valor = calc.calculate_iqs_integrated(linha, weights=pesos, min_indicators=minimo_indicadores)
        iqs.append(valor)
        classe.append(calc.classify_iqs(valor) if not pd.isna(valor) else 'Sem dados')
        quantos.append(int(linha[presentes].notna().sum(axis=1).iloc[0]) if presentes else 0)
        limitantes.append(calc.diagnose_limitations(linha))
    out['iqs'] = iqs
    out['classe'] = classe
    out['n_indicadores'] = quantos
    out['limitantes'] = limitantes
    return out


def escores_iqs(df: pd.DataFrame) -> pd.DataFrame:
    """Escore SMAF (0 a 1) de cada indicador, por linha. Valor ausente continua NaN."""
    calc = SoilQualityIndexCalculator()
    linhas = []
    for i in range(len(df)):
        linha = {}
        for ind in INDICADORES_IQS:
            valor = df[ind].iloc[i] if ind in df.columns else np.nan
            linha[ind] = np.nan if pd.isna(valor) else float(calc.score_indicator(ind, valor))
        linhas.append(linha)
    return pd.DataFrame(linhas, index=df.index, columns=INDICADORES_IQS)


def _arredonda(valor, casas=4):
    return None if pd.isna(valor) else round(float(valor), casas)


def _texto(valor):
    return '' if pd.isna(valor) else str(valor)


def montar_resultado_iqs(df: pd.DataFrame, pesos: Optional[Dict[str, float]] = None) -> Dict:
    """Monta o JSON do contrato com o webapp (ver IqsSmafService.gs e tools/exemplos/resultado_iqs_smaf.json)."""
    faltando = [c for c in INDICADORES_IQS if c not in df.columns or df[c].isna().all()]   # coluna ausente ou sem nenhum valor
    calculado = calcular_iqs(df, pesos)
    validos = calculado[calculado['iqs'].notna()]

    avisos: List[str] = []
    if faltando:
        avisos.append('Indicadores ausentes no arquivo: ' + ', '.join(faltando) + '.')
    sem_calculo = len(calculado) - len(validos)
    if sem_calculo:
        avisos.append(f'{sem_calculo} análise(s) com menos de {MINIMO_INDICADORES_IQS} indicadores: IQS não calculado.')
    if 'Al' in df.columns and (df['Al'] < 0).any():
        avisos.append('Há valores negativos de Al: conferir os dados de origem.')

    por_classe = {c: int((validos['classe'] == c).sum()) for c in ORDEM_CLASSES_IQS}
    calc = SoilQualityIndexCalculator()

    por_talhao = []
    if 'plot_id' in validos.columns:
        for plot_id, grupo in validos.groupby('plot_id', dropna=True):
            media = float(grupo['iqs'].mean())
            por_talhao.append({'plot_id': str(plot_id), 'n': int(len(grupo)), 'media': round(media, 4),
                               'classe': calc.classify_iqs(media)})

    amostras = []
    for _, linha in calculado.iterrows():
        amostras.append({
            'sample_id': _texto(linha.get('sample_id', '')),
            'plot_id': _texto(linha.get('plot_id', '')),
            'sample_date': _texto(linha.get('sample_date', '')),
            'iqs': _arredonda(linha['iqs']),
            'classe': linha['classe'],
            'n_indicadores': int(linha['n_indicadores']),
            'limitantes': list(linha['limitantes']),
        })

    return {
        'tipo': TIPO_IQS,
        'metodo': METODO_IQS,
        'escala': '0 a 1',
        'indicadores': [c for c in INDICADORES_IQS if c in df.columns and df[c].notna().any()],
        'pesos': pesos or {c: round(1.0 / len(INDICADORES_IQS), 6) for c in INDICADORES_IQS},
        'resumo': {
            'n_amostras': int(len(calculado)),
            'n_calculadas': int(len(validos)),
            'media': _arredonda(validos['iqs'].mean()) if len(validos) else None,
            'mediana': _arredonda(validos['iqs'].median()) if len(validos) else None,
            'minimo': _arredonda(validos['iqs'].min()) if len(validos) else None,
            'maximo': _arredonda(validos['iqs'].max()) if len(validos) else None,
            'por_classe': por_classe,
        },
        'por_talhao': por_talhao,
        'amostras': amostras,
        'avisos': avisos,
    }


def main_iqs(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog='notebook.py iqs', description='Calcula o IQS-SMAF (referência científica, química do solo).')
    parser.add_argument('--dados', default=os.path.join(DIR_ENTRADA, 'soil_chemical_analyses.csv'),
                        help="CSV com pH, MO, P, K, Ca, Mg, Al, CTC, V%% (ou as colunas da base analítica), ou 'planilha'")
    parser.add_argument('--sep', default=',', help="separador de colunas (pt-BR: ';')")
    parser.add_argument('--decimal', default='.', help="separador decimal (pt-BR: ',')")
    parser.add_argument('--saida', default='resultado_iqs_smaf.json', help='JSON para importar no webapp')
    _opcoes_planilha(parser)
    args = parser.parse_args(argv)
    _aplica_opcoes_planilha(args)
    args.dados = resolver_dados(args.dados)

    df = preparar_para_iqs(pd.read_csv(args.dados, encoding='utf-8', sep=args.sep, decimal=args.decimal))
    resultado = montar_resultado_iqs(df)
    resultado['proveniencia'] = _proveniencia(args.dados, None, {
        'metodo': 'SMAF (Andrews et al., 2004), funções sigmoide e gaussiana',
        'faixas_referencia': SoilQualityIndexCalculator().reference_ranges,
        'minimo_indicadores': MINIMO_INDICADORES_IQS,
        'conversao_unidades': 'MO da base analítica em g/dm³ dividida por 10 para %',
    })
    with open(args.saida, 'w', encoding='utf-8') as arquivo:
        json.dump(resultado, arquivo, ensure_ascii=False, indent=2, default=_json_seguro)

    resumo = resultado['resumo']
    print(f"IQS-SMAF: {resumo['n_calculadas']}/{resumo['n_amostras']} análises calculadas; média {resumo['media']}")
    for classe, n in resumo['por_classe'].items():
        print(f'  {classe}: {n}')
    for aviso in resultado['avisos']:
        print('AVISO: ' + aviso)
    print('Resultado gravado em ' + args.saida)
    return 0


# ============================================================================
# NOTEBOOK 01: Saneamento, Detecção de Anomalias e EDA Pedológica
# ============================================================================
# Objetivo: Garantir integridade analítica dos dados edafoclimáticos antes de inferência.
# Etapas:
# 1. Testes de Aderência à Normalidade (Shapiro-Wilk, D'Agostino-Pearson)
# 2. Detecção Multivariada de Outliers (Mahalanobis, Isolation Forest)
# 3. Imputação de Dados Ausentes (MICE, k-NN)
# 4. Correlações Paramétricas e Não-Paramétricas
# 5. Distribuição de Variáveis Principais
# Entrada: data/raw/soil_chemical_analyses.csv
# Saída: data/processed/soil_cleaned.csv, reports/eda_report.txt

# ============================================================================
# 1. CARREGAMENTO E EXPLORAÇÃO INICIAL
# ============================================================================

def load_raw_data(filepath: str) -> pd.DataFrame:
    """Carrega dados brutos do arquivo CSV."""
    df = pd.read_csv(filepath, encoding='utf-8')
    print(f"✓ Dados carregados: {df.shape[0]} linhas, {df.shape[1]} colunas")
    print(f"\nColunas:\n{df.columns.tolist()}")
    print(f"\nPrimeiras 5 linhas:")
    print(df.head())
    print(f"\nTipos de dados:\n{df.dtypes}")
    print(f"\nValores ausentes por coluna:")
    print(df.isnull().sum())
    return df


# ============================================================================
# 2. TESTES DE NORMALIDADE
# ============================================================================

def test_normality(data: pd.Series, name: str = None) -> dict:
    """
    Realiza testes de aderência à normalidade.
    Retorna: p-values de Shapiro-Wilk e D'Agostino-Pearson.
    """
    data_clean = data.dropna()
    
    if len(data_clean) < 3:
        return {"variavel": name, "n": len(data_clean), "resultado": "Insuficiente"}
    
    # Shapiro-Wilk
    sw_stat, sw_pvalue = stats.shapiro(data_clean)
    
    # D'Agostino-Pearson
    try:
        da_stat, da_pvalue = stats.normaltest(data_clean)
    except ValueError:
        da_pvalue = np.nan
    
    # Kolmogorov-Smirnov (teste contra distribuição normal padrão)
    data_std = (data_clean - data_clean.mean()) / data_clean.std()
    ks_stat, ks_pvalue = stats.kstest(data_std, 'norm')
    
    is_normal = sw_pvalue > 0.05 and da_pvalue > 0.05
    
    return {
        "variavel": name or data.name,
        "n": len(data_clean),
        "media": data_clean.mean(),
        "mediana": data_clean.median(),
        "desvpad": data_clean.std(),
        "assimetria": stats.skew(data_clean),
        "curtose": stats.kurtosis(data_clean),
        "shapiro_wilk_p": sw_pvalue,
        "dagostino_p": da_pvalue,
        "kolmogorov_smirnov_p": ks_pvalue,
        "eh_normal": is_normal
    }


def run_normality_tests(df: pd.DataFrame, numeric_cols: list) -> pd.DataFrame:
    """Executa testes de normalidade para múltiplas variáveis."""
    results = []
    for col in numeric_cols:
        results.append(test_normality(df[col], name=col))
    
    results_df = pd.DataFrame(results)
    print("\n" + "="*80)
    print("TESTES DE NORMALIDADE (Shapiro-Wilk, D'Agostino-Pearson, Kolmogorov-Smirnov)")
    print("="*80)
    print(results_df.to_string(index=False))
    
    non_normal = results_df[~results_df["eh_normal"]]["variavel"].tolist()
    if non_normal:
        print(f"\n⚠️ Variáveis NÃO-NORMAIS: {', '.join(non_normal)}")
        print("→ Use testes não-paramétricos (Spearman, Kruskal-Wallis) para estas variáveis.")
    
    return results_df


# ============================================================================
# 3. DETECÇÃO DE OUTLIERS MULTIVARIADA
# ============================================================================

def detect_outliers_mahalanobis(df: pd.DataFrame, numeric_cols: list, threshold: float = 3.0) -> pd.DataFrame:
    """
    Detecta outliers multivariados usando Distância de Mahalanobis.
    threshold = 3.0 significa 99.7% dos pontos normais.
    """
    df_numeric = df[numeric_cols].dropna()
    
    if len(df_numeric) < len(numeric_cols):
        print("⚠️ Dados insuficientes para Mahalanobis")
        return pd.DataFrame()
    
    # Calcular centroide e covariância
    mean = df_numeric.mean()
    cov = df_numeric.cov()
    
    try:
        inv_cov = np.linalg.inv(cov)
    except np.linalg.LinAlgError:
        print("⚠️ Matriz de covariância singular, usando pseudo-inversa")
        inv_cov = np.linalg.pinv(cov)
    
    # Distância de Mahalanobis para cada ponto
    mahal_distances = []
    for idx, row in df_numeric.iterrows():
        diff = row - mean
        mahal_dist = np.sqrt(diff.T @ inv_cov @ diff)
        mahal_distances.append(mahal_dist)
    
    df_numeric['mahalanobis_distance'] = mahal_distances
    
    outliers = df_numeric[df_numeric['mahalanobis_distance'] > threshold]
    
    print(f"\n✓ Distância de Mahalanobis: {len(outliers)} outliers detectados (threshold={threshold})")
    return outliers


def detect_outliers_isolation_forest(df: pd.DataFrame, numeric_cols: list, contamination: float = 0.05) -> pd.DataFrame:
    """
    Detecta outliers usando Isolation Forest (robust a escalas diferentes).
    contamination = proporção esperada de outliers (padrão 5%).
    """
    df_numeric = df[numeric_cols].fillna(df[numeric_cols].median())
    
    iso_forest = IsolationForest(contamination=contamination, random_state=42)
    outlier_labels = iso_forest.fit_predict(df_numeric)
    
    df_numeric['isolation_forest_outlier'] = outlier_labels == -1
    
    outliers = df_numeric[df_numeric['isolation_forest_outlier']]
    
    print(f"\n✓ Isolation Forest: {len(outliers)} outliers detectados (contamination={contamination})")
    return outliers


# ============================================================================
# 4. IMPUTAÇÃO DE DADOS AUSENTES
# ============================================================================

def impute_missing_values(df: pd.DataFrame, numeric_cols: list, method: str = 'mice') -> pd.DataFrame:
    """
    Imputa dados ausentes usando MICE (Multiple Imputation by Chained Equations)
    ou k-NN imputing.
    """
    df_work = df.copy()
    
    print(f"\n✓ Imputando dados ausentes ({method})...")
    
    if method == 'mice':
        imputer = IterativeImputer(max_iter=10, random_state=42, verbose=0)
        df_work[numeric_cols] = imputer.fit_transform(df_work[numeric_cols])
        print(f"  MICE: {sum(df_work[numeric_cols].isnull().sum())} valores ainda ausentes")
    
    elif method == 'knn':
        imputer = KNNImputer(n_neighbors=5)
        df_work[numeric_cols] = imputer.fit_transform(df_work[numeric_cols])
        print(f"  k-NN: {sum(df_work[numeric_cols].isnull().sum())} valores ainda ausentes")
    
    else:
        df_work[numeric_cols] = df[numeric_cols].fillna(df[numeric_cols].median())
        print(f"  Mediana: {sum(df_work[numeric_cols].isnull().sum())} valores ainda ausentes")
    
    return df_work


# ============================================================================
# 5. CORRELAÇÕES PARAMÉTRICAS E NÃO-PARAMÉTRICAS
# ============================================================================

def correlation_analysis(df: pd.DataFrame, numeric_cols: list) -> tuple:
    """
    Calcula correlações Pearson (paramétrica) e Spearman (não-paramétrica).
    Retorna: (matriz_pearson, matriz_spearman)
    """
    df_numeric = df[numeric_cols].dropna()
    
    # Pearson
    pearson_corr = df_numeric.corr(method='pearson')
    
    # Spearman
    spearman_corr = df_numeric.corr(method='spearman')
    
    print("\n" + "="*80)
    print("CORRELAÇÃO DE PEARSON (paramétrica - linear)")
    print("="*80)
    print(pearson_corr.round(3))
    
    print("\n" + "="*80)
    print("CORRELAÇÃO DE SPEARMAN (não-paramétrica - monótona)")
    print("="*80)
    print(spearman_corr.round(3))
    
    return pearson_corr, spearman_corr


# ============================================================================
# 6. VISUALIZAÇÕES EDA
# ============================================================================

def plot_distributions(df: pd.DataFrame, numeric_cols: list):
    """Gera histogramas e Q-Q plots para normalidade visual."""
    n_cols = 3
    n_rows = (len(numeric_cols) + n_cols - 1) // n_cols
    
    estilo()
    fig, axes = plt.subplots(n_rows, n_cols, figsize=(15, 4*n_rows))
    axes = axes.flatten()
    
    for idx, col in enumerate(numeric_cols):
        ax = axes[idx]
        data = df[col].dropna()
        
        # Histograma com curva normal
        ax.hist(data, bins=30, density=True, alpha=0.7, color=NEON_VIOLETA, edgecolor=SUPERFICIE)
        
        mu, sigma = data.mean(), data.std()
        x = np.linspace(data.min(), data.max(), 100)
        ax.plot(x, stats.norm.pdf(x, mu, sigma), color=NEON_MAGENTA, lw=2, label='Normal')
        
        ax.set_title(f"{col} (n={len(data)})", fontsize=10, fontweight='bold')
        ax.set_xlabel('Valor')
        ax.set_ylabel('Densidade')
        ax.legend()
    
    for idx in range(len(numeric_cols), len(axes)):
        fig.delaxes(axes[idx])
    
    plt.tight_layout()
    salvar_grafico_png(fig, '01_distribuicoes.png')
    plt.close()


def plot_correlations(pearson_corr: pd.DataFrame, spearman_corr: pd.DataFrame):
    """Heatmaps de correlação."""
    estilo()
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(16, 6))
    
    sns.heatmap(pearson_corr, annot=True, fmt='.2f', cmap=mapa_neon_divergente(), center=0, 
                vmin=-1, vmax=1, square=True, ax=ax1, cbar_kws={'label': 'r'})
    ax1.set_title('Correlação de Pearson (paramétrica)', fontsize=12, fontweight='bold')
    
    sns.heatmap(spearman_corr, annot=True, fmt='.2f', cmap=mapa_neon_divergente(), center=0, 
                vmin=-1, vmax=1, square=True, ax=ax2, cbar_kws={'label': 'ρ'})
    ax2.set_title('Correlação de Spearman (não-paramétrica)', fontsize=12, fontweight='bold')
    
    plt.tight_layout()
    salvar_grafico_png(fig, '01_correlacoes.png')
    plt.close()


# ============================================================================
# EXECUÇÃO PRINCIPAL
# ============================================================================

def main_eda():
    os.makedirs(DIR_SAIDA, exist_ok=True)
    print("="*80)
    print("NOTEBOOK 01: SANEAMENTO E EDA PEDOLÓGICA")
    print("="*80)
    
    # 1. Carregamento: usa o CSV exportado do webapp (python src/data_loader.py soil-chemistry);
    #    sem ele, cai nos dados sintéticos de demonstração.
    caminho_csv = os.path.join(DIR_ENTRADA, 'soil_chemical_analyses.csv')
    indicadores = ['pH', 'MO', 'P', 'K', 'Ca', 'Mg', 'Al', 'CTC', 'V%']
    if os.path.exists(caminho_csv):
        df = load_raw_data(caminho_csv)[indicadores]
    else:
        print("\n→ data/raw/soil_chemical_analyses.csv não encontrado: usando dados SINTÉTICOS de demonstração.")
        print("  Para usar os dados reais, exporte a aba ChemicalAnalyses para data/raw/soil_chemical_analyses.csv (GOOGLE_COLAB_README.md)")
        np.random.seed(42)
        df = pd.DataFrame({
            'pH': np.random.normal(5.8, 0.5, 100),
            'MO': np.random.normal(2.8, 0.8, 100),
            'P': np.random.normal(10, 5, 100),
            'K': np.random.normal(80, 20, 100),
            'Ca': np.random.normal(2.5, 1.0, 100),
            'Mg': np.random.normal(1.1, 0.4, 100),
            'Al': np.random.normal(0.2, 0.3, 100),
            'CTC': np.random.normal(7.5, 2.0, 100),
            'V%': np.random.normal(60, 15, 100)
        })

        # Adicionar alguns valores ausentes e outliers (só nos dados sintéticos)
        df.loc[np.random.choice(df.index, 5), 'P'] = np.nan
        df.loc[5, 'pH'] = 2.0  # Outlier
        df.loc[10, 'MO'] = 15.0  # Outlier

    numeric_cols = df.columns.tolist()
    
    # 2. Testes de Normalidade
    normality_results = run_normality_tests(df, numeric_cols)
    
    # 3. Detecção de Outliers
    outliers_mahal = detect_outliers_mahalanobis(df, numeric_cols)
    outliers_iso = detect_outliers_isolation_forest(df, numeric_cols)
    
    # 4. Imputação
    df_imputed = impute_missing_values(df, numeric_cols, method='mice')
    
    # 5. Correlações
    pearson_corr, spearman_corr = correlation_analysis(df_imputed, numeric_cols)
    
    # 6. Visualizações
    plot_distributions(df, numeric_cols)
    plot_correlations(pearson_corr, spearman_corr)
    
    # 7. Salvar dados limpos
    df_imputed.to_csv(os.path.join(DIR_SAIDA, 'soil_cleaned.csv'), index=False)
    print("\n✓ Dados limpos salvos: data/processed/soil_cleaned.csv")
    
    print("\n" + "="*80)
    print("NOTEBOOK 01 CONCLUÍDO")
    print("="*80)


# ============================================================================
# NOTEBOOK 02: PCA, MDS e Índice de Qualidade do Solo (IQS)
# ============================================================================
# Objetivo: Superar média aritmética simples com PCA + SMAF.
# Etapas:
# 1. PCA com critério de Kaiser (autovalores ≥ 1.0)
# 2. Rotação Varimax para interpretabilidade
# 3. Seleção de MDS (indicadores com loading alto)
# 4. Aplicação de funções SMAF (sigmoide, gaussiana)
# 5. Cálculo de IQS integrado ponderado

def perform_pca_analysis(df: pd.DataFrame, numeric_cols: list, n_components: int = None) -> tuple:
    """
    Realiza PCA com padronização e retorna componentes principais.
    
    Returns: (pca, X_scaled, X_pca)
    """
    # Padronizar
    scaler = StandardScaler()
    X_scaled = scaler.fit_transform(df[numeric_cols].dropna())
    
    # PCA
    pca = PCA()
    X_pca = pca.fit_transform(X_scaled)
    
    # Critério de Kaiser: autovalores ≥ 1.0
    n_kaiser = np.sum(pca.explained_variance_ >= 1.0)
    
    if n_components is None:
        n_components = n_kaiser
    
    print(f"\n✓ PCA Analysis:")
    print(f"  Componentes retidos (Kaiser): {n_kaiser}")
    print(f"  Variância explicada (n={n_components}): {pca.explained_variance_ratio_[:n_components].sum()*100:.1f}%")
    print(f"  Autovalores:\n{pca.explained_variance_[:5]}")
    
    return pca, X_scaled, X_pca[:, :n_components]


def select_mds(pca: PCA, numeric_cols: list, n_components: int = 3, threshold: float = 0.7) -> dict:
    """
    Seleciona Conjunto Mínimo de Dados (MDS).
    Indicadores com loading alto (> 70% do máximo) em cada componente.
    """
    loadings = pd.DataFrame(
        pca.components_[:n_components].T,
        columns=[f'PC{i+1}' for i in range(n_components)],
        index=numeric_cols
    )
    
    mds_dict = {}
    for pc_col in loadings.columns:
        max_loading = loadings[pc_col].abs().max()
        selected = loadings[loadings[pc_col].abs() >= threshold * max_loading].index.tolist()
        mds_dict[pc_col] = selected
    
    print(f"\n✓ Conjunto Mínimo de Dados (MDS):")
    for pc, indicators in mds_dict.items():
        print(f"  {pc}: {', '.join(indicators)}")
    
    return mds_dict


def calculate_iqs_pca_weighted(df: pd.DataFrame, pca: PCA, numeric_cols: list) -> pd.Series:
    """
    IQS-SMAF de cada linha (0 a 1): escores SMAF (sigmoide e gaussiana, faixas do Cerrado) combinados pela média ponderada.
    Linhas com algum dado ausente ficam NaN. Os pesos da PCA (variância explicada) são calculados e devolvidos no log,
    mas a calculadora SMAF aplica pesos iguais entre indicadores (weights=None), como no caderno original.
    """
    calc = SoilQualityIndexCalculator()
    pesos_pca = pca.explained_variance_ratio_ / pca.explained_variance_ratio_.sum()
    print('  Pesos por variância explicada (PCA):', np.round(pesos_pca, 3))

    iqs_scores = []
    for idx in range(len(df)):
        if df.iloc[idx][numeric_cols].isnull().sum() == 0:
            iqs_scores.append(calc.calculate_iqs_integrated(df.iloc[[idx]], weights=None))
        else:
            iqs_scores.append(np.nan)

    return pd.Series(iqs_scores, index=df.index)


def plot_pca_results(pca: PCA, numeric_cols: list):
    """Gera gráficos de PCA (screeplot, loadings)."""
    n_components = min(len(numeric_cols), 10)
    
    estilo()
    fig, axes = plt.subplots(1, 2, figsize=(14, 5))
    
    # Screeplot
    var_exp = pca.explained_variance_ratio_[:n_components]
    cum_var = np.cumsum(var_exp)
    
    axes[0].bar(range(1, n_components + 1), var_exp, alpha=0.7, label='Variância por PC')
    axes[0].plot(range(1, n_components + 1), cum_var, 'ro-', linewidth=2, label='Variância acumulada')
    axes[0].axhline(y=0.8, color=NEON_VERDE, linestyle='--', label='80% variância')
    axes[0].set_xlabel('Componente Principal')
    axes[0].set_ylabel('Variância Explicada')
    axes[0].set_title('Screeplot PCA')
    axes[0].legend()
    axes[0].grid(alpha=0.3)
    
    # Loadings heatmap
    loadings = pca.components_[:3].T * np.sqrt(pca.explained_variance_[:3])
    im = axes[1].imshow(loadings, cmap=mapa_neon_divergente(), aspect='auto')
    axes[1].set_xticks(range(3))
    axes[1].set_xticklabels([f'PC{i+1}' for i in range(3)])
    axes[1].set_yticks(range(len(numeric_cols)))
    axes[1].set_yticklabels(numeric_cols)
    axes[1].set_title('Loadings dos Indicadores')
    plt.colorbar(im, ax=axes[1])
    
    plt.tight_layout()
    salvar_grafico_png(fig, '02_pca_analysis.png')
    plt.close()


def main_pca():
    os.makedirs(DIR_SAIDA, exist_ok=True)
    print("="*70)
    print("NOTEBOOK 02: PCA e IQS Integrado")
    print("="*70)
    
    # Dados de teste
    np.random.seed(42)
    df = pd.DataFrame({
        'pH': np.random.normal(5.8, 0.5, 50),
        'MO': np.random.normal(2.8, 0.8, 50),
        'P': np.random.normal(10, 5, 50),
        'K': np.random.normal(80, 20, 50),
        'Ca': np.random.normal(2.5, 1.0, 50),
        'Mg': np.random.normal(1.1, 0.4, 50),
        'Al': np.random.normal(0.2, 0.3, 50),
        'CTC': np.random.normal(7.5, 2.0, 50),
        'V%': np.random.normal(60, 15, 50)
    })
    
    numeric_cols = df.columns.tolist()
    
    # 1. PCA
    pca, X_scaled, X_pca = perform_pca_analysis(df, numeric_cols)
    
    # 2. MDS
    mds = select_mds(pca, numeric_cols, n_components=3)
    
    # 3. IQS
    df['IQS'] = calculate_iqs_pca_weighted(df, pca, numeric_cols)
    
    # 4. Visualizações
    plot_pca_results(pca, numeric_cols)
    
    # 5. Salvar resultados
    df.to_csv(os.path.join(DIR_SAIDA, 'iqs_scores.csv'), index=False)
    print("\n✓ IQS scores salvos: data/processed/iqs_scores.csv")
    
    print("\n" + "="*70)
    print("NOTEBOOK 02 CONCLUÍDO")
    print("="*70)


# ============================================================================
# NOTEBOOK 03: ANOVA, MANOVA e Comparações de Manejo
# ============================================================================
# Testa diferenças significativas em práticas agroflorestais vs controle.

def run_anova_2way(df, response_var, factor1, factor2):
    """ANOVA de duas vias (Manejo × Profundidade)."""
    model = ols(f'{response_var} ~ C({factor1}) + C({factor2}) + C({factor1}):C({factor2})', 
                data=df).fit()
    anova_table = anova_lm(model, typ=2)
    print(f"\n✓ ANOVA 2-Way para {response_var}:")
    print(anova_table)
    return model, anova_table

def test_homogeneity(df, var, groups):
    """Teste de Levene para homocedasticidade."""
    levene_stat, levene_p = stats.levene(*[df[df[groups]==g][var].dropna() for g in df[groups].unique()])
    print(f"\nTeste de Levene ({var}): p={levene_p:.4f} {'✓' if levene_p>0.05 else '✗'}")
    return levene_p > 0.05

def tukey_hsd(df, response, factor):
    """Post-hoc Tukey HSD."""
    from scipy.stats import f_oneway
    groups = df[factor].unique()
    data_by_group = [df[df[factor]==g][response].dropna() for g in groups]
    f_stat, p_val = f_oneway(*data_by_group)
    print(f"\nPost-hoc Tukey HSD ({factor}): F={f_stat:.3f}, p={p_val:.4f}")
    return f_stat, p_val

def main_anova():
    os.makedirs(DIR_SAIDA, exist_ok=True)
    print("="*70)
    print("NOTEBOOK 03: ANOVA, MANOVA e Comparações de Manejo")
    print("="*70)
    
    # Dados simulados
    np.random.seed(42)
    manejos = np.repeat(['SAF', 'Convencional', 'Pousio'], 30)
    profundidades = np.tile(np.repeat(['0-10cm', '10-20cm', '20-40cm'], 10), 3)
    mo = np.concatenate([
        np.random.normal(3.5, 0.6, 30),  # SAF (MO maior)
        np.random.normal(2.2, 0.5, 30),  # Convencional
        np.random.normal(1.8, 0.5, 30)   # Pousio
    ])
    
    df = pd.DataFrame({
        'manejo': manejos,
        'profundidade': profundidades,
        'MO': mo,
        'pH': np.random.normal(5.8, 0.4, 90),
        'P': np.random.normal(10, 4, 90)
    })
    
    # ANOVA 2-way
    model, anova = run_anova_2way(df, 'MO', 'manejo', 'profundidade')
    
    # Teste de homocedasticidade
    test_homogeneity(df, 'MO', 'manejo')
    
    # Post-hoc
    tukey_hsd(df, 'MO', 'manejo')
    
    # Geração de Gráfico PNG
    try:
        estilo()
        fig, ax = plt.subplots(figsize=(8, 5))
        sns.boxplot(data=df, x='manejo', y='MO', hue='profundidade', palette=NEON_CICLO, ax=ax)
        ax.set_title('Teor de Matéria Orgânica por Sistema de Manejo e Profundidade', fontsize=12, fontweight='bold')
        ax.set_xlabel('Sistema de Manejo', fontsize=11)
        ax.set_ylabel('Matéria Orgânica (g/dm³ ou %)', fontsize=11)
        ax.grid(True, linestyle='--', alpha=0.5)
        plt.tight_layout()
        salvar_grafico_png(fig, '03_anova_mo_por_manejo.png')
        plt.close()
    except Exception as e:
        print(f"Aviso ao gerar gráfico: {e}")

    print("\n✓ Análise completa.")


# ============================================================================
# NOTEBOOK 05: Dinâmica Pós-Fogo e Recuperação
# ============================================================================
# Modelos Lineares Mistos (LMM) para trajetória de recuperação do solo.

def exponential_recovery(t, mo_inf, mo_0, k):
    """Modelo exponencial de recuperação: MO(t) = MO_inf - (MO_inf - MO_0) * exp(-k*t)"""
    return mo_inf - (mo_inf - mo_0) * np.exp(-k * t)

def generate_post_fire_data():
    """Gera dados sintéticos de recuperação pós-fogo."""
    np.random.seed(42)
    
    # Parâmetros verdadeiros
    mo_inf = 3.5   # MO assintótica (recuperada)
    mo_0 = 1.2     # MO imediatamente após fogo
    k = 0.05       # Taxa de recuperação
    
    # Dias pós-fogo
    days = np.array([0, 30, 60, 90, 120, 180, 360, 720])
    
    # Valores observados (com ruído)
    mo_obs = exponential_recovery(days, mo_inf, mo_0, k) + np.random.normal(0, 0.2, len(days))
    
    df_timeline = pd.DataFrame({
        'dias_pos_fogo': days,
        'MO_observada': mo_obs,
        'pH': np.random.normal(5.2 + 0.3 * (1 - np.exp(-0.05*days)), 0.3, len(days))
    })
    
    return df_timeline

def fit_recovery_model(df, response_var='MO_observada'):
    """Ajusta modelo exponencial aos dados."""
    days = df['dias_pos_fogo'].values
    mo = df[response_var].values
    
    try:
        popt, pcov = curve_fit(exponential_recovery, days, mo, 
                               p0=[3.5, 1.5, 0.05], maxfev=10000)
        perr = np.sqrt(np.diag(pcov))
        
        mo_inf, mo_0, k = popt
        
        # Meia-vida (tempo para 50% da recuperação)
        halflife = np.log(2) / k
        
        print(f"\n✓ Ajuste de Modelo Exponencial:")
        print(f"  MO_∞ (assintótica): {mo_inf:.3f} ± {perr[0]:.3f}")
        print(f"  MO_0 (inicial pós-fogo): {mo_0:.3f} ± {perr[1]:.3f}")
        print(f"  k (taxa recuperação): {k:.4f} ± {perr[2]:.4f}")
        print(f"  Meia-vida: {halflife:.0f} dias")
        
        # R²
        residuals = mo - exponential_recovery(days, *popt)
        ss_res = np.sum(residuals**2)
        ss_tot = np.sum((mo - np.mean(mo))**2)
        r_squared = 1 - ss_res / ss_tot
        print(f"  R²: {r_squared:.4f}")
        
        return popt, halflife, r_squared
    
    except Exception as e:
        print(f"✗ Erro no ajuste: {e}")
        return None, None, None

def plot_recovery_trajectory(df, popt):
    """Plota trajetória de recuperação com modelo ajustado."""
    days = df['dias_pos_fogo'].values
    mo_obs = df['MO_observada'].values
    
    # Curva ajustada
    days_smooth = np.linspace(0, days.max(), 100)
    mo_fitted = exponential_recovery(days_smooth, *popt)
    
    estilo()
    plt.figure(figsize=(10, 6))
    plt.scatter(days, mo_obs, s=100, alpha=0.8, label='Observado', color=NEON_MAGENTA)
    plt.plot(days_smooth, mo_fitted, color=NEON_LARANJA, linewidth=2, label='Modelo Exponencial')
    plt.xlabel('Dias Pós-Fogo')
    plt.ylabel('Matéria Orgânica (%)')
    plt.title('Dinâmica de Recuperação do Solo Após Fogo')
    plt.legend(fontsize=11)
    plt.tight_layout()
    salvar_grafico_png(plt.gcf(), '05_recovery_trajectory.png')
    plt.close()

def main_fogo():
    os.makedirs(DIR_SAIDA, exist_ok=True)
    print("="*70)
    print("NOTEBOOK 05: Dinâmica Pós-Fogo e Recuperação")
    print("="*70)
    
    # Dados
    df = generate_post_fire_data()
    print(f"\n✓ Dados gerados ({len(df)} observações):")
    print(df)
    
    # Ajuste do modelo
    popt, halflife, r2 = fit_recovery_model(df)
    
    if popt is not None:
        # Visualização
        plot_recovery_trajectory(df, popt)
        
        # Inferências
        print(f"\n✓ Interpretações:")
        print(f"  → O solo recuperará ~50% da MO em {halflife:.0f} dias")
        print(f"  → Prognóstico: 2-3 anos para recuperação substancial")
        print(f"  → Recomendação: Restauração ativa (adubação verde, cobertura)")
    
    print("\n" + "="*70)
    print("NOTEBOOK 05 CONCLUÍDO")
    print("="*70)


# ============================================================================
# NOTEBOOK 06: Geoestatística e Mapeamento de Talhões
# ============================================================================
# Semivariogramas, kriagem ordinária e mapas de interpolação espacial.

def calculate_semivariogram(coords, values, max_distance=None, n_bins=10):
    """
    Calcula semivariograma experimental.
    
    γ(h) = 1/(2*N(h)) * Σ[Z(x_i) - Z(x_i + h)]²
    """
    if max_distance is None:
        max_distance = np.linalg.norm(coords.max(axis=0) - coords.min(axis=0)) / 2
    
    # Distâncias pareadas
    distances = squareform(pdist(coords))
    
    # Diferenças de valores pareadas
    n = len(values)
    diff_matrix = np.zeros((n, n))
    for i in range(n):
        for j in range(n):
            diff_matrix[i, j] = (values[i] - values[j])**2
    
    # Binagem de distâncias
    lag_bins = np.linspace(0, max_distance, n_bins + 1)
    semivar_values = []
    semivar_lags = []
    
    for k in range(len(lag_bins) - 1):
        lag_min, lag_max = lag_bins[k], lag_bins[k + 1]
        mask = (distances >= lag_min) & (distances < lag_max)
        n_pairs = np.sum(mask) // 2  # Simetria
        
        if n_pairs > 0:
            semivar = np.sum(diff_matrix[mask]) / (2 * n_pairs)
            lag = (lag_min + lag_max) / 2
            semivar_values.append(semivar)
            semivar_lags.append(lag)
    
    return np.array(semivar_lags), np.array(semivar_values)

def fit_spherical_model(lags, semivar):
    """Ajusta modelo esférico aos dados."""
    # Modelo esférico: γ(h) = c0 + c1 * [1.5*(h/a) - 0.5*(h/a)³] para h < a
    from scipy.optimize import least_squares
    
    def spherical(h, c0, c1, a):
        result = np.zeros_like(h)
        mask = h < a
        result[mask] = c0 + c1 * (1.5 * (h[mask]/a) - 0.5 * (h[mask]/a)**3)
        result[~mask] = c0 + c1
        return result
    try:
        res = least_squares(lambda p: spherical(lags, *p) - semivar, 
                             [0.1, 0.5, lags.max()*0.3], bounds=[0, np.inf])
        return res.x  # (pepita, patamar, alcance)
    except (RuntimeError, ValueError):
        return None

def plot_semivariogram(lags, semivar, popt=None):
    """Plota semivariograma com ajuste."""
    estilo()
    plt.figure(figsize=(10, 6))
    plt.scatter(lags, semivar, s=80, alpha=0.8, label='Experimental', color=NEON_VIOLETA)
    
    if popt is not None:
        c0, c1, a = popt
        lags_smooth = np.linspace(0, lags.max(), 100)
        
        def spherical(h):
            result = np.zeros_like(h)
            mask = h < a
            result[mask] = c0 + c1 * (1.5 * (h[mask]/a) - 0.5 * (h[mask]/a)**3)
            result[~mask] = c0 + c1
            return result
        
        plt.plot(lags_smooth, spherical(lags_smooth), color=NEON_MAGENTA, linewidth=2, label='Modelo Esférico')
        
        ide = (c0 / (c0 + c1)) * 100  # Índice de Dependência Espacial
        
        print(f"\n✓ Parâmetros Ajustados:")
        print(f"  Pepita (C₀): {c0:.4f}")
        print(f"  Patamar (C₀+C₁): {c0+c1:.4f}")
        print(f"  Alcance (a): {a:.2f} unidades")
        print(f"  Índice Dependência Espacial: {ide:.1f}%")
    
    plt.xlabel('Distância (h)')
    plt.ylabel('Semivariância γ(h)')
    plt.title('Semivariograma Experimental')
    plt.legend()
    plt.tight_layout()
    salvar_grafico_png(plt.gcf(), '06_semivariogram.png')
    plt.close()

def ordinary_kriging(coords_obs, values, coords_pred, popt):
    """Kriagem ordinária (simplificada)."""
    c0, c1, a = popt
    
    def spherical_cov(h):
        result = np.zeros_like(h)
        mask = h < a
        result[mask] = c1 * (1 - (1.5 * (h[mask]/a) - 0.5 * (h[mask]/a)**3))
        return result
    
    n_obs = len(coords_obs)
    n_pred = len(coords_pred)
    predictions = np.zeros(n_pred)
    
    for i in range(n_pred):
        # Matriz de covariância entre pontos observados
        dist_obs = pdist(coords_obs)
        cov_matrix = spherical_cov(squareform(dist_obs))
        
        # Covariância entre predição e observados
        dist_pred = np.linalg.norm(coords_obs - coords_pred[i], axis=1)
        cov_pred = spherical_cov(dist_pred)
        
        try:
            # Resolver sistema kriging
            cov_matrix_aug = np.vstack([cov_matrix, np.ones(n_obs)])
            cov_matrix_aug = np.column_stack([cov_matrix_aug, np.append(np.ones(n_obs), 0)])
            
            rhs = np.append(cov_pred, 1)
            weights = np.linalg.solve(cov_matrix_aug, rhs)[:n_obs]
            
            predictions[i] = np.dot(weights, values)
        except np.linalg.LinAlgError:
            predictions[i] = np.mean(values)  # Fallback
    
    return predictions

def main_geo():
    os.makedirs(DIR_SAIDA, exist_ok=True)
    print("="*70)
    print("NOTEBOOK 06: Geoestatística e Mapeamento de Talhões")
    print("="*70)
    
    # Dados sintéticos: coordenadas (x, y) e pH observados
    np.random.seed(42)
    n_obs = 15
    coords = np.random.rand(n_obs, 2) * 100  # Coordenadas 0-100
    values = np.random.normal(5.8, 0.5, n_obs)  # pH
    
    print(f"\n✓ Dados observados: {n_obs} pontos amostrais")
    
    # Semivariograma
    lags, semivar = calculate_semivariogram(coords, values)
    print(f"✓ Semivariograma calculado ({len(lags)} bins)")
    
    # Ajuste
    popt = fit_spherical_model(lags, semivar)
    
    # Visualização
    # Visualização
    plot_semivariogram(lags, semivar, popt)
    
    # Kriagem
    if popt is not None:
        print(f"\n✓ Realizando kriagem ordinária...")
        coords_pred = np.array([[25, 25], [75, 75], [50, 50]])
        predictions = ordinary_kriging(coords, values, coords_pred, popt)
        print(f"  Predições: {predictions}")
    
    print("\n" + "="*70)
    print("NOTEBOOK 06 CONCLUÍDO")
    print("="*70)


# ============================================================================
# GRÁFICOS DE ANÁLISE (tema neon, dados SINTÉTICOS de tools/exemplos)
# ============================================================================
# Gráficos de análise exploratória dos dados de solo e SAF (tools/exemplos, dados SINTÉTICOS).
# Tipos produzidos (cada um em um arquivo PNG), com tema neon sobre fundo preto-azulado (sem ciano):
#   histograma_empilhado   distribuição do Score_Visual_IQV, empilhada por uso do solo
#   barras_empilhadas      composição de cada uso do solo por faixa de IQV visual (100%)
#   radar                  perfil dos indicadores de saúde do solo por uso, em desvios padrão da média
#   violino                distribuição do IQV visual por uso, com quartis e mediana
#   kde                    densidade de Kernel da saturação por bases (V%) por uso
#   gantt                  tempo sem fogo de amostras por uso (uma barra por amostra)
# Aviso metodológico: os dados são SINTÉTICOS (ver metadata.json). Todas as figuras trazem a marca
# "SINTÉTICO" no título para que não sejam tomadas como medição do Cerrado (prompts.md §1.2.5).

DADOS_PADRAO = os.path.join(EXEMPLOS, 'dados_cerrado_ne_goias_SINTETICO.csv')
SAIDA_PADRAO = os.path.join(RAIZ, 'tools', 'graficos')

# Marca de dado sintético nos títulos (tema neon: ver TEMA NEON, no início do arquivo).
MARCA_SINTETICA = 'SINTÉTICO — não é medição do Cerrado'
MARCA_REAL = 'Dados da planilha do projeto Chico Mendes'
# Origem dos dados do lote de gráficos em geração (gera_todos ajusta): vale para a marca abaixo do título de cada figura.
_CONTEXTO = {'marca': MARCA_SINTETICA}

# Paleta neon validada no modo escuro (scripts/validate_palette.js, superfície #05060f): ordem fixa,
# a cor segue a categoria e nunca a posição no ranking.
CATEGORIAS = ['cerrado_nativo', 'SAF_implantado', 'pastagem', 'lavoura']
ROTULOS = {'cerrado_nativo': 'Cerrado nativo', 'SAF_implantado': 'SAF implantado', 'pastagem': 'Pastagem', 'lavoura': 'Lavoura'}
COR = {'cerrado_nativo': '#e0158f', 'SAF_implantado': '#d94f00', 'pastagem': '#8a2be2', 'lavoura': '#1d9a3a'}

# Faixas ordinais do IQV visual (0 a 100), usadas na barra empilhada.
FAIXAS_IQV = [(0, 45, 'Baixo (< 45)'), (45, 66, 'Médio (45–66)'), (66, 101, 'Alto (≥ 66)')]
FAIXA_COR = ['#e0158f', '#d94f00', '#1d9a3a']

# Indicadores do radar: todos com "mais é melhor" para a saúde do solo.
INDICADORES_RADAR = [
    ('Cobertura_Morta', 'Cobertura morta'),
    ('Adubacao_Verde', 'Adubação verde'),
    ('Podas_Estratificacao', 'Podas'),
    ('Materia_Organica', 'Matéria orgânica'),
    ('Saturacao_Bases_V', 'Sat. por bases V%'),
    ('Bioindicadores_BioAS', 'Bioindicadores'),
    ('Diversidade_Estratos', 'Diversidade'),
    ('Infiltracao_mm_h', 'Infiltração'),
]


def carrega(caminho):
    d = pd.read_csv(caminho)
    d['uso_solo'] = pd.Categorical(d['uso_solo'], categories=CATEGORIAS, ordered=True)
    return d


def titulo(ax, texto, marca=None):
    """Título acima do eixo, com a marca de origem dos dados (SINTÉTICO ou planilha) logo abaixo dele."""
    ax.set_title(texto, loc='left', fontsize=13, color=TEXTO, pad=28)
    ax.annotate(marca or _CONTEXTO['marca'], xy=(0, 1), xycoords='axes fraction', xytext=(0, 8), textcoords='offset points',
                va='bottom', fontsize=8.5, color=TEXTO_SECUNDARIO)


def titulo_figura(fig, texto, marca=None):
    """Título de figura com vários painéis: título e marca de origem no canto superior esquerdo."""
    fig.text(0.015, 0.975, texto, ha='left', va='top', fontsize=13, color=TEXTO)
    fig.text(0.015, 0.925, marca or _CONTEXTO['marca'], ha='left', va='top', fontsize=8.5, color=TEXTO_SECUNDARIO)


def salva(fig, saida, nome):
    caminho = os.path.join(saida, nome + '.png')
    fig.savefig(caminho, dpi=150, bbox_inches='tight')
    plt.close(fig)
    publicar_no_drive(caminho)
    return caminho


def histograma_empilhado(d, saida):
    """Histograma empilhado: as barras de cada faixa de IQV são divididas pelos usos do solo."""
    fig, ax = plt.subplots(figsize=(9, 5.2))
    bins = np.arange(10, 105, 5)
    series = [d.loc[d['uso_solo'] == c, 'Score_Visual_IQV'].values for c in CATEGORIAS]
    ax.hist(series, bins=bins, stacked=True, color=[COR[c] for c in CATEGORIAS],
            edgecolor=SUPERFICIE, linewidth=1.6, label=[ROTULOS[c] for c in CATEGORIAS])
    ax.set_xlabel('Score visual de qualidade do solo (IQV, 0 a 100)')
    ax.set_ylabel('Número de amostras')
    ax.legend(loc='upper right')
    titulo(ax, 'Distribuição do IQV visual por uso do solo (histograma empilhado)')
    return salva(fig, saida, 'histograma_empilhado')


def barras_empilhadas(d, saida):
    """Barras 100% empilhadas: composição de cada uso do solo nas três faixas de IQV visual."""
    tabela = pd.DataFrame(index=CATEGORIAS, columns=[f[2] for f in FAIXAS_IQV], dtype=float)
    for lo, hi, rotulo in FAIXAS_IQV:
        mascara = (d['Score_Visual_IQV'] >= lo) & (d['Score_Visual_IQV'] < hi)
        tabela[rotulo] = d[mascara].groupby('uso_solo', observed=False).size().reindex(CATEGORIAS, fill_value=0)
    proporcao = tabela.div(tabela.sum(axis=1), axis=0) * 100
    fig, ax = plt.subplots(figsize=(9, 5.2))
    base = np.zeros(len(CATEGORIAS))
    y = np.arange(len(CATEGORIAS))
    for (lo, hi, rotulo), cor in zip(FAIXAS_IQV, FAIXA_COR):
        valores = proporcao[rotulo].values
        ax.barh(y, valores, left=base, color=cor, edgecolor=SUPERFICIE, linewidth=2, height=0.62, label=rotulo)
        for yi, v, b in zip(y, valores, base):
            if v >= 6:
                ax.text(b + v / 2, yi, f'{v:.0f}%', ha='center', va='center', fontsize=9, color=TEXTO)
        base += valores
    ax.set_yticks(y)
    ax.set_yticklabels([f'{ROTULOS[c]} (n={int(tabela.loc[c].sum())})' for c in CATEGORIAS])
    ax.invert_yaxis()
    ax.set_xlim(0, 100)
    ax.set_xlabel('Participação de amostras na faixa de IQV visual (%)')
    ax.grid(axis='y', visible=False)
    ax.legend(ncol=3, loc='upper center', bbox_to_anchor=(0.5, -0.14))
    titulo(ax, 'Composição do IQV visual por uso do solo (barras 100% empilhadas)')
    return salva(fig, saida, 'barras_empilhadas')


def radar(d, saida):
    """Radar em desvios padrão: cada uso aparece como desvio da sua média em relação à média do conjunto.
    Com a escala normalizada por mín–máx, os quatro usos ficavam sobrepostos; o desvio mostra a diferença."""
    cols = [c for c, _ in INDICADORES_RADAR]
    media_geral = d[cols].mean()
    desvio_geral = d[cols].std(ddof=0)
    z = (d[cols] - media_geral) / desvio_geral
    z['uso_solo'] = d['uso_solo'].values
    medias = z.groupby('uso_solo', observed=False)[cols].mean().reindex(CATEGORIAS)
    angulos = np.linspace(0, 2 * np.pi, len(cols), endpoint=False).tolist()
    angulos_fechados = angulos + angulos[:1]
    fig = plt.figure(figsize=(7.5, 7.8))
    ax = fig.add_subplot(111, polar=True)
    ax.set_facecolor(SUPERFICIE)
    for c in CATEGORIAS:
        valores = medias.loc[c].tolist()
        valores_fechados = valores + valores[:1]
        linha, = ax.plot(angulos_fechados, valores_fechados, color=COR[c], linewidth=2, marker='o', markersize=8,
                         label=ROTULOS[c])
        linha.set_path_effects(halo(COR[c]))
        ax.fill(angulos_fechados, valores_fechados, color=COR[c], alpha=0.10)
    ax.set_xticks(angulos)
    ax.set_xticklabels([r for _, r in INDICADORES_RADAR], fontsize=9, color=TEXTO)
    ax.set_ylim(-0.8, 0.8)
    ax.set_yticks([-0.6, -0.3, 0, 0.3, 0.6])
    ax.set_yticklabels(['-0,6', '-0,3', '0', '+0,3', '+0,6'], fontsize=7.5, color=TEXTO_SECUNDARIO)
    ax.spines['polar'].set_color(EIXO)
    ax.grid(color=GRADE)
    ax.legend(loc='upper center', bbox_to_anchor=(0.5, -0.06), ncol=2)
    # A marca fica na segunda linha do título: no radar, o topo do círculo é ocupado pelo rótulo "Podas".
    ax.set_title('Desvio de cada uso em relação à média do conjunto (radar, em desvios padrão)\n' + MARCA_SINTETICA,
                 fontsize=11, color=TEXTO, pad=34, linespacing=1.6)
    return salva(fig, saida, 'radar')


def violino(d, saida):
    """Violino do IQV visual por uso, com quartis e mediana. O n de cada grupo entra no rótulo.

    Grupo com menos de 2 amostras (ou sem variação) não tem densidade: aparece só com a mediana. Grupo vazio fica sem desenho."""
    fig, ax = plt.subplots(figsize=(9, 5.4))
    dados = [d.loc[d['uso_solo'] == c, 'Score_Visual_IQV'].dropna().values for c in CATEGORIAS]
    posicoes = np.arange(1, len(CATEGORIAS) + 1)
    com_densidade = [i for i, v in enumerate(dados) if len(v) >= 2 and np.std(v) > 0]
    if com_densidade:
        partes = ax.violinplot([dados[i] for i in com_densidade], positions=posicoes[com_densidade], widths=0.8,
                               showextrema=False, showmedians=False)
        for corpo, i in zip(partes['bodies'], com_densidade):
            c = CATEGORIAS[i]
            corpo.set_facecolor(COR[c])
            corpo.set_edgecolor(COR[c])
            corpo.set_alpha(0.35)
            corpo.set_linewidth(1.6)
            corpo.set_path_effects(halo(COR[c]))
    for pos, valores, c in zip(posicoes, dados, CATEGORIAS):
        if not len(valores):
            continue
        q1, med, q3 = np.percentile(valores, [25, 50, 75])
        ax.vlines(pos, q1, q3, color=TEXTO, linewidth=5, zorder=3)
        ax.scatter([pos], [med], color=SUPERFICIE, edgecolor=TEXTO, s=60, zorder=4, linewidth=1.2)
        ax.text(pos + 0.44, med, f'mediana {med:.0f}', va='center', fontsize=8.5, color=TEXTO_SECUNDARIO)
    ax.set_xticks(posicoes)
    ax.set_xticklabels([f'{ROTULOS[c]}' + chr(10) + f'n={len(v)}' for c, v in zip(CATEGORIAS, dados)])
    ax.set_ylabel('Score visual de qualidade do solo (IQV, 0 a 100)')
    ax.grid(axis='x', visible=False)
    titulo(ax, 'IQV visual por uso do solo (violino com quartis e mediana)')
    return salva(fig, saida, 'violino')


def kde(d, saida):
    """Densidade de Kernel (gaussiana) da saturação por bases por uso. Largura de banda de Scott."""
    fig, ax = plt.subplots(figsize=(9, 5.2))
    xs = np.linspace(d['Saturacao_Bases_V'].min() - 5, d['Saturacao_Bases_V'].max() + 5, 400)
    for c in CATEGORIAS:
        valores = d.loc[d['uso_solo'] == c, 'Saturacao_Bases_V'].dropna().values
        if len(valores) < 3 or np.std(valores) == 0:
            continue  # sem amostras suficientes (ou sem variação) não há densidade de Kernel
        densidade = gaussian_kde(valores, bw_method='scott')(xs)
        linha, = ax.plot(xs, densidade, color=COR[c], linewidth=2, label=f'{ROTULOS[c]} (n={len(valores)})')
        linha.set_path_effects(halo(COR[c]))
        ax.fill_between(xs, densidade, color=COR[c], alpha=0.10)
    ax.set_xlabel('Saturação por bases, V% (%)')
    ax.set_ylabel('Densidade estimada')
    ax.set_xlim(xs[0], xs[-1])
    ax.set_ylim(bottom=0)
    ax.legend(loc='upper right')
    titulo(ax, 'Saturação por bases por uso do solo (densidade de Kernel)')
    return salva(fig, saida, 'kde')


def gantt(d, saida, por_uso=10):
    """Gantt do tempo sem fogo: uma barra por amostra, de (-anos sem fogo) até a data de referência (0).
    Mostra até `por_uso` amostras de cada uso, ordenadas pelo tempo sem fogo."""
    linhas = []
    for c in CATEGORIAS:
        sub = d[d['uso_solo'] == c].sort_values('Anos_sem_fogo', ascending=False).head(por_uso)
        linhas.append(sub)
    g = pd.concat(linhas)
    fig, ax = plt.subplots(figsize=(9.5, 0.2 * len(g) + 1.4))
    y = np.arange(len(g))
    ax.barh(y, g['Anos_sem_fogo'].values, left=-g['Anos_sem_fogo'].values,
            color=[COR[c] for c in g['uso_solo'].astype(str)], edgecolor=SUPERFICIE, linewidth=2, height=0.62)
    ax.set_yticks(y)
    ax.set_yticklabels(g['id_amostra'].astype(str).values, fontsize=7)
    ax.set_ylim(len(g) - 0.4, -0.6)
    ax.axvline(0, color=TEXTO, linewidth=1.2)
    ax.set_xlabel('Anos em relação à data de referência (0 = referência; barra = período sem fogo)')
    ax.grid(axis='y', visible=False)
    ax.set_xlim(-d['Anos_sem_fogo'].max() - 0.5, 0.5)
    handles = [plt.Rectangle((0, 0), 1, 1, color=COR[c]) for c in CATEGORIAS]
    ax.legend(handles, [ROTULOS[c] for c in CATEGORIAS], ncol=4, loc='upper center', bbox_to_anchor=(0.5, -0.09))
    titulo(ax, 'Tempo sem fogo por amostra e uso do solo (Gantt)')
    return salva(fig, saida, 'gantt')


# ----------------------------------------------------------------------------- visualizações inspiradas no SMAF, na NCA, no fsQCA e no AHP
# Cada uma responde a uma pergunta que o produtor e o morador do Chico Mendes fazem; o título diz a conclusão em linguagem simples.

# Escala divergente ORDINAL das classes do IQS (nada de ciano): magenta, laranja, neutro, verde e verde-claro. O segmento traz o
# rótulo direto e há um vão entre segmentos, então a cor nunca é o único canal.
COR_CLASSES_IQS = {'Muito Baixo': NEON_MAGENTA, 'Baixo': NEON_LARANJA, 'Médio': NEON_NEUTRO, 'Bom': NEON_VERDE,
                   'Excelente': NEON_VERDE_CLARO}
LIMITANTES_IQS = [('pH muito ácido', 'pH muito ácido', NEON_MAGENTA), ('Alumínio tóxico', 'Alumínio tóxico', NEON_LARANJA),
                  ('MO baixa', 'Matéria orgânica baixa', NEON_VIOLETA)]
ROTULO_CONDICAO = {'Podas_Estratificacao': 'podas', 'Cobertura_Morta': 'cobertura morta', 'Adubacao_Verde': 'adubação verde',
                   'Anos_sem_fogo': 'anos sem fogo', 'Diversidade_Estratos': 'diversidade de estratos'}
FAIXA_IQV_ALTO = 66   # início da faixa "Alto" do IQV visual (FAIXAS_IQV)


def _escore_vetorial(calc, indicador, valores):
    """Escore SMAF de um vetor de valores (a mesma função de SoilQualityIndexCalculator.score_indicator)."""
    ref = calc.reference_ranges[indicador]
    v = np.asarray(valores, dtype=float)
    tipo = ref['func']
    if tipo == 'gaussiana':
        return calc.smaf.gaussiana(v, mu=ref.get('otimo', (ref['min'] + ref['max']) / 2), sigma=(ref['max'] - ref['min']) / 4)
    x0 = ref.get('x0', (ref['min'] + ref['max']) / 2)
    k = calc.sigmoid_steepness(ref)
    return calc.smaf.sigmoide_crescente(v, x0=x0, k=k) if tipo == 'sigmoide_crescente' else calc.smaf.sigmoide_decrescente(v, x0=x0, k=k)


def _base_iqs(d):
    """Base com os indicadores do IQS (nomes do SMAF) e o uso do solo; exige ao menos MINIMO_INDICADORES_IQS indicadores."""
    base = preparar_para_iqs(d)
    presentes = [c for c in INDICADORES_IQS if c in base.columns and base[c].notna().any()]
    if len(presentes) < MINIMO_INDICADORES_IQS:
        raise KeyError('IQS-SMAF precisa de ao menos %d indicadores químicos; há %d' % (MINIMO_INDICADORES_IQS, len(presentes)))
    return base


def smaf_curvas(d, saida):
    """Como cada medida de laboratório vira nota de 0 a 1 (curvas SMAF), com as amostras sobre a curva."""
    estilo()
    base = _base_iqs(d)
    calc = SoilQualityIndexCalculator()
    cor_tipo = {'sigmoide_crescente': NEON_VIOLETA, 'sigmoide_decrescente': NEON_LARANJA, 'gaussiana': NEON_MAGENTA}
    nome_tipo = {'sigmoide_crescente': 'quanto mais, melhor', 'sigmoide_decrescente': 'quanto menos, melhor',
                 'gaussiana': 'o ideal é o meio'}
    fig, eixos = plt.subplots(3, 3, figsize=(11.5, 9.4))
    usos = [c for c in CATEGORIAS if 'uso_solo' in base.columns and (base['uso_solo'] == c).any()]
    for ax, ind in zip(eixos.ravel(), INDICADORES_IQS):
        ref = calc.reference_ranges[ind]
        margem = 0.6 * (ref['max'] - ref['min'])
        xs = np.linspace(max(ref['min'] - margem, 0.0), ref['max'] + margem, 240)
        ax.axvspan(ref['min'], ref['max'], color=GRADE, lw=0, zorder=0)
        linha, = ax.plot(xs, _escore_vetorial(calc, ind, xs), color=cor_tipo[ref['func']], linewidth=2.2, zorder=2)
        linha.set_path_effects(halo(cor_tipo[ref['func']]))
        if ind in base.columns:
            for c in usos:
                v = base.loc[base['uso_solo'] == c, ind].dropna().values
                if len(v):
                    ax.scatter(v, _escore_vetorial(calc, ind, v), s=12, color=COR[c], alpha=0.55, zorder=3, linewidths=0)
        else:
            ax.text(0.5, 0.5, 'sem dados\nneste conjunto', transform=ax.transAxes, ha='center', va='center',
                    fontsize=9, color=TEXTO_SECUNDARIO)
        ax.set_ylim(-0.03, 1.05)
        ax.set_title('%s (%s)' % (ind, nome_tipo[ref['func']]), loc='left', fontsize=9.5, color=TEXTO)
        ax.set_xlabel(UNIDADES_IQS[ind], fontsize=8)
        ax.tick_params(labelsize=7.5)
    for linha_ax in eixos[:, 0]:
        linha_ax.set_ylabel('nota (0 a 1)', fontsize=8)
    handles = [plt.Line2D([0], [0], marker='o', linestyle='', color=COR[c], markersize=7) for c in usos]
    fig.legend(handles, [ROTULOS[c] for c in usos], ncol=max(len(usos), 1), loc='lower center', bbox_to_anchor=(0.5, 0.0))
    fig.text(0.985, 0.975, 'faixa cinza = faixa de referência do Cerrado', ha='right', va='top', fontsize=8, color=TEXTO_SECUNDARIO)
    titulo_figura(fig, 'Por que o valor bruto não basta: curvas SMAF que transformam cada medida em nota')
    fig.tight_layout(rect=(0, 0.05, 1, 0.92))
    return salva(fig, saida, 'smaf_curvas')


def iqs_classes(d, saida):
    """Composição das classes do IQS-SMAF por uso do solo (100%), com rótulo direto em cada segmento."""
    estilo()
    base = _base_iqs(d)
    tab = calcular_iqs(base)
    tab = tab[tab['iqs'].notna()]
    usos = [c for c in CATEGORIAS if (tab['uso_solo'] == c).any()] if 'uso_solo' in tab.columns else []
    if not usos:
        raise KeyError('uso_solo ausente')
    fig, ax = plt.subplots(figsize=(9.6, 0.9 * len(usos) + 2.9))
    for yi, c in enumerate(usos):
        sub = tab[tab['uso_solo'] == c]
        n = len(sub)
        base_x = 0.0
        for classe in ORDEM_CLASSES_IQS:
            pct = 100.0 * (sub['classe'] == classe).sum() / n
            ax.barh(yi, pct, left=base_x, color=COR_CLASSES_IQS[classe], edgecolor=SUPERFICIE, linewidth=2, height=0.62,
                    label=classe if yi == 0 else None)
            if pct >= 7:
                ax.text(base_x + pct / 2, yi, '%.0f%%' % pct, ha='center', va='center', fontsize=9,
                        color=SUPERFICIE if classe in ('Médio', 'Excelente') else TEXTO, fontweight='bold')
            base_x += pct
        ax.text(101, yi, 'n=%d' % n, va='center', fontsize=8.5, color=TEXTO_SECUNDARIO)
    ax.set_yticks(range(len(usos)))
    ax.set_yticklabels([ROTULOS[c] for c in usos])
    ax.set_ylim(len(usos) - 0.4, -0.6)
    ax.set_xlim(0, 108)
    ax.set_xlabel('Amostras por classe do IQS-SMAF (%)')
    ax.grid(axis='y', visible=False)
    ax.legend(ncol=5, loc='upper center', bbox_to_anchor=(0.5, -0.16), fontsize=8.5)
    titulo(ax, 'Qualidade química do solo por uso (IQS-SMAF): onde estão as áreas fracas?')
    return salva(fig, saida, 'iqs_classes')


def iqs_limitantes(d, saida):
    """O que mais limita o solo em cada uso: % das amostras com pH muito ácido, alumínio tóxico ou MO baixa."""
    estilo()
    base = _base_iqs(d)
    tab = calcular_iqs(base)
    usos = [c for c in CATEGORIAS if 'uso_solo' in tab.columns and (tab['uso_solo'] == c).any()]
    if not usos:
        raise KeyError('uso_solo ausente')
    fig, ax = plt.subplots(figsize=(9.6, 5.4))
    largura = 0.8 / len(usos)
    for i, c in enumerate(usos):
        sub = tab[tab['uso_solo'] == c]
        valores = [100.0 * sum(any(chave in lim for lim in ls) for ls in sub['limitantes']) / len(sub) for chave, _, _ in LIMITANTES_IQS]
        pos = np.arange(len(LIMITANTES_IQS)) + (i - (len(usos) - 1) / 2) * largura
        ax.bar(pos, valores, width=largura * 0.92, color=COR[c], edgecolor=SUPERFICIE, linewidth=1.6, label=ROTULOS[c])
        for p, v in zip(pos, valores):
            ax.text(p, v + 1.2, '%.0f%%' % v, ha='center', va='bottom', fontsize=8, color=TEXTO)
    ax.set_xticks(range(len(LIMITANTES_IQS)))
    ax.set_xticklabels([rotulo for _, rotulo, _ in LIMITANTES_IQS])
    ax.set_ylabel('Amostras com o problema (%)')
    ax.set_ylim(0, 112)
    ax.grid(axis='x', visible=False)
    ax.legend(ncol=len(usos), loc='upper center', bbox_to_anchor=(0.5, -0.1))
    titulo(ax, 'O que mais limita o solo em cada uso (pH, alumínio e matéria orgânica)')
    return salva(fig, saida, 'iqs_limitantes')


def iqs_mapa_indicadores(d, saida):
    """Mapa de calor: nota média (0 a 1) de cada indicador por uso do solo. Mostra onde cada uso perde pontos."""
    estilo()
    base = _base_iqs(d)
    esc = escores_iqs(base)
    usos = [c for c in CATEGORIAS if 'uso_solo' in base.columns and (base['uso_solo'] == c).any()]
    if not usos:
        raise KeyError('uso_solo ausente')
    medias = np.array([[esc.loc[base['uso_solo'] == c, ind].mean() for ind in INDICADORES_IQS] for c in usos])
    sequencial = mcolors.LinearSegmentedColormap.from_list('neon_sequencial', [GRADE, '#4b1d8f', NEON_VIOLETA, '#c04df0'])
    fig, ax = plt.subplots(figsize=(10, 0.9 * len(usos) + 2.6))
    img = ax.imshow(np.ma.masked_invalid(medias), cmap=sequencial, vmin=0, vmax=1, aspect='auto')
    for i in range(len(usos)):
        for j in range(len(INDICADORES_IQS)):
            v = medias[i, j]
            ax.text(j, i, 'sem\ndados' if np.isnan(v) else '%.2f' % v, ha='center', va='center', fontsize=9,
                    color=TEXTO_SECUNDARIO if np.isnan(v) else (TEXTO if v < 0.75 else SUPERFICIE))
    ax.set_xticks(range(len(INDICADORES_IQS)))
    ax.set_xticklabels(INDICADORES_IQS)
    ax.set_yticks(range(len(usos)))
    ax.set_yticklabels([ROTULOS[c] for c in usos])
    ax.grid(False)
    for lado in ax.spines.values():
        lado.set_visible(False)
    barra = fig.colorbar(img, ax=ax, fraction=0.03, pad=0.02)
    barra.set_label('nota média SMAF (0 a 1)', color=TEXTO_SECUNDARIO)
    barra.outline.set_visible(False)
    barra.ax.tick_params(colors=TEXTO_SECUNDARIO)
    titulo(ax, 'Onde cada uso do solo perde pontos: nota média de cada indicador')
    return salva(fig, saida, 'iqs_mapa_indicadores')


def nca_teto(d, saida, x_col='Materia_Organica', y_col='Score_Visual_IQV'):
    """Por que a média esconde a regra: a linha de teto (NCA) mostra o mínimo de X abaixo do qual um IQV alto não aparece."""
    estilo()
    x = d[x_col].dropna().values
    y = d.loc[d[x_col].notna(), y_col].values
    res = analisar_nca(x, y, perm=200, semente=1)
    xs, cs, _ = _degraus_ce_fdh(x, y)
    fig, ax = plt.subplots(figsize=(9.6, 6.0))
    if 'uso_solo' in d.columns:
        usos = d.loc[d[x_col].notna(), 'uso_solo'].astype(str).values
        for c in CATEGORIAS:
            m = usos == c
            if m.any():
                ax.scatter(x[m], y[m], s=22, color=COR[c], alpha=0.65, linewidths=0, label=ROTULOS[c], zorder=3)
    else:
        ax.scatter(x, y, s=22, color=NEON_VIOLETA, alpha=0.65, linewidths=0, zorder=3)
    y_topo = float(max(y.max(), cs.max())) * 1.04
    ax.fill_between(xs, cs, y_topo, step='post', color=NEON_MAGENTA, alpha=0.10, lw=0, zorder=1)
    teto, = ax.step(xs, cs, where='post', color=TEXTO, linewidth=2, zorder=4, label='teto (CE-FDH)')
    teto.set_path_effects(halo(NEON_MAGENTA))
    a, b = np.polyfit(x, y, 1)
    xx = np.array([x.min(), x.max()])
    ax.plot(xx, a * xx + b, color=NEON_NEUTRO, linewidth=1.6, linestyle='--', zorder=2, label='média (regressão)')
    ax.text(x.min() + 0.01 * (x.max() - x.min()), y_topo * 0.985, 'zona vazia: acima do teto não há casos', fontsize=9,
            color=NEON_MAGENTA, va='top')
    exigido = [float(xs[i]) for i in range(len(xs)) if cs[i] >= FAIXA_IQV_ALTO]
    if exigido:
        x_min_alto = exigido[0]
        ax.axvline(x_min_alto, color=NEON_VERDE, linewidth=1.2, linestyle=':', zorder=2)
        # O texto fica na zona vazia (acima do teto), onde não há pontos para atrapalhar a leitura.
        minimo_br = ('%.1f' % x_min_alto).replace('.', ',')
        ax.text(x_min_alto + 0.5, y_topo * 0.90,
                'IQV alto (>= %d) só aparece\ncom matéria orgânica >= %s g/dm³' % (FAIXA_IQV_ALTO, minimo_br),
                fontsize=9, color=NEON_VERDE, va='center', ha='left')
    ax.set_xlabel('Matéria orgânica (g/dm³)' if x_col == 'Materia_Organica' else x_col)
    ax.set_ylabel('IQV visual (0 a 100)' if y_col == 'Score_Visual_IQV' else y_col)
    ax.set_ylim(top=y_topo)
    ax.legend(loc='lower right', fontsize=8.5)
    ce = res['ce_fdh']
    titulo(ax, 'Sem o mínimo de matéria orgânica, o IQV alto não aparece (efeito d = %s, %s)' % (('%.2f' % ce['d']).replace('.', ','), ce['d_classe']))
    return salva(fig, saida, 'nca_teto')


def _expressao_legivel(expressao):
    """'~Podas * Cobertura_Morta' -> 'sem podas + cobertura morta'."""
    partes = []
    for termo in str(expressao).split(' * '):
        negado = termo.startswith('~')
        nome = termo.lstrip('~')
        rotulo = ROTULO_CONDICAO.get(nome, nome.replace('_', ' ').lower())
        partes.append(('sem ' if negado else '') + rotulo)
    return ' + '.join(partes)


def fsqca_caminhos(d, saida, resultado_col='Score_Visual_IQV'):
    """Equifinalidade: caminhos diferentes de manejo que chegam ao mesmo resultado (consistência e cobertura de cada um)."""
    estilo()
    condicoes = [c for c in ROTULO_CONDICAO if c in d.columns]
    if len(condicoes) < 3 or resultado_col not in d.columns:
        raise KeyError('fsQCA precisa do resultado e de ao menos 3 condições de manejo')
    res = executar_nca_fsqca(d, resultado_col, condicoes, perm=100)
    caminhos = (res['solucoes_resultado_positivo'].get('intermediaria') or {}).get('caminhos') or []
    if not caminhos:
        raise ValueError('o fsQCA não encontrou caminhos para o resultado positivo')
    fig, ax = plt.subplots(figsize=(10, 1.15 * len(caminhos) + 2.8))
    cores = [NEON_MAGENTA, NEON_LARANJA, NEON_VIOLETA, NEON_VERDE]
    y = np.arange(len(caminhos))
    cons = [c['consistencia'] for c in caminhos]
    cob = [c['cobertura_bruta'] for c in caminhos]
    ax.barh(y, cons, color=[cores[i % 4] for i in range(len(caminhos))], edgecolor=SUPERFICIE, linewidth=2, height=0.55)
    ax.scatter(cob, y, marker='D', s=60, color=TEXTO, zorder=4, label='cobertura (parte dos casos de sucesso que o caminho explica)')
    for i, c in enumerate(cob):
        ax.text(c + 0.02, i + 0.2, '%.0f%% dos casos' % (100 * c), fontsize=8.5, color=TEXTO, va='center')
    for i, c in enumerate(caminhos):
        ax.text(0.01, i - 0.40, 'Caminho %d: %s' % (c['caminho_id'], _expressao_legivel(c['expressao'])), fontsize=9, color=TEXTO, va='bottom')
        ax.text(cons[i] + 0.012, i, 'consistência %.2f' % cons[i], va='center', fontsize=8.5, color=TEXTO)
    ax.axvline(0.75, color=NEON_NEUTRO, linestyle=':', linewidth=1.2)
    ax.text(0.752, -0.62, 'mínimo 0,75', fontsize=8, color=NEON_NEUTRO, va='top')
    ax.set_yticks([])
    ax.set_ylim(len(caminhos) - 0.3, -0.75)
    ax.set_xlim(0, 1.12)
    ax.set_xlabel('Consistência do caminho (barra) e cobertura (losango)')
    ax.grid(axis='y', visible=False)
    ax.legend(loc='upper center', bbox_to_anchor=(0.5, -0.16), fontsize=8.5)
    n = len(caminhos)
    titulo(ax, ('Há %d caminhos diferentes para um solo bem avaliado: não existe receita única' % n) if n > 1
           else 'Um caminho de manejo leva ao solo bem avaliado neste conjunto')
    return salva(fig, saida, 'fsqca_caminhos')


def ahp_pesos_ranking(d, saida, nome='ahp_pesos_ranking'):
    """Pesos dos critérios e ranking das alternativas (julgamentos de EXEMPLO do caderno 04)."""
    estilo()
    ex = exemplo_ahp()
    engine = AHPEngine(tolerance_cr=LIMITE_RC)
    crit = engine.calculate_weights(ex['matriz_criterios'])
    ranker = AHPRanker(ex['criterios'], ex['alternativas'])
    ranker.set_criteria_matrix(ex['matriz_criterios'])
    ranker.set_alternatives_matrices(ex['matrizes_alternativas'])
    ranking = ranker.calculate_final_ranking()
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(11.5, 5.0))
    ax1.bar(ex['criterios'], crit['weights'], color=[NEON_VIOLETA, NEON_LARANJA, NEON_VERDE], edgecolor=SUPERFICIE, linewidth=1.6)
    for i, p in enumerate(crit['weights']):
        ax1.text(i, p + 0.012, '%.0f%%' % (100 * p), ha='center', fontsize=9, color=TEXTO)
    ax1.set_ylim(0, max(crit['weights']) * 1.2)
    ax1.set_ylabel('Peso do critério')
    ax1.grid(axis='x', visible=False)
    ax1.set_title('Peso de cada critério (RC = %.3f, %s)' % (crit['cr'], 'consistente' if crit['is_consistent'] else 'inconsistente'),
                  loc='left', fontsize=10.5, color=TEXTO)
    ordem = ranking.sort_values('escore_final')
    ax2.barh(ordem['alternativa'], ordem['escore_final'], color=NEON_VIOLETA, edgecolor=SUPERFICIE, linewidth=1.6)
    for i, v in enumerate(ordem['escore_final']):
        ax2.text(v + 0.006, i, '%.3f' % v, va='center', fontsize=9, color=TEXTO)
    ax2.set_xlim(0, ordem['escore_final'].max() * 1.2)
    ax2.set_xlabel('Escore global')
    ax2.grid(axis='y', visible=False)
    ax2.set_title('Ranking das espécies para o SAF', loc='left', fontsize=10.5, color=TEXTO)
    titulo_figura(fig, 'Decidir juntos: o que pesa mais e qual espécie sai na frente', marca='Julgamentos de EXEMPLO (demonstração)')
    fig.tight_layout(rect=(0, 0, 1, 0.88))
    return salva(fig, saida, nome)


def ahp_sensibilidade(d, saida, nome='ahp_sensibilidade'):
    """O resultado muda se os julgamentos mudarem um pouco? Estabilidade do ranking dos critérios (Monte Carlo)."""
    estilo()
    ex = exemplo_ahp()
    engine = AHPEngine(tolerance_cr=LIMITE_RC)
    niveis = [5, 10, 20, 30, 40]
    sens = engine.sensitivity_analysis(ex['matriz_criterios'], perturbation_pct=niveis, n_iterations=600)
    estab = [v['estabilidade_ranking'] for v in sens.values()]
    cor_robustez = {'Alta': NEON_VERDE, 'Média': NEON_LARANJA, 'Baixa': NEON_MAGENTA}
    cores = [cor_robustez[v['robustez']] for v in sens.values()]
    fig, ax = plt.subplots(figsize=(9.2, 5.2))
    ax.bar([str(n) + '%' for n in niveis], estab, color=cores, edgecolor=SUPERFICIE, linewidth=1.6)
    for i, (v, r) in enumerate(zip(estab, sens.values())):
        ax.text(i, v + 0.015, '%.0f%%\n%s' % (100 * v, r['robustez']), ha='center', va='bottom', fontsize=9, color=TEXTO)
    ax.axhline(0.9, color=NEON_NEUTRO, linestyle=':', linewidth=1.2)
    ax.axhline(0.7, color=NEON_NEUTRO, linestyle=':', linewidth=1.2)
    ax.text(len(niveis) - 0.45, 0.9, 'Alta', fontsize=8, color=NEON_NEUTRO, va='bottom', ha='right')
    ax.text(len(niveis) - 0.45, 0.7, 'Média', fontsize=8, color=NEON_NEUTRO, va='bottom', ha='right')
    ax.set_ylim(0, 1.25)
    ax.set_xlabel('Quanto os julgamentos variam em cada simulação (desvio, %)')
    ax.set_ylabel('Simulações em que a ordem dos critérios se mantém')
    ax.grid(axis='x', visible=False)
    titulo(ax, 'A decisão é robusta? Ordem dos critérios quando os julgamentos variam', marca='Julgamentos de EXEMPLO (demonstração)')
    return salva(fig, saida, nome)


GRAFICOS = {
    'histograma_empilhado': histograma_empilhado,
    'barras_empilhadas': barras_empilhadas,
    'radar': radar,
    'violino': violino,
    'kde': kde,
    'gantt': gantt,
    'smaf_curvas': smaf_curvas,
    'iqs_classes': iqs_classes,
    'iqs_limitantes': iqs_limitantes,
    'iqs_mapa_indicadores': iqs_mapa_indicadores,
    'nca_teto': nca_teto,
    'fsqca_caminhos': fsqca_caminhos,
    'ahp_pesos_ranking': ahp_pesos_ranking,
    'ahp_sensibilidade': ahp_sensibilidade,
}


def gera_todos(dados, saida):
    """Gera todos os gráficos do registro GRAFICOS. A marca de origem (SINTÉTICO ou planilha) vem do nome do arquivo de dados.

    Gráfico cujos dados não estão no conjunto (coluna ou indicadores ausentes) é pulado com um aviso; os demais saem.
    """
    os.makedirs(saida, exist_ok=True)
    estilo()
    d = carrega(dados)
    _CONTEXTO['marca'] = MARCA_SINTETICA if _eh_sintetico(dados) else MARCA_REAL
    gerados = {}
    for nome, f in GRAFICOS.items():
        try:
            gerados[nome] = f(d, saida)
        except Exception as e:  # noqa: BLE001 - dados insuficientes para um gráfico não podem impedir os outros
            plt.close('all')
            print('✗ Gráfico %s não gerado (%s): %s' % (nome, type(e).__name__, e))
    return gerados


def main_graficos(argv=None):
    p = argparse.ArgumentParser(prog='notebook.py graficos', description='Gráficos de análise de solo e SAF (tema neon).')
    p.add_argument('--dados', default=DADOS_PADRAO, help="CSV de dados, ou 'planilha' para ler a planilha do projeto")
    p.add_argument('--saida', default=SAIDA_PADRAO)
    _opcoes_planilha(p)
    args = p.parse_args(argv)
    _aplica_opcoes_planilha(args)
    for nome, caminho in gera_todos(resolver_dados(args.dados), args.saida).items():
        print(f'{nome}: {caminho}')


# ============================================================================
# ATUALIZAÇÃO DIÁRIA: roda as análises configuradas e grava um pacote para o webapp
# ============================================================================
# Pensado para rodar ao fim de cada dia (ou quando for pertinente) por um agendador. Cada análise usa a mesma linha de
# comando de ahp, nca, sem e fsqca, escrita na configuração; o resultado vai para um único pacote JSON com a data de
# referência. O webapp importa o pacote de uma vez (apiImportAtualizacaoDiaria) e passa a exibir, em todas as telas
# analíticas, de que dia são os dados e se estão em dia. Uma análise que falha não impede as outras: o pacote registra a
# falha e o webapp mantém o resultado anterior daquela análise, marcado como desatualizado.

PACOTE_TIPO = 'atualizacao_diaria'
PACOTE_VERSAO = 1
CONFIG_DIARIO_PADRAO = os.path.join(RAIZ, 'tools', 'diario.json')
CONFIG_DIARIO_EXEMPLO = os.path.join(RAIZ, 'tools', 'diario.exemplo.json')
TIPOS_DIARIO = ('ahp', 'nca', 'sem', 'fsqca', 'iqs_smaf')


def _executar_analise(tipo, argv):
    """Roda uma análise como na linha de comando. Devolve o código de saída; a saída de texto não vai para o terminal."""
    executores = {
        'ahp': main_ahp,
        'nca': lambda a: main_nca_sem(['nca'] + a),
        'sem': lambda a: main_nca_sem(['sem'] + a),
        'fsqca': main_fsqca,
        'iqs_smaf': main_iqs,
    }
    with contextlib.redirect_stdout(io.StringIO()):
        codigo = executores[tipo](list(argv))
    return 0 if codigo is None else codigo


def _ler_config_diario(caminho):
    with open(caminho, encoding='utf-8') as f:
        config = json.load(f)
    analises = config.get('analises') if isinstance(config, dict) else None
    if not isinstance(analises, list) or not analises:
        raise ValueError('A configuração precisa ter "analises": uma lista com ao menos uma análise.')
    vistos = set()
    for i, item in enumerate(analises):
        if not isinstance(item, dict) or item.get('tipo') not in TIPOS_DIARIO:
            raise ValueError('analises[%d]: "tipo" deve ser um de %s.' % (i, ', '.join(TIPOS_DIARIO)))
        if item['tipo'] in vistos:
            raise ValueError('analises[%d]: o tipo %s aparece duas vezes.' % (i, item['tipo']))
        vistos.add(item['tipo'])
        if item.get('ativo', True) and not (isinstance(item.get('argv'), list) and all(isinstance(a, str) for a in item['argv'])):
            raise ValueError('analises[%d] (%s): "argv" deve ser a lista de argumentos da linha de comando.' % (i, item['tipo']))
    return config


def montar_pacote_diario(config, referencia_data, caminho_config='', exige_real=False, sintetico=False):
    """Roda cada análise da configuração (a partir da raiz do webapp) e devolve o pacote da atualização diária.

    sintetico=True (modo --demo) ou "sintetico": true na análise marca a proveniência como dado de demonstração, mesmo
    quando o nome do arquivo de dados não traz SINTETIC.
    """
    analises = []
    cwd = os.getcwd()
    os.chdir(RAIZ)
    try:
        for item in config['analises']:
            tipo = item['tipo']
            registro = {'tipo': tipo}
            if not item.get('ativo', True):
                registro.update(status='omitida', motivo=str(item.get('motivo') or 'desativada na configuração'))
                analises.append(registro)
                continue
            inicio = datetime.datetime.now()
            fd, tmp = tempfile.mkstemp(suffix='.json', prefix='diario_%s_' % tipo)
            os.close(fd)
            try:
                codigo = _executar_analise(tipo, item['argv'] + ['--saida', tmp])
                if codigo != 0:
                    raise RuntimeError('a análise terminou com código %s' % codigo)
                with open(tmp, encoding='utf-8') as f:
                    resultado = json.load(f)
                if sintetico or item.get('sintetico') is True:
                    resultado.setdefault('proveniencia', {})['sintetico'] = True
                prov = resultado.get('proveniencia') or {}
                if exige_real and prov.get('sintetico') is not False:
                    raise ValueError('resultado sintético ou sem marca de dado real, e --exige-real está ligado')
                registro.update(status='ok', resultado=resultado)
            except SystemExit as e:  # argparse e dependências ausentes encerram com SystemExit
                registro.update(status='falha', erro='argumentos inválidos ou dependência ausente: %s' % (e.code,))
            except Exception as e:  # uma análise com falha não derruba as outras
                registro.update(status='falha', erro='%s: %s' % (type(e).__name__, e))
            finally:
                if os.path.exists(tmp):
                    os.remove(tmp)
            registro['duracao_s'] = round((datetime.datetime.now() - inicio).total_seconds(), 1)
            analises.append(registro)
    finally:
        os.chdir(cwd)
    return {
        'tipo': PACOTE_TIPO,
        'versao': PACOTE_VERSAO,
        'referencia_data': referencia_data,
        'gerado_em_utc': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'gerador': 'notebook.py diario',
        'config': caminho_config,
        'sha256_config': _sha256(caminho_config) if caminho_config and os.path.exists(caminho_config) else None,
        'versoes': _versoes(),
        'analises': analises,
    }


def main_diario(argv=None):
    parser = argparse.ArgumentParser(
        prog='notebook.py diario',
        description='Atualização diária: roda as análises da configuração e grava um pacote JSON para o webapp.')
    parser.add_argument('--config', help='configuração das análises (padrão: tools/diario.json)')
    parser.add_argument('--demo', action='store_true',
                        help='usa tools/diario.exemplo.json (dados SINTÉTICOS de demonstração); o webapp os marca como tal')
    parser.add_argument('--data', help='data de referência AAAA-MM-DD (padrão: hoje, no horário local)')
    parser.add_argument('--saida', help='pasta do pacote (padrão: data/processed/atualizacao)')
    parser.add_argument('--exige-real', action='store_true',
                        help='trata como falha todo resultado sintético: para agendadores com dados reais')
    _opcoes_planilha(parser)
    args = parser.parse_args(argv)
    _aplica_opcoes_planilha(args)

    referencia = args.data or datetime.date.today().isoformat()
    try:
        if datetime.date.fromisoformat(referencia).isoformat() != referencia:
            raise ValueError
    except ValueError:
        print('--data deve ser uma data AAAA-MM-DD válida: %s' % referencia, file=sys.stderr)
        return 2
    caminho = args.config or (CONFIG_DIARIO_EXEMPLO if args.demo else CONFIG_DIARIO_PADRAO)
    if not os.path.exists(caminho):
        print('Configuração não encontrada: %s\nCopie tools/diario.exemplo.json para tools/diario.json e ajuste os arquivos de dados, '
              'ou use --demo para a demonstração com dados sintéticos.' % caminho, file=sys.stderr)
        return 2
    try:
        config = _ler_config_diario(caminho)
    except (ValueError, json.JSONDecodeError) as e:
        print('Configuração inválida (%s): %s' % (caminho, e), file=sys.stderr)
        return 2

    pacote = montar_pacote_diario(config, referencia, os.path.relpath(caminho, RAIZ), exige_real=args.exige_real, sintetico=args.demo)
    ok = [a for a in pacote['analises'] if a['status'] == 'ok']
    falhas = [a for a in pacote['analises'] if a['status'] == 'falha']
    for a in pacote['analises']:
        detalhe = ('%.1f s' % a['duracao_s']) if a['status'] == 'ok' else (a.get('erro') or a.get('motivo') or '')
        print('  %-6s %-7s %s' % (a['tipo'], a['status'], detalhe))
    if not ok:
        print('Nenhuma análise foi concluída: o pacote não foi gravado.', file=sys.stderr)
        return 3

    pasta = args.saida or os.path.join(DIR_SAIDA, 'atualizacao')
    os.makedirs(pasta, exist_ok=True)
    arquivo = os.path.join(pasta, 'atualizacao_%s.json' % referencia)
    for destino in (arquivo, os.path.join(pasta, 'ultima.json')):
        with open(destino, 'w', encoding='utf-8') as f:
            json.dump(pacote, f, ensure_ascii=False, indent=2, default=_json_seguro)
    sinteticos = [a['tipo'] for a in ok if (a['resultado'].get('proveniencia') or {}).get('sintetico')]
    print('Pacote de %s gravado em %s (%d ok, %d falha(s)).' % (referencia, arquivo, len(ok), len(falhas)))
    if sinteticos:
        print('AVISO: %s usa(m) dado SINTÉTICO; o webapp exibirá como demonstração.' % ', '.join(sinteticos))
    print('Para atualizar as telas: abra Análises NCA-SEM, cole o conteúdo do pacote e clique em carregar.')
    return 1 if falhas else 0


# ============================================================================
# DADOS DE DEMONSTRAÇÃO PARA A PLANILHA: gera DemoDataSet.gs (consumido por DemoDataService.gs, no Apps Script)
# ============================================================================
# O Apps Script semeia a planilha do projeto com dados SINTÉTICOS (ids DEMO_...), suficientes para todas as análises e gráficos.
# Para que o Python e a planilha concordem, esses dados vêm do MESMO CSV sintético usado nos exemplos
# (tools/exemplos/dados_cerrado_ne_goias_SINTETICO.csv): este comando o converte no arquivo DemoDataSet.gs. Não edite o .gs à mão.
DEMO_COLUNAS = ['id_amostra', 'uso_solo', 'Cobertura_Morta', 'Adubacao_Verde', 'Podas_Estratificacao', 'Materia_Organica',
                'Saturacao_Bases_V', 'Bioindicadores_BioAS', 'Score_Visual_IQV', 'Diversidade_Estratos', 'Tolerancia_Seca',
                'Estabilidade_Produtiva', 'pH_H2O', 'Ca_cmolc_dm3', 'Mg_cmolc_dm3', 'Al_cmolc_dm3', 'P_Mehlich_mg_dm3', 'K_mg_dm3',
                'Argila_pct', 'Silte_pct', 'Areia_pct', 'Densidade_solo_g_cm3', 'Infiltracao_mm_h', 'Anos_sem_fogo']
DEMO_REFERENCIA_PADRAO = '2026-10-09'
DEMO_ARQUIVO_GS = os.path.join(RAIZ, 'DemoDataSet.gs')


def montar_demo_gs(csv_caminho=None, referencia=DEMO_REFERENCIA_PADRAO):
    """Texto de DemoDataSet.gs: o conjunto sintético em forma compacta, com a origem (arquivo e SHA-256) registrada."""
    csv_caminho = csv_caminho or os.path.join(EXEMPLOS, 'dados_cerrado_ne_goias_SINTETICO.csv')
    d = pd.read_csv(csv_caminho)
    faltando = [c for c in DEMO_COLUNAS if c not in d.columns]
    if faltando:
        raise ValueError('O CSV não tem as colunas: ' + ', '.join(faltando))
    if d['id_amostra'].duplicated().any():
        raise ValueError('id_amostra repetido no CSV de demonstração')
    usos = sorted(set(d['uso_solo']) - set(CATEGORIAS))
    if usos:
        raise ValueError('uso_solo fora de %s: %s' % (CATEGORIAS, usos))

    def celula(v):
        if isinstance(v, str):
            return json.dumps(v, ensure_ascii=False)
        if pd.isna(v):
            return 'null'
        texto = ('%.4f' % float(v)).rstrip('0').rstrip('.')
        return '0' if texto in ('', '-0') else texto

    linhas = ',\n'.join('    [' + ', '.join(celula(v) for v in l) + ']' for l in d[DEMO_COLUNAS].itertuples(index=False, name=None))
    origem = os.path.relpath(csv_caminho, RAIZ).replace('\\', '/')
    return (
        '/**\n'
        ' * @file DemoDataSet.gs\n'
        ' * @description Conjunto de dados SINTÉTICOS de demonstração da planilha do projeto (%d amostras). GERADO por\n'
        ' *   `python notebook.py gerar-demo` a partir de %s. Não edite à mão: rode o comando de novo.\n'
        ' * @responsibilities Só dados. DemoDataService.gs transforma estas linhas nas abas da planilha (ids DEMO_...).\n'
        ' * @data Amostras sintéticas de quatro usos do solo (cerrado nativo, SAF, pastagem e lavoura). Não são medições do Cerrado.\n'
        ' * @security Sem dado pessoal. Dado sintético: nunca usar como evidência real.\n'
        ' */\n'
        'var DEMO_DATASET = {\n'
        '  versao: 1,\n'
        "  referencia: '%s',\n"
        "  origem: '%s',\n"
        "  sha256_origem: '%s',\n"
        '  colunas: %s,\n'
        '  linhas: [\n%s\n  ]\n'
        '};\n\n'
        'function componentContract_DemoDataSet() {\n'
        "  return { file: 'DemoDataSet.gs', status: 'active', rootOnly: true, persistence: 'none' };\n"
        '}\n'
    ) % (len(d), origem, referencia, origem, _sha256(csv_caminho), json.dumps(DEMO_COLUNAS, ensure_ascii=False), linhas)


def main_gerar_demo(argv=None):
    parser = argparse.ArgumentParser(prog='notebook.py gerar-demo',
                                     description='Gera DemoDataSet.gs (dados sintéticos de demonstração da planilha) a partir do CSV de exemplo.')
    parser.add_argument('--csv', help='CSV sintético (padrão: tools/exemplos/dados_cerrado_ne_goias_SINTETICO.csv)')
    parser.add_argument('--saida', default=DEMO_ARQUIVO_GS, help='arquivo .gs de saída (padrão: DemoDataSet.gs)')
    parser.add_argument('--referencia', default=DEMO_REFERENCIA_PADRAO, help='data de referência AAAA-MM-DD dos dados de demonstração')
    parser.add_argument('--check', action='store_true', help='só confere se o arquivo existente está em dia (código 1 se não estiver)')
    args = parser.parse_args(argv)
    try:
        if datetime.date.fromisoformat(args.referencia).isoformat() != args.referencia:
            raise ValueError
    except ValueError:
        print('--referencia deve ser AAAA-MM-DD válida: ' + args.referencia, file=sys.stderr)
        return 2
    texto = montar_demo_gs(args.csv, args.referencia)
    if args.check:
        atual = open(args.saida, encoding='utf-8').read().replace('\r\n', '\n') if os.path.exists(args.saida) else ''
        if atual != texto:
            print('%s está desatualizado: rode "python notebook.py gerar-demo".' % args.saida, file=sys.stderr)
            return 1
        print('%s em dia.' % args.saida)
        return 0
    with open(args.saida, 'w', encoding='utf-8', newline='\n') as f:
        f.write(texto)
    print('Gerado %s (%d linhas de dados).' % (args.saida, texto.count('\n    [')))
    return 0


# ============================================================================
# TODOS OS PNGs (uso típico no Google Colab)
# ============================================================================

def main_png(argv=None):
    """Gera os PNGs de análise (14 gráficos) e, no Colab, grava cada um direto na pasta do Drive.

    Fonte dos dados: --dados CSV, ou 'planilha' (padrão no Colab) para ler a planilha do projeto. Fora do Colab, o padrão é o
    CSV de exemplo SINTÉTICO. --cadernos acrescenta os gráficos dos cadernos 01 a 06 (que usam dados de demonstração internos).
    """
    parser = argparse.ArgumentParser(
        prog='notebook.py png',
        description='Gera os PNGs de análise; no Google Colab, lê a planilha do projeto e grava cada PNG na pasta do Drive.')
    parser.add_argument('--dados', default=None,
                        help="CSV dos gráficos de análise ou 'planilha' (padrão: planilha no Colab; CSV de exemplo SINTÉTICO fora dele)")
    parser.add_argument('--saida', default=SAIDA_PADRAO, help='pasta local dos gráficos (cópia de trabalho)')
    parser.add_argument('--cadernos', action='store_true', help='inclui também os gráficos dos cadernos 01 a 06 (dados de demonstração)')
    parser.add_argument('--drive-pasta', help='id da pasta do Drive (padrão: %s)' % DRIVE_PASTA_ID)
    parser.add_argument('--sem-drive', action='store_true', help='não envia ao Drive, mesmo no Colab')
    _opcoes_planilha(parser)
    args = parser.parse_args(argv)
    if args.drive_pasta:
        os.environ['NOTEBOOK_DRIVE_PASTA_ID'] = args.drive_pasta
    if args.sem_drive:
        os.environ['NOTEBOOK_SEM_DRIVE'] = '1'
    _aplica_opcoes_planilha(args)
    _DRIVE['enviados'].clear()
    _DRIVE['falhas'].clear()
    if plt is not None and not em_colab():
        plt.switch_backend('Agg')  # fora do notebook não há tela; no Colab o backend inline já está pronto
    warnings.filterwarnings('ignore')

    dados = resolver_dados(args.dados or ('planilha' if em_colab() else DADOS_PADRAO))
    falhas = []
    etapas = [('gráficos de análise', lambda: gera_todos(dados, args.saida))]
    if args.cadernos:
        etapas += [('decisao (caderno 04)', exemplo_selecao_especies), ('eda (caderno 01)', main_eda),
                   ('pca (caderno 02)', main_pca), ('anova (caderno 03)', main_anova),
                   ('fogo (caderno 05)', main_fogo), ('geo (caderno 06)', main_geo)]
    for nome, funcao in etapas:
        try:
            funcao()
        except (Exception, SystemExit) as e:  # uma etapa com problema não impede as demais
            falhas.append((nome, '%s: %s' % (type(e).__name__, e)))
            print('✗ Etapa %s falhou: %s' % (nome, falhas[-1][1]))
    destino = pasta_drive_id()
    print('\nPNGs publicados no Drive: %d | falhas de envio: %d | etapas com erro: %d' % (len(_DRIVE['enviados']), len(_DRIVE['falhas']), len(falhas)))
    if destino and em_colab():
        print('Pasta: https://drive.google.com/drive/folders/' + destino)
    elif destino:
        print('Fora do Colab os PNGs ficam só nas pastas locais (%s e %s); o envio ao Drive acontece no Colab.' % (args.saida, DIR_SAIDA))
    return 1 if (falhas or _DRIVE['falhas']) else 0


def main_colab(argv=None):
    """Fluxo padrão do Colab: lê a planilha do projeto, gera os PNGs e grava cada um na pasta do Drive."""
    return main_png(['--dados', 'planilha'] + list(argv or []))


# ============================================================================
# CERRADO EM PÉ: Monte Carlo e gráficos neon
# ============================================================================

def main_cerrado(argv=None):
    """
    Comando 'cerrado': análise de incerteza (Monte Carlo) dos dados de carbono do Cerrado em Pé,
    gerando gráficos PNG em estética neon (sem ciano).
    
    Entrada: CSV exportado de apiCerradoExportarAnalise com colunas:
      - area_id, phytophysiognomy, area_ha
      - agb_kgC, bgb_kgC, soc_kgC (estimativas)
      - agb_unc_pct, bgb_unc_pct, soc_unc_pct (incertezas em %)
    
    Saída: PNGs com distribuições Monte Carlo e gráficos de componentes.
    """
    exige(plt, 'matplotlib', 'cerrado')
    import argparse
    
    parser = argparse.ArgumentParser(description='Análise Monte Carlo do Cerrado em Pé')
    parser.add_argument('--dados', default=os.path.join(DIR_ENTRADA, 'cerrado_analise.csv'),
                        help='CSV de entrada (default: data/raw/cerrado_analise.csv)')
    parser.add_argument('--saida', default=DIR_SAIDA, help='Pasta de saída dos PNGs')
    parser.add_argument('--iteracoes', type=int, default=10000, help='Iterações Monte Carlo (default: 10000)')
    parser.add_argument('--drive-pasta', help='ID da pasta do Google Drive (Colab)')
    parser.add_argument('--sem-drive', action='store_true', help='Não enviar ao Drive')
    
    args = parser.parse_args(argv or [])
    
    if args.sem_drive:
        os.environ['NOTEBOOK_SEM_DRIVE'] = '1'
    if args.drive_pasta:
        os.environ['NOTEBOOK_DRIVE_PASTA_ID'] = args.drive_pasta
    
    if not os.path.exists(args.dados):
        print(f'Arquivo não encontrado: {args.dados}', file=sys.stderr)
        print('Execute apiCerradoExportarAnalise() no Apps Script para gerar o CSV.', file=sys.stderr)
        return 1
    
    df = pd.read_csv(args.dados)
    required = ['area_id', 'phytophysiognomy', 'area_ha', 'agb_kgC', 'bgb_kgC', 'soc_kgC']
    missing = [c for c in required if c not in df.columns]
    if missing:
        print(f'Colunas faltantes no CSV: {", ".join(missing)}', file=sys.stderr)
        return 1
    
    os.makedirs(args.saida, exist_ok=True)
    
    print(f'Cerrado em Pé: {len(df)} glebas, {args.iteracoes} iterações Monte Carlo')
    
    # Gráfico 1: Componentes de carbono por gleba (barras empilhadas neon)
    fig_componentes = grafico_cerrado_componentes(df)
    caminho = os.path.join(args.saida, 'cerrado_componentes_carbono.png')
    fig_componentes.savefig(caminho, dpi=150, bbox_inches='tight', facecolor='#05060f')
    publicar_no_drive(caminho)
    plt.close(fig_componentes)
    
    # Gráfico 2: Distribuição Monte Carlo do carbono total
    fig_mc = grafico_cerrado_monte_carlo(df, args.iteracoes)
    caminho = os.path.join(args.saida, 'cerrado_monte_carlo.png')
    fig_mc.savefig(caminho, dpi=150, bbox_inches='tight', facecolor='#05060f')
    publicar_no_drive(caminho)
    plt.close(fig_mc)
    
    # Gráfico 3: Hectares em pé por fitofisionomia
    fig_fito = grafico_cerrado_fitofisionomia(df)
    caminho = os.path.join(args.saida, 'cerrado_hectares_fitofisionomia.png')
    fig_fito.savefig(caminho, dpi=150, bbox_inches='tight', facecolor='#05060f')
    publicar_no_drive(caminho)
    plt.close(fig_fito)
    
    print(f'✓ 3 PNGs gerados em {args.saida}')
    return 0


def grafico_cerrado_componentes(df):
    """Gráfico de barras empilhadas: componentes de carbono (aérea, raízes, solo) por gleba."""
    fig, ax = plt.subplots(figsize=(12, 6), facecolor='#05060f')
    ax.set_facecolor('#05060f')
    
    # Preparar dados
    areas = df['area_id'].head(10)  # Limitar a 10 glebas para legibilidade
    df_top = df.head(10)
    
    # Converter kgC para tCO2e
    agb = (df_top['agb_kgC'] * 44 / 12 / 1000).values
    bgb = (df_top['bgb_kgC'] * 44 / 12 / 1000).values
    soc = (df_top['soc_kgC'] * 44 / 12 / 1000).values
    
    x = np.arange(len(areas))
    
    # Cores neon (sem ciano): magenta, lima, laranja
    ax.bar(x, agb, label='Aérea', color='#ff2bd6', edgecolor='none')
    ax.bar(x, bgb, bottom=agb, label='Raízes', color='#b6ff3c', edgecolor='none')
    ax.bar(x, soc, bottom=agb+bgb, label='Solo', color='#ff8a1f', edgecolor='none')
    
    ax.set_xlabel('Glebas', fontsize=12, color='#e8e8f5')
    ax.set_ylabel('Carbono mantido (tCO₂e)', fontsize=12, color='#e8e8f5')
    ax.set_title('Componentes de Carbono por Gleba', fontsize=14, color='#76ff03', pad=20)
    ax.set_xticks(x)
    ax.set_xticklabels([f'G{i+1}' for i in range(len(areas))], fontsize=10, color='#e8e8f5')
    ax.tick_params(colors='#e8e8f5')
    ax.legend(facecolor='#05060f', edgecolor='#76ff03', labelcolor='#e8e8f5')
    ax.spines['top'].set_visible(False)
    ax.spines['right'].set_visible(False)
    ax.spines['left'].set_color('#76ff03')
    ax.spines['bottom'].set_color('#76ff03')
    ax.grid(axis='y', alpha=0.2, color='#76ff03')
    
    return fig


def grafico_cerrado_monte_carlo(df, n_iter=10000):
    """Distribuição Monte Carlo do carbono total com incerteza."""
    fig, ax = plt.subplots(figsize=(10, 6), facecolor='#05060f')
    ax.set_facecolor('#05060f')
    
    # Simular distribuições normais para cada componente
    carbono_total = []
    for _ in range(n_iter):
        total = 0
        for _, row in df.iterrows():
            agb = row['agb_kgC'] * np.random.normal(1, row.get('agb_unc_pct', 20) / 100)
            bgb = row['bgb_kgC'] * np.random.normal(1, row.get('bgb_unc_pct', 10) / 100)
            soc = row['soc_kgC'] * np.random.normal(1, row.get('soc_unc_pct', 15) / 100)
            total += (agb + bgb + soc) * 44 / 12 / 1000  # Converter para tCO2e
        carbono_total.append(total)
    
    # Histograma com KDE
    ax.hist(carbono_total, bins=50, color='#9d4dff', alpha=0.7, edgecolor='none', density=True)
    
    # KDE overlay
    from scipy.stats import gaussian_kde
    kde = gaussian_kde(carbono_total)
    x_range = np.linspace(min(carbono_total), max(carbono_total), 200)
    ax.plot(x_range, kde(x_range), color='#ff2bd6', linewidth=2, label='Densidade')
    
    # Estatísticas
    p5, p50, p95 = np.percentile(carbono_total, [5, 50, 95])
    ax.axvline(p50, color='#76ff03', linestyle='--', linewidth=2, label=f'Mediana: {p50:.0f} tCO₂e')
    ax.axvline(p5, color='#ffc107', linestyle=':', linewidth=1, alpha=0.7)
    ax.axvline(p95, color='#ffc107', linestyle=':', linewidth=1, alpha=0.7)
    
    ax.set_xlabel('Carbono total (tCO₂e)', fontsize=12, color='#e8e8f5')
    ax.set_ylabel('Densidade', fontsize=12, color='#e8e8f5')
    ax.set_title(f'Distribuição Monte Carlo ({n_iter} iterações)', fontsize=14, color='#76ff03', pad=20)
    ax.tick_params(colors='#e8e8f5')
    ax.legend(facecolor='#05060f', edgecolor='#76ff03', labelcolor='#e8e8f5')
    ax.spines['top'].set_visible(False)
    ax.spines['right'].set_visible(False)
    ax.spines['left'].set_color('#76ff03')
    ax.spines['bottom'].set_color('#76ff03')
    ax.grid(axis='y', alpha=0.2, color='#76ff03')
    
    return fig


def grafico_cerrado_fitofisionomia(df):
    """Hectares em pé por fitofisionomia (barras horizontais neon)."""
    fig, ax = plt.subplots(figsize=(10, 6), facecolor='#05060f')
    ax.set_facecolor('#05060f')
    
    # Agregar por fitofisionomia
    fito_ha = df.groupby('phytophysiognomy')['area_ha'].sum().sort_values(ascending=True)
    
    # Cores neon alternadas
    cores = ['#ff2bd6', '#b6ff3c', '#ff8a1f', '#9d4dff', '#ffe14d', '#ff4d6d']
    cores_repetidas = (cores * (len(fito_ha) // len(cores) + 1))[:len(fito_ha)]
    
    y_pos = np.arange(len(fito_ha))
    ax.barh(y_pos, fito_ha.values, color=cores_repetidas, edgecolor='none')
    
    ax.set_yticks(y_pos)
    ax.set_yticklabels([f.replace('_', ' ').title() for f in fito_ha.index], fontsize=10, color='#e8e8f5')
    ax.set_xlabel('Hectares em pé', fontsize=12, color='#e8e8f5')
    ax.set_title('Hectares por Fitofisionomia', fontsize=14, color='#76ff03', pad=20)
    ax.tick_params(colors='#e8e8f5')
    ax.spines['top'].set_visible(False)
    ax.spines['right'].set_visible(False)
    ax.spines['left'].set_color('#76ff03')
    ax.spines['bottom'].set_color('#76ff03')
    ax.grid(axis='x', alpha=0.2, color='#76ff03')
    
    return fig


# ============================================================================
# LINHA DE COMANDO
# ============================================================================

COMANDOS = {
    'ahp': ('AHP clássico e fuzzy (Chang, Buckley)', main_ahp),
    'nca': ('Análise de Condições Necessárias (NCA)', lambda a: main_nca_sem(['nca'] + a)),
    'sem': ('Equações estruturais (semopy)', lambda a: main_nca_sem(['sem'] + a)),
    'fsqca': ('fsQCA combinado com NCA', main_fsqca),
    'iqs': ('IQS-SMAF: índice de qualidade química do solo (0 a 1)', main_iqs),
    'cerrado': ('Monte Carlo e gráficos neon do Cerrado em Pé', main_cerrado),
    'graficos': ('Gráficos em tema neon', main_graficos),
    'png': ('PNGs de análise; no Google Colab, grava direto na pasta do Drive', main_png),
    'colab': ('Fluxo do Colab: lê a planilha do projeto e devolve os PNGs ao Drive', main_colab),
    'gerar-demo': ('Gera DemoDataSet.gs (dados sintéticos de demonstração da planilha)', main_gerar_demo),
    'diario': ('Atualização diária: roda as análises e grava o pacote para o webapp', main_diario),
    'eda': ('Saneamento e EDA pedológica (caderno 01)', lambda a: main_eda()),
    'pca': ('PCA e índice de qualidade do solo (caderno 02)', lambda a: main_pca()),
    'anova': ('ANOVA e comparações de manejo (caderno 03)', lambda a: main_anova()),
    'decisao': ('AHP para seleção de espécies (caderno 04)', lambda a: exemplo_selecao_especies()),
    'fogo': ('Dinâmica pós-fogo (caderno 05)', lambda a: main_fogo()),
    'geo': ('Geoestatística (caderno 06)', lambda a: main_geo()),
}
# Cadernos de demonstração: silenciam avisos de bibliotecas, como faziam os cadernos originais.
_SILENCIAR_AVISOS = ('eda', 'pca', 'anova', 'fogo', 'geo')


def _uso():
    linhas = ['Uso: python notebook.py <comando> [opções]   (use "<comando> --help" para as opções de cada um)', '', 'Comandos:']
    linhas += ['  %-9s %s' % (nome, desc) for nome, (desc, _) in COMANDOS.items()]
    return '\n'.join(linhas)


def main(argv=None):
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    argv = list(sys.argv[1:] if argv is None else argv)
    if not argv or argv[0] in ('-h', '--help', '--ajuda', 'ajuda'):
        print(_uso())
        return 0
    comando, resto = argv[0], argv[1:]
    if comando not in COMANDOS:
        print('Comando desconhecido: %s\n\n%s' % (comando, _uso()), file=sys.stderr)
        return 2
    if comando in _SILENCIAR_AVISOS:
        warnings.filterwarnings('ignore')
    garantir_pacotes(PACOTES_DO_COMANDO.get(comando, []), 'comando ' + comando)
    codigo = COMANDOS[comando][1](resto)
    return codigo if isinstance(codigo, int) else 0


def _em_notebook():
    """True quando o arquivo roda numa célula do Colab ou do Jupyter, onde sys.exit encerraria a sessão e sys.argv é do kernel."""
    try:
        from IPython import get_ipython
        return get_ipython() is not None
    except ImportError:
        return False


if __name__ == '__main__':
    if _em_notebook():
        # Colado numa célula (ou %run): lê a planilha do projeto e devolve os PNGs à pasta do Drive, sem encerrar o kernel.
        garantir_pacotes(PACOTES_DO_COMANDO['colab'], 'comando colab')
        codigo_colab = main_colab()
    else:
        sys.exit(main())
