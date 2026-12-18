/**
 * @file AnimalEcologyService.gs
 * @description Monitoramento de biodiversidade: fauna, aves, insetos, pequenos mamíferos.
 * @responsibilities recordSighting(), diversityIndex(), speciesInventory(), threatAssessment().
 * @integrations FaunaSightingRepository, MemberRepository.
 * @data Avistamentos de fauna com espécie, data, hora, comportamento.
 * @security Sem sensibilidade; dados de natureza pública.
 * @extension Integrar com plataformas comunitárias (iNaturalist, eBird).
 *
 * Fauna indicadora de saúde ambiental:
 * - Polinizadores (abelhas, borboletas, vespas)
 * - Predadores topo (onça, lobo, gavião)
 * - Herbívoros (veados, capybaras)
 * - Detritívoros (besouros, fungos)
 */

var AnimalEcologyService = (function() {

  /**
   * Registra um avistamento de fauna.
   * @param {Object} payload - { property_id, plot_id, member_id, species_name, species_category, count, behavior, date_time, notes, photo_url }
   * @returns {Object} Avistamento registrado
   */
  function recordSighting(payload) {
    if (!payload.property_id || !payload.species_name) {
      throw new Error('property_id e species_name obrigatórios.');
    }

    var when = payload.date_time || DateService.nowIso();
    var sighting = {
      id: IdService.create('fauna_sighting'),
      property_id: payload.property_id,
      plot_id: payload.plot_id || null,
      member_id: payload.member_id || null,
      species_name: payload.species_name,
      species_category: payload.species_category || 'other', // bird, mammal, insect, reptile, amphibian, other
      count: payload.count || 1,
      behavior: payload.behavior || '', // feeding, resting, breeding, migrating, etc
      date_time: when,
      time_of_day: extractTimeOfDay(when),
      notes: payload.notes || '',
      photo_url: payload.photo_url || '',
      created_at: DateService.nowIso()
    };

    FaunaSightingRepository.create(sighting);
    return sighting;
  }

  /**
   * Índice de diversidade (Shannon, Simpson) baseado em avistamentos históricos.
   * @param {Object} filters - { property_id, plot_id, last_days }
   * @returns {Object} Índices de diversidade
   */
  function diversityIndex(filters) {
    filters = filters || {};
    var dayWindow = filters.last_days || 30;
    var cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - dayWindow);

    var observations = FaunaSightingRepository.list(SchemaService.columnFilters('FaunaSightings', filters));
    var recent = (observations || []).filter(function(o) {
      return new Date(o.date_time) >= cutoffDate;
    });

    // Conta indivíduos por espécie
    var speciesCounts = {};
    recent.forEach(function(obs) {
      var sp = obs.species_name;
      speciesCounts[sp] = (speciesCounts[sp] || 0) + (parseInt(obs.count) || 1);
    });

    var speciesArray = Object.keys(speciesCounts);
    var totalIndividuals = Object.values(speciesCounts).reduce(function(a, b) { return a + b; }, 0);
    var speciesCount = speciesArray.length;

    // Índice de Shannon (H = -Σ pi * ln(pi))
    var shannonIndex = 0;
    speciesArray.forEach(function(sp) {
      var pi = speciesCounts[sp] / totalIndividuals;
      if (pi > 0) shannonIndex -= pi * Math.log(pi);
    });

    // Índice de Simpson (D = Σ (ni/N)²)
    var simpsonIndex = 0;
    speciesArray.forEach(function(sp) {
      var pi = speciesCounts[sp] / totalIndividuals;
      simpsonIndex += pi * pi;
    });
    simpsonIndex = 1 - simpsonIndex;

    return {
      period_days: dayWindow,
      observation_count: recent.length,
      species_count: speciesCount,
      individual_count: totalIndividuals,
      shannon_index: shannonIndex.toFixed(3),
      simpson_index: simpsonIndex.toFixed(3),
      richness_assessment: speciesCount > 20 ? 'very_high' : speciesCount > 12 ? 'high' : speciesCount > 6 ? 'moderate' : 'low',
      species_by_category: categorizeSpecies(recent),
      calculated_at: DateService.nowIso()
    };
  }

  /**
   * Inventário de espécies: lista completa com frequência de avistamento.
   * @param {Object} filters - { property_id }
   * @returns {Array} Espécies com contagens e dados
   */
  function speciesInventory(filters) {
    var observations = FaunaSightingRepository.list(SchemaService.columnFilters('FaunaSightings', filters || {}));
    var speciesData = {};

    (observations || []).forEach(function(obs) {
      if (obs.species_name) {
        var sp = obs.species_name;
        if (!speciesData[sp]) {
          speciesData[sp] = {
            species_name: sp,
            category: obs.species_category,
            sighting_count: 0,
            total_individuals: 0,
            last_sighting: null,
            behaviors: {}
          };
        }
        speciesData[sp].sighting_count += 1;
        speciesData[sp].total_individuals += parseInt(obs.count) || 1;
        speciesData[sp].last_sighting = obs.date_time;
        
        if (obs.behavior) {
          speciesData[sp].behaviors[obs.behavior] = (speciesData[sp].behaviors[obs.behavior] || 0) + 1;
        }
      }
    });

    var inventory = [];
    for (var sp in speciesData) {
      inventory.push(speciesData[sp]);
    }

    // Ordena por frequência de avistamento
    inventory.sort(function(a, b) { return b.sighting_count - a.sighting_count; });

    return {
      species_count: inventory.length,
      species_list: inventory,
      compiled_at: DateService.nowIso()
    };
  }

  /**
   * Avaliação de ameaças: espécies raras, comportamentos anormais, ausências notáveis.
   * @param {Object} filters - { property_id }
   * @returns {Object} Alertas e recomendações
   */
  function threatAssessment(filters) {
    var inventory = speciesInventory(filters);
    var alerts = [];

    // Espécies vistas poucas vezes (raro = 1-2 avistamentos)
    inventory.species_list.forEach(function(sp) {
      if (sp.sighting_count <= 2) {
        alerts.push({
          type: 'rare_species',
          species: sp.species_name,
          sighting_count: sp.sighting_count,
          recommendation: 'Espécie rara. Monitore habitat e ameaças potenciais.'
        });
      }
    });

    // Alterações comportamentais (ex: predadores caçando perto de habitações)
    var predatorSpecies = ['Onça', 'Lobo', 'Gavião Real', 'Cobra', 'Jacaré'];
    inventory.species_list.forEach(function(sp) {
      if (predatorSpecies.indexOf(sp.species_name) !== -1 && sp.sighting_count > 5) {
        alerts.push({
          type: 'predator_frequency',
          species: sp.species_name,
          sighting_count: sp.sighting_count,
          recommendation: 'Predador frequente. Reforçe proteção de gado e habitações.'
        });
      }
    });

    // Ausência de polinizadores (abelhas, borboletas)
    var pollinatorFamilies = ['Abelha', 'Borboleta', 'Vespa', 'Besouro'];
    var pollinatorCount = inventory.species_list.filter(function(sp) {
      return pollinatorFamilies.some(function(fam) { return sp.species_name.indexOf(fam) !== -1; });
    }).length;

    if (pollinatorCount === 0 && inventory.species_count > 10) {
      alerts.push({
        type: 'pollinator_absence',
        species: 'Polinizadores',
        finding: 'Poucos ou nenhum polinizador registrado',
        recommendation: 'Plante flores nativas para atrair abelhas e borboletas.'
      });
    }

    return {
      threat_count: alerts.length,
      alerts: alerts,
      overall_assessment: alerts.length === 0 ? 'healthy' : alerts.length < 3 ? 'monitored' : 'concerning',
      recommendations: alerts.length > 0 
        ? ['Diversifique habitat com plantas nativas', 'Reduza interferência humana', 'Registre espécies em plataformas comunitárias']
        : ['Continuar monitoramento de rotina'],
      assessed_at: DateService.nowIso()
    };
  }

  /**
   * Helpers
   */
  function extractTimeOfDay(dateTimeStr) {
    if (!dateTimeStr) return null;
    var date = new Date(dateTimeStr);
    var hour = date.getHours();
    if (hour < 6) return 'night';
    if (hour < 12) return 'morning';
    if (hour < 18) return 'afternoon';
    return 'dusk';
  }

  function categorizeSpecies(observations) {
    var cats = { bird: 0, mammal: 0, insect: 0, reptile: 0, amphibian: 0, other: 0 };
    observations.forEach(function(o) {
      var cat = o.species_category || 'other';
      if (cats.hasOwnProperty(cat)) cats[cat] += 1;
    });
    return cats;
  }

  return {
    recordSighting: recordSighting,
    diversityIndex: diversityIndex,
    speciesInventory: speciesInventory,
    threatAssessment: threatAssessment
  };
})();

function componentContract_AnimalEcologyService() {
  return {
    file: 'AnimalEcologyService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via repositories'
  };
}
