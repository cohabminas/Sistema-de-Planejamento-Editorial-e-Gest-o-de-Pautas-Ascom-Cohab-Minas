/* =============================================================================
 * Catálogo de canais de destino das demandas (reutilizável)
 * Usado no formulário da pauta, nos cartões do calendário, nas listas e nas
 * exportações. Para incluir um destino novo, acrescente uma linha aqui:
 * o valor salvo no banco é o "id" (texto curto e estável).
 * ========================================================================== */
(function (root) {
  'use strict';
  const LISTA = [
    { id: 'instagram',     nome: 'Instagram',     icone: 'fa-brands fa-instagram',      cor: '#C13584' },
    { id: 'intranet',      nome: 'Intranet',      icone: 'fa-solid fa-network-wired',   cor: '#475569' },
    { id: 'facebook',      nome: 'Facebook',      icone: 'fa-brands fa-facebook-f',     cor: '#1877F2' },
    { id: 'linkedin',      nome: 'LinkedIn',      icone: 'fa-brands fa-linkedin-in',    cor: '#0A66C2' },
    { id: 'tiktok',        nome: 'TikTok',        icone: 'fa-brands fa-tiktok',         cor: '#111111' },
    { id: 'youtube',       nome: 'YouTube',       icone: 'fa-brands fa-youtube',        cor: '#E00000' },
    { id: 'x',             nome: 'X',             icone: 'fa-brands fa-x-twitter',      cor: '#111111' },
    { id: 'bom-dia-cohab', nome: 'Bom Dia Cohab', icone: 'fa-solid fa-mug-hot',         cor: '#B84231' },
    // destinos adicionais usados pela Ascom
    { id: 'site',          nome: 'Site Cohab',    icone: 'fa-solid fa-globe',           cor: '#0F766E' },
    { id: 'whatsapp',      nome: 'WhatsApp',      icone: 'fa-brands fa-whatsapp',       cor: '#128C4A' },
    { id: 'imprensa',      nome: 'Imprensa',      icone: 'fa-regular fa-newspaper',     cor: '#6D28D9' },
  ];
  const MAPA = Object.fromEntries(LISTA.map((c) => [c.id, c]));
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  /** Dados do canal (ou um genérico para valores antigos/desconhecidos). */
  function info(id) { return MAPA[id] || { id, nome: String(id || ''), icone: 'fa-solid fa-hashtag', cor: '#6B7280' }; }
  /** Ícone com nome acessível (tooltip pelo data-tip do app). */
  function icone(id, extra = '') {
    const c = info(id);
    return `<i class="${c.icone} canal-ico ${extra}" style="--canal:${c.cor}" data-tip="${esc(c.nome)}" role="img" aria-label="${esc(c.nome)}"></i>`;
  }
  /** Selo com ícone + nome. */
  function selo(id) {
    const c = info(id);
    return `<span class="canal-selo" style="--canal:${c.cor}"><i class="${c.icone}" aria-hidden="true"></i>${esc(c.nome)}</span>`;
  }
  /** Ordena e limpa uma lista de ids na ordem do catálogo. */
  function normalizar(lista) {
    const set = new Set((lista || []).filter(Boolean));
    return [...LISTA.filter((c) => set.has(c.id)).map((c) => c.id), ...[...set].filter((id) => !MAPA[id])];
  }
  const nomes = (lista) => normalizar(lista).map((id) => info(id).nome);

  root.CanaisCohab = { LISTA, info, icone, selo, normalizar, nomes };
})(typeof globalThis !== 'undefined' ? globalThis : this);
