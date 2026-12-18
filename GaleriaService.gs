/**
 * @file GaleriaService.gs
 * @description Galeria de gráficos (PNG) da tela inicial: lista e entrega, a partir da pasta do Google Drive, os gráficos que o
 *   notebook.py grava (comando png/colab), cada um com título e uma explicação curta em linguagem simples.
 * @responsibilities listar(), imagem(), catalogo(). Só entrega arquivos da pasta configurada e que estejam no catálogo.
 * @integrations DriveApp, CacheService, EnvironmentService, APP_CONFIG (GALERIA_PASTA_ID).
 * @data PNGs do Drive. Nada é gravado: a galeria só lê. Os gráficos já nascem do notebook.py; aqui não se redesenha nada.
 * @security O webapp roda como o dono do script, que precisa ter acesso à pasta (escopo drive.readonly). Por isso um id de
 *   arquivo só é atendido se estiver na listagem da pasta e no catálogo: ninguém consegue pedir outro arquivo do Drive.
 * @extension Gráfico novo no notebook.py precisa de uma entrada em CATALOGO (um teste confere que nenhum fica sem explicação).
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var GaleriaService = (function() {

  /** Ordem de apresentação = ordem da lista. Cada explicação tem de 25 a 60 palavras (conferido por teste). */
  var CATALOGO = [
    { arquivo: 'histograma_empilhado.png', titulo: 'Como está a nota visual do solo em cada uso',
      explicacao: 'Cada coluna reúne terrenos com nota visual parecida (de 0 a 100) e as cores mostram o uso do solo. Quanto mais à direita, melhor a aparência do solo. Dá para ver onde cerrado nativo, SAF, pastagem e lavoura se concentram e qual uso tem mais áreas fracas.' },
    { arquivo: 'violino.png', titulo: 'Como as notas se espalham em cada uso',
      explicacao: 'Cada forma mostra como as notas visuais se espalham em um uso do solo: larga onde há muitos terrenos, estreita onde há poucos. O traço branco marca o miolo dos dados e o ponto é a mediana. Serve para comparar usos sem olhar só a média.' },
    { arquivo: 'barras_empilhadas.png', titulo: 'Quantos terrenos têm nota baixa, média ou alta',
      explicacao: 'Para cada uso do solo, a barra mostra a porcentagem de terrenos com nota visual baixa, média ou alta. Barras com mais área alta indicam solos de melhor aparência. É a forma mais rápida de comparar o que predomina em cada uso.' },
    { arquivo: 'radar.png', titulo: 'O perfil de saúde de cada uso do solo',
      explicacao: 'O radar compara oito sinais de saúde do solo, como cobertura morta, adubação verde e matéria orgânica, em cada uso. O centro representa a média geral: o que passa dela é ponto forte e o que fica aquém pede atenção. Mostra o perfil de cada uso de uma vez.' },
    { arquivo: 'kde.png', titulo: 'Nutrientes disponíveis: saturação por bases',
      explicacao: 'As curvas mostram como a saturação por bases (V%) se distribui em cada uso do solo. Um pico mais à direita indica solos com mais nutrientes disponíveis para as plantas. Ajuda a ver se a correção do solo está chegando a todos os usos ou só a alguns.' },
    { arquivo: 'gantt.png', titulo: 'Há quanto tempo cada área está sem fogo',
      explicacao: 'Cada barra é uma amostra e mostra há quantos anos aquela área não passa por fogo, até a data de referência. Barras longas indicam áreas protegidas há mais tempo, o que favorece a recuperação do solo e da vegetação. As cores permitem comparar os usos.' },
    { arquivo: 'smaf_curvas.png', titulo: 'Como uma medida de laboratório vira nota',
      explicacao: 'Um laudo traz números difíceis de comparar. Estas curvas transformam cada medida (pH, matéria orgânica, fósforo, alumínio e outras) em uma nota de 0 a 1. Os pontos são as amostras e a faixa cinza é a referência do Cerrado. É a base do índice de qualidade do solo.' },
    { arquivo: 'iqs_classes.png', titulo: 'Qualidade química do solo por uso',
      explicacao: 'Junta todas as medidas químicas em uma nota por amostra e a classifica de muito baixo a excelente. A barra de cada uso mostra a porcentagem de amostras em cada classe. Quanto mais verde, melhor a química do solo. Aponta onde estão as áreas mais fracas.' },
    { arquivo: 'iqs_limitantes.png', titulo: 'O que mais limita o solo em cada uso',
      explicacao: 'Mostra, em cada uso do solo, a porcentagem de amostras com os três problemas mais sérios: solo muito ácido, alumínio tóxico e pouca matéria orgânica. Esses fatores travam o crescimento das plantas. Indica por onde começar a corrigir o solo em cada área.' },
    { arquivo: 'iqs_mapa_indicadores.png', titulo: 'Onde cada uso perde pontos',
      explicacao: 'O mapa de calor mostra a nota média de cada medida do solo, por uso. Cores mais claras são notas melhores e as escuras mostram onde o uso perde pontos. Quadros escritos "sem dados" são medidas ainda não analisadas. Ajuda a decidir onde investir primeiro.' },
    { arquivo: 'nca_teto.png', titulo: 'O mínimo de matéria orgânica para uma nota alta',
      explicacao: 'Cada ponto é um terreno. A linha branca, o teto, mostra a maior nota visual que já apareceu para cada nível de matéria orgânica: acima dela não há casos. A média esconde isso. Assim se descobre o mínimo de matéria orgânica necessário para chegar a uma nota alta.' },
    { arquivo: 'fsqca_caminhos.png', titulo: 'Mais de um caminho para um bom solo',
      explicacao: 'Nem toda boa nota vem da mesma receita. Cada barra é um conjunto de práticas de manejo que, juntas, levam a um solo bem avaliado, com a confiança de cada caminho. Mostra que há mais de um jeito de chegar lá, e cada produtor escolhe o que cabe na sua propriedade.' },
    { arquivo: 'ahp_pesos_ranking.png', titulo: 'Decidir em grupo: pesos e ranking (exemplo)',
      explicacao: 'Exemplo de decisão em grupo pelo método AHP. À esquerda, o peso que cada critério recebeu (solo, água, biodiversidade); à direita, o ranking das espécies. A razão de consistência confirma que os julgamentos não se contradizem. Os julgamentos usados são de exemplo.' },
    { arquivo: 'ahp_sensibilidade.png', titulo: 'A decisão em grupo é firme? (exemplo)',
      explicacao: 'Testa se a decisão se mantém quando os julgamentos mudam um pouco. Cada barra mostra em quantas simulações a ordem dos critérios continua a mesma. Barras altas e verdes indicam decisão firme, que não depende de pequenos detalhes. Os julgamentos usados são de exemplo.' },
    { arquivo: '01_distribuicoes.png', titulo: 'Caderno 1: distribuição de cada medida do solo',
      explicacao: 'Para cada medida de solo (pH, matéria orgânica, fósforo e outras), o histograma mostra a frequência dos valores e a curva magenta mostra como seria uma distribuição normal. Serve para achar valores estranhos antes das análises. Gráfico de demonstração do caderno 1.' },
    { arquivo: '01_correlacoes.png', titulo: 'Caderno 1: quais medidas andam juntas',
      explicacao: 'Cada quadro indica se duas medidas do solo andam juntas: laranja quando uma sobe com a outra, violeta quando uma sobe e a outra cai. À esquerda o método clássico, à direita o que aceita dados irregulares. Mostra as relações mais fortes. Dados de demonstração.' },
    { arquivo: '02_pca_analysis.png', titulo: 'Caderno 2: resumo das medidas em poucos eixos',
      explicacao: 'A análise de componentes principais resume muitas medidas do solo em poucos eixos. À esquerda, quanto da variação cada eixo explica; à direita, quais medidas pesam em cada eixo. Ajuda a escolher os indicadores que realmente distinguem um solo do outro. Dados de demonstração.' },
    { arquivo: '03_anova_mo_por_manejo.png', titulo: 'Caderno 3: matéria orgânica por manejo',
      explicacao: 'Compara a matéria orgânica entre sistemas de manejo e profundidades. A caixa mostra onde estão os valores mais comuns e os pontos isolados são casos fora do padrão. Se as caixas ficam bem separadas, o manejo faz diferença no solo. Dados de demonstração.' },
    { arquivo: '04_ahp_ranking.png', titulo: 'Caderno 4: ranking de espécies (exemplo)',
      explicacao: 'Exemplo do caderno de decisão: o peso de cada critério e o ranking das espécies para o sistema agroflorestal, calculados pelo método AHP. A espécie com maior escore global é a mais indicada segundo os julgamentos feitos. Os julgamentos são de exemplo, não uma recomendação.' },
    { arquivo: '04_ahp_sensibilidade.png', titulo: 'Caderno 4: a decisão resiste a mudanças?',
      explicacao: 'Mostra se a ordem dos critérios se mantém quando os julgamentos variam em torno do valor informado. Barras altas indicam que a decisão é estável e pouco sensível a pequenas mudanças de opinião. Resultado do caderno de decisão, com julgamentos de exemplo.' },
    { arquivo: '05_recovery_trajectory.png', titulo: 'Caderno 5: recuperação do solo depois do fogo',
      explicacao: 'Mostra como a matéria orgânica do solo se recupera com o tempo depois de um fogo. Os pontos são as medições e a linha é o modelo ajustado, que indica a que valor o solo tende a voltar e em quanto tempo. Dados de demonstração.' },
    { arquivo: '06_semivariogram.png', titulo: 'Caderno 6: de quanto em quanto coletar amostras',
      explicacao: 'Mostra até que distância duas partes do terreno se parecem entre si. Os pontos são os dados medidos e a linha é o modelo ajustado. A distância de alcance indica de quantos em quantos metros convém coletar amostras para mapear o talhão. Dados de demonstração.' }
  ];

  var CACHE_LISTA = 'GALERIA_LISTA';
  var CACHE_SEGUNDOS = 120;
  /** Acima disso a resposta de google.script.run fica pesada demais para um celular em rede móvel. */
  var MAX_BYTES_IMAGEM = 6 * 1024 * 1024;

  function erro_(codigo, mensagem) {
    var e = new Error(mensagem);
    e.code = codigo;
    return e;
  }

  function pastaId_() {
    return EnvironmentService.get('GALERIA_PASTA_ID', APP_CONFIG.GALERIA_PASTA_ID);
  }

  function palavras_(texto) {
    return String(texto).trim().split(/\s+/).filter(Boolean).length;
  }

  /** Arquivos PNG da pasta que estão no catálogo, na ordem do catálogo. Nome repetido: vale o mais recente. */
  function lerPasta_() {
    var pasta;
    try {
      pasta = DriveApp.getFolderById(pastaId_());
    } catch (e) {
      throw erro_('DRIVE_UNAVAILABLE', 'Não foi possível abrir a pasta de gráficos do Drive (' + e.message + '). ' +
        'Confira se a conta dona do script tem acesso à pasta e se o escopo do Drive foi autorizado.');
    }
    var porNome = {};
    var arquivos = pasta.getFilesByType('image/png');
    while (arquivos.hasNext()) {
      var f = arquivos.next();
      var nome = f.getName();
      var atualizado = f.getLastUpdated();
      var atual = porNome[nome];
      if (!atual || atualizado.getTime() > atual.atualizado.getTime()) porNome[nome] = { id: f.getId(), atualizado: atualizado, tamanho: f.getSize() };
    }
    var nomesCatalogo = {};
    var itens = [];
    var ausentes = [];
    CATALOGO.forEach(function(c) {
      nomesCatalogo[c.arquivo] = true;
      var f = porNome[c.arquivo];
      if (!f) { ausentes.push(c.arquivo); return; }
      itens.push({ arquivo: c.arquivo, titulo: c.titulo, explicacao: c.explicacao, arquivo_id: f.id,
        atualizado_em: f.atualizado.toISOString(), tamanho_kb: Math.round(f.tamanho / 1024) });
    });
    var desconhecidos = Object.keys(porNome).filter(function(n) { return !nomesCatalogo[n]; });
    return { itens: itens, ausentes: ausentes, desconhecidos: desconhecidos };
  }

  /** Lista os gráficos disponíveis na pasta (com título e explicação). Guarda o resultado por 2 minutos. */
  function listar() {
    var cache = CacheService.getScriptCache();
    var guardado = cache.get(CACHE_LISTA);
    var lista = guardado ? JsonService.parse(guardado, null) : null;
    if (!lista || !Array.isArray(lista.itens)) {
      lista = lerPasta_();
      try { cache.put(CACHE_LISTA, JSON.stringify(lista), CACHE_SEGUNDOS); } catch (e) { /* lista grande demais para o cache: segue sem */ }
    }
    return Object.assign({ pasta_id: pastaId_(), total_catalogo: CATALOGO.length }, lista);
  }

  /**
   * Entrega um gráfico como data URI. Só atende ids que estão na listagem da pasta: o id vem do cliente e não pode servir
   * para ler outro arquivo do Drive do dono do script.
   */
  function imagem(arquivoId) {
    var id = String(arquivoId || '');
    var item = listar().itens.filter(function(i) { return i.arquivo_id === id; })[0];
    if (!item) throw erro_('NOT_FOUND', 'Gráfico não encontrado na pasta da galeria.');
    var arquivo;
    try {
      arquivo = DriveApp.getFileById(id);
    } catch (e) {
      throw erro_('DRIVE_UNAVAILABLE', 'Não foi possível ler o gráfico no Drive (' + e.message + ').');
    }
    if (arquivo.getSize() > MAX_BYTES_IMAGEM) throw erro_('TOO_LARGE', 'O gráfico tem ' + Math.round(arquivo.getSize() / 1048576) + ' MB: grande demais para o celular.');
    var bytes = arquivo.getBlob().getBytes();
    return { arquivo: item.arquivo, atualizado_em: item.atualizado_em, data_uri: 'data:image/png;base64,' + Utilities.base64Encode(bytes) };
  }

  function catalogo() {
    return CATALOGO.map(function(c) { return { arquivo: c.arquivo, titulo: c.titulo, explicacao: c.explicacao, palavras: palavras_(c.explicacao) }; });
  }

  return { listar: listar, imagem: imagem, catalogo: catalogo, palavras: palavras_, CATALOGO: CATALOGO };
})();

function componentContract_GaleriaService() {
  return {
    file: 'GaleriaService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'nenhuma (lê PNGs da pasta do Google Drive)'
  };
}
