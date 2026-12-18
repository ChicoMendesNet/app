/**
 * @file QueryService.gs
 * @description Roteador de consultas e mutações para repositories conhecidos.
 * @responsibilities Aplica escopo, sanitiza payloads (whitelist do schema), oculta colunas sensíveis, pagina, audita e revoga sessões afetadas por mudança de usuário, vínculo ou papel.
 * @integrations EntityRegistry, SchemaService, ScopeService, AuthorizationService, AuditService, MemberService.
 * @data Entidades lógicas, filtros, opções de página e busca.
 * @security Whitelist de entidades e colunas. O cliente não define id, datas, owner_user_id nem campos sensíveis.
 *   Sem sessão válida não há leitura nem escrita.
 * @extension Adicionar filtros compostos e índices auxiliares.
 *
 * Este componente pertence à arquitetura plana do projeto. O acesso CRUD
 * passa sempre pelo SpreadsheetGateway e pelo SPREADSHEETS_ID guardado nas
 * propriedades do script; não deve abrir planilhas diretamente a partir da UI.
 */
var QueryService = (function() {

  function forbidden(message) {
    var error = new Error(message);
    error.code = 'FORBIDDEN';
    return error;
  }

  function repositoryFor(entity) {
    var repository = getEntityRegistry_()[String(entity || '').trim().toLowerCase()];
    if (!repository) {
      var error = new Error('Entidade não suportada: ' + entity);
      error.code = 'VALIDATION';
      throw error;
    }
    return repository;
  }

  function sensitiveColumns(sheet) {
    return SCHEMA_META.sensitive[sheet] || [];
  }

  function assertWritable(sheet) {
    if (SchemaService.isReadonly(sheet)) throw forbidden('Registro somente leitura: ' + sheet);
  }

  /** Mantém só colunas do schema que o cliente pode definir. */
  function sanitize(sheet, payload, user) {
    var input = Object.assign({}, payload || {});
    var columns = SchemaService.headers(sheet);
    var output = {};
    Object.keys(input).forEach(function(key) {
      if (SCHEMA_META.serverManaged.indexOf(key) !== -1) return;
      if (sensitiveColumns(sheet).indexOf(key) !== -1) return;
      if (columns.indexOf(key) === -1) return;
      if (key === 'role_id' && !AuthorizationService.hasPermission('users.manage_roles', user)) return;
      output[key] = input[key];
    });
    // Coluna numérica vira número antes de gravar: texto pt-BR ("5,9", "1.234,5") é convertido e lixo é recusado (D-01).
    // Número que já chega como número passa intacto: reinterpretá-lo tratava 1.234 como 1234.
    // Vazio continua vazio: ausência de medida não vira zero.
    FormSchemaService.numericColumns(sheet).forEach(function(column) {
      if (output[column] === undefined || typeof output[column] === 'number') return;
      output[column] = ValidationService.number(output[column], column);
    });
    // Coluna de data vira aaaa-mm-dd antes de gravar: "15/03/2026" não pode ficar como texto fora de ordem (os laudos
    // ordenam pelo texto) e data inexistente é recusada. Vazio continua vazio.
    FormSchemaService.dateColumns(sheet).forEach(function(column) {
      if (output[column] === undefined || output[column] instanceof Date) return;
      var normal = DateService.normalize(output[column]);
      if (normal === null) {
        var invalida = new Error('Data inválida em ' + column + ': use dd/mm/aaaa ou aaaa-mm-dd.');
        invalida.code = 'VALIDATION';
        throw invalida;
      }
      output[column] = normal;
    });
    return output;
  }

  /** Versão segura para o cliente: sem colunas sensíveis; CPF mascarado sem permissão de PII. */
  function toClient(sheet, record, user) {
    var output = {};
    SchemaService.publicColumns(sheet).forEach(function(column) {
      if (record[column] !== undefined) output[column] = record[column];
    });
    if (sheet === 'Members' && output.cpf && !AuthorizationService.hasPermission('members.read_pii', user)) {
      output.cpf = MemberService.maskCpf(String(output.cpf));
    }
    return output;
  }

  function criteriaFrom(sheet, filters) {
    var columns = SchemaService.headers(sheet);
    var criteria = {};
    Object.keys(filters || {}).forEach(function(key) {
      if (columns.indexOf(key) !== -1 && sensitiveColumns(sheet).indexOf(key) === -1) criteria[key] = filters[key];
    });
    return criteria;
  }

  function applySearch(rows, sheet, term) {
    var needle = String(term).toLowerCase();
    var columns = SchemaService.publicColumns(sheet);
    return rows.filter(function(row) {
      return columns.some(function(column) {
        var value = row[column];
        return String(value === undefined || value === null ? '' : value).toLowerCase().indexOf(needle) !== -1;
      });
    });
  }

  function applySort(rows, sheet, column, direction) {
    if (!column || SchemaService.headers(sheet).indexOf(column) === -1) return rows;
    var factor = direction === 'desc' ? -1 : 1;
    return rows.sort(function(a, b) {
      var x = String(a[column] === undefined || a[column] === null ? '' : a[column]);
      var y = String(b[column] === undefined || b[column] === null ? '' : b[column]);
      return x < y ? -factor : x > y ? factor : 0;
    });
  }

  /**
   * @param {string} entity
   * @param {Object} filters - igualdade por coluna; ignora colunas desconhecidas ou sensíveis
   * @param {Object} [options] - { page, pageSize, q, sort, order }
   * @returns {{rows: Array, total: number, page: number, pageSize: number}}
   */
  function list(entity, filters, options) {
    var user = SessionService.requireUser();
    var sheet = SchemaService.sheetForEntity(entity);
    var opts = options || {};
    var criteria = criteriaFrom(sheet, filters);
    Object.assign(criteria, ScopeService.getScopeFilters(entity, user));

    var rows = ScopeService.filterRows(entity, repositoryFor(entity).list(criteria), user);
    if (opts.q) rows = applySearch(rows, sheet, opts.q);
    rows = applySort(rows, sheet, opts.sort, opts.order);

    // PaginationService decide a página e informa hasNext (o cliente usa para carregar sob demanda)
    var paged = PaginationService.apply(rows, opts.page, opts.pageSize);
    var pageRows = paged.rows.map(function(row) {
      return toClient(sheet, row, user);
    });
    return { rows: pageRows, total: paged.total, page: paged.page, pageSize: paged.pageSize, hasNext: paged.hasNext };
  }

  /**
   * Usuário novo: exige senha inicial que passe na política e nome de usuário único. A senha é gravada no modo de
   * autenticação ativo (AuthService.credentialFields) e o usuário troca no primeiro acesso.
   */
  function credenciaisDeNovoUsuario_(payload, data) {
    var senha = payload.password === undefined || payload.password === null ? '' : String(payload.password);
    if (!senha) {
      var semSenha = new Error('Informe a senha inicial do usuário.');
      semSenha.code = 'VALIDATION';
      throw semSenha;
    }
    PasswordService.validate(senha);
    var nome = String(data.username || '').trim();
    if (!nome) {
      var semNome = new Error('Informe o nome de usuário.');
      semNome.code = 'VALIDATION';
      throw semNome;
    }
    if (UserRepository.findByUsername(nome)) {
      var repetido = new Error('Já existe um usuário com esse nome.');
      repetido.code = 'VALIDATION';
      throw repetido;
    }
    var campos = AuthService.credentialFields(senha);
    campos.username = nome;
    campos.must_change_password = true;
    if (data.active === undefined || data.active === '') campos.active = true;
    return campos;
  }

  /**
   * Mudança em usuário, vínculo de grupo, papel ou permissão derruba as sessões afetadas na hora (D-28).
   * Roda depois da gravação: se a época não andar, a conferência periódica da SessionService ainda pega a mudança.
   */
  function revogaSessoes_(sheet, antes, depois) {
    if (sheet === 'Users' && antes) SessionService.revogaUsuario(antes.id);
    if (sheet === 'UserGroups') {
      if (antes) SessionService.revogaUsuario(antes.user_id);
      if (depois) SessionService.revogaUsuario(depois.user_id);
    }
    if (sheet === 'Roles' || sheet === 'RolePermissions') SessionService.revogaTodos();
  }

  /**
   * Regras de negócio por aba (D-30). Rodam dentro do create/update para que o endpoint dedicado e o CRUD genérico
   * (apiCreate/apiUpdate) passem pela mesma regra. Cada uma recebe os campos a gravar, o registro anterior (null na
   * criação) e a sessão; confere o registro resultante e completa o que o cliente não escolhe. A regra mora no serviço
   * do domínio; aqui fica só o registro (as funções resolvem o serviço na hora da chamada).
   */
  var VALIDADORES_DE_ESCRITA = {
    HarvestRecords: function(data, antes, user) { HarvestService.regrasDeEscrita(data, antes, user); },
    FireEvents: function(data, antes, user) { FireEventService.regrasDeEscrita(data, antes, user); },
    // Mapa da água (novo_modulo.md, MS-04): S1 a S6 valem também no CRUD genérico; o grupo vem da propriedade.
    WaterCircuits: function(data, antes) { return WaterCircuitService.validarEscrita(data, antes); },
    // Módulo Cerrado em Pé (aprimorar.md, CP-01): G1 a G8 valem no CRUD genérico; o grupo vem da propriedade.
    NativeAreas: function(data, antes) { return NativeAreaService.validarEscrita(data, antes); },
    // Módulo Cerrado em Pé (aprimorar.md, CP-02): Fator vigente exige fonte_id e decision_id.
    CarbonFactors: function(data, antes) { return CarbonService.validarEscrita(data, antes); },
    // Módulo Cerrado em Pé (aprimorar.md, CP-03): Verificação de permanência com deduplicação e não-parte.
    StandingChecks: function(data, antes, user) { return StandingCheckService.validarEscrita(data, antes, user); },
    // Cerrado em Pe (CP-02): inventario so nasce pelo endpoint proprio; depois so muda de status, por quem nao e parte.
    CarbonInventories: function(data, antes, user) { return CarbonService.validarInventarioEscrita(data, antes, user); }
  };

  function aplicaRegras_(sheet, data, antes, user) {
    var validador = VALIDADORES_DE_ESCRITA[sheet];
    if (validador) validador(data, antes, user);
  }

  function create(entity, payload) {
    var user = SessionService.requireUser();
    var sheet = SchemaService.sheetForEntity(entity);
    assertWritable(sheet);
    var data = sanitize(sheet, payload, user);
    if (sheet === 'Users') Object.assign(data, credenciaisDeNovoUsuario_(payload || {}, data));
    // Autoria vem da sessão, nunca do cliente (D-03).
    if (SchemaService.headers(sheet).indexOf('created_by') !== -1) data.created_by = user.id;
    ScopeService.assertReferences(sheet, data, user);
    aplicaRegras_(sheet, data, null, user);
    ScopeService.stampOwnership(entity, data, user);
    var result = repositoryFor(entity).create(data);
    AuditService.record('CREATE', entity, result.id, data, user.id);
    revogaSessoes_(sheet, null, result);
    return toClient(sheet, result, user);
  }

  function update(entity, id, payload) {
    var user = SessionService.requireUser();
    var sheet = SchemaService.sheetForEntity(entity);
    assertWritable(sheet);
    var repository = repositoryFor(entity);
    var antes = repository.getById(id);
    ScopeService.assertScope(entity, antes, user);

    var data = sanitize(sheet, payload, user);
    ScopeService.assertReferences(sheet, data, user);
    aplicaRegras_(sheet, data, antes, user);
    if (data.group_id !== undefined) {
      // Valida o grupo (informado ou fixado pela regra da aba) sem alterar o dono do registro.
      data.group_id = ScopeService.stampOwnership(entity, { group_id: data.group_id }, user).group_id;
    }
    var result = repository.update(id, data);
    AuditService.record('UPDATE', entity, id, data, user.id);
    revogaSessoes_(sheet, antes, result);
    return toClient(sheet, result, user);
  }

  function remove(entity, id) {
    var user = SessionService.requireUser();
    var sheet = SchemaService.sheetForEntity(entity);
    assertWritable(sheet);
    var repository = repositoryFor(entity);
    var antes = repository.getById(id);
    ScopeService.assertScope(entity, antes, user);
    var result = repository.remove(id);
    AuditService.record('DELETE', entity, id, {}, user.id);
    revogaSessoes_(sheet, antes, result);
    return result;
  }

  return { list: list, create: create, update: update, remove: remove };
})();

function componentContract_QueryService() {
  return {
    file: 'QueryService.gs',
    status: 'active',
    rootOnly: true,
    persistence: 'Google Sheets via SpreadsheetGateway'
  };
}
