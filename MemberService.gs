/**
 * @file MemberService.gs
 * @description Serviço de domínio para membros da comunidade.
 * @security Mascarar CPF em qualquer exibição; nunca exportar CPF sem consentimento.
 */

var MemberService = (function() {
  function maskCpf(cpf) {
    if (!cpf || cpf.length < 11) return cpf;
    return '***.' + cpf.substring(3, 6) + '.**-' + cpf.substring(9, 11);
  }

  function listSafe(filters) {
    var members = MemberRepository.list(filters || {});
    return members.map(function(m) {
      var copy = Object.assign({}, m);
      copy.cpf = maskCpf(m.cpf);
      return copy;
    });
  }

  return { maskCpf: maskCpf, listSafe: listSafe };
})();

function componentContract_MemberService() {
  return { file: 'MemberService.gs', status: 'active', rootOnly: true, persistence: 'none' };
}
