/* =============================================================================
 * Catálogo de canais de destino das demandas (reutilizável)
 * Usado no formulário da pauta, nos cartões do calendário, nas listas e nas
 * exportações. Para incluir um destino novo, acrescente uma linha aqui:
 * o valor salvo no banco é o "id" (texto curto e estável).
 * ========================================================================== */
(function (root) {
  'use strict';
  // formatos: opções de conteúdo de cada destino (proposta inicial; ajuste aqui quando precisar)
  const LISTA = [
    { id: 'instagram',     nome: 'Instagram',     icone: 'fa-brands fa-instagram',      cor: '#C13584', formatos: ['Reels', 'Carrossel', 'Card Único', 'Story', 'Live'] },
    { id: 'intranet',      nome: 'Intranet',      icone: 'fa-solid fa-network-wired',   cor: '#475569', formatos: ['Notícia', 'Comunicado', 'Banner', 'Evento'] },
    { id: 'facebook',      nome: 'Facebook',      icone: 'fa-brands fa-facebook-f',     cor: '#1877F2', formatos: ['Card Único', 'Carrossel', 'Reels', 'Story', 'Vídeo', 'Live'] },
    { id: 'linkedin',      nome: 'LinkedIn',      icone: 'fa-brands fa-linkedin-in',    cor: '#0A66C2', formatos: ['Post', 'Carrossel (documento)', 'Artigo', 'Vídeo'] },
    { id: 'tiktok',        nome: 'TikTok',        icone: 'fa-brands fa-tiktok',         cor: '#111111', formatos: ['Vídeo curto', 'Carrossel de fotos', 'Live'] },
    { id: 'youtube',       nome: 'YouTube',       icone: 'fa-brands fa-youtube',        cor: '#E00000', formatos: ['Vídeo', 'Shorts', 'Live'] },
    { id: 'x',             nome: 'X',             icone: 'fa-brands fa-x-twitter',      cor: '#111111', formatos: ['Post', 'Thread', 'Vídeo'] },
    { id: 'bom-dia-cohab', nome: 'Bom Dia Cohab', icone: 'fa-solid fa-mug-hot',         cor: '#B84231', formatos: ['Nota', 'Matéria', 'Destaque', 'Aviso'] },
    // destinos adicionais usados pela Ascom
    { id: 'site',          nome: 'Site Cohab',    icone: 'fa-solid fa-globe',           cor: '#0F766E', formatos: ['Notícia', 'Banner', 'Página'] },
    { id: 'whatsapp',      nome: 'WhatsApp',      icone: 'fa-brands fa-whatsapp',       cor: '#128C4A', formatos: ['Mensagem', 'Card', 'Vídeo curto'] },
    { id: 'imprensa',      nome: 'Imprensa',      icone: 'fa-regular fa-newspaper',     cor: '#6D28D9', formatos: ['Release', 'Nota à imprensa', 'Entrevista', 'Coletiva'] },
  ];
  const BASE = LISTA.length;
  const MAPA = Object.fromEntries(LISTA.map((c) => [c.id, c]));
  // Destinos e formatos cadastrados pela equipe (vêm do banco; ver definirPersonalizados)
  const ICONE_PERSONALIZADO = 'fa-solid fa-tag';
  const COR_PERSONALIZADA = '#64748B';
  const FORMATOS_EXTRA = {};
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

  /** Dados do canal (ou um genérico para valores antigos/desconhecidos). */
  function info(id) { return MAPA[id] || { id, nome: String(id || ''), icone: ICONE_PERSONALIZADO, cor: COR_PERSONALIZADA, formatos: [], personalizado: true }; }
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
    const fixos = LISTA.map((c) => c.id);
    return [...fixos.filter((id) => set.has(id)), ...[...set].filter((id) => !fixos.includes(id))];
  }
  const nomes = (lista) => normalizar(lista).map((id) => info(id).nome);

  /** Formatos fixos de um destino (os criados numa demanda ficam só nela). */
  const formatosDe = (id) => [...info(id).formatos];
  // Nomes já usados antes: servem só de sugestão ao digitar (não viram opção fixa da grade).
  const HIST_DESTINOS = [];
  /** Recebe do banco o histórico de destinos [{id, nome}] e formatos [{canal, nome}] já usados. */
  function definirPersonalizados(canais, formatos) {
    LISTA.splice(BASE);
    Object.keys(MAPA).forEach((k) => { if (MAPA[k].personalizado) delete MAPA[k]; });
    HIST_DESTINOS.length = 0;
    (canais || []).forEach((c) => {
      if (!c?.id || MAPA[c.id]) return;
      const item = { id: c.id, nome: c.nome, icone: ICONE_PERSONALIZADO, cor: COR_PERSONALIZADA, formatos: [], personalizado: true };
      MAPA[c.id] = item;
      if (!c.removida_em) HIST_DESTINOS.push(item); // excluída: o nome segue nas demandas, mas não é sugerido
    });
    Object.keys(FORMATOS_EXTRA).forEach((k) => delete FORMATOS_EXTRA[k]);
    (formatos || []).forEach((f) => { if (f?.canal && f?.nome && !f.removida_em) (FORMATOS_EXTRA[f.canal] ||= []).push(f.nome); });
  }
  /** Identificador estável para um destino novo ("Rádio Itatiaia" → "c-radio-itatiaia"). */
  const novoId = (nome) => 'c-' + String(nome).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 36).replace(/^-+|-+$/g, '');
  const chave = (t) => String(t).normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const ehFixo = (id) => LISTA.some((c) => c.id === id);
  /** Destino fixo ou já usado com esse nome (sem diferenciar maiúsculas e acentos), ou null. */
  const acharDestino = (nome) => [...LISTA, ...HIST_DESTINOS].find((c) => chave(c.nome) === chave(nome) || c.id === novoId(nome)) || null;
  /** Registra (em memória) um destino novo criado agora. */
  function lembrarDestino(id, nome) {
    if (MAPA[id]) { if (!HIST_DESTINOS.includes(MAPA[id])) HIST_DESTINOS.push(MAPA[id]); return MAPA[id]; }
    const item = { id, nome, icone: ICONE_PERSONALIZADO, cor: COR_PERSONALIZADA, formatos: [], personalizado: true };
    MAPA[id] = item; HIST_DESTINOS.push(item); return item;
  }
  const lembrarFormato = (canal, nome) => { const l = (FORMATOS_EXTRA[canal] ||= []); if (!l.some((f) => chave(f) === chave(nome))) l.push(nome); };
  /** Sugestões ao digitar: destinos já usados; formatos já usados (primeiro os do mesmo destino). */
  const sugestoesDestino = () => HIST_DESTINOS.map((c) => c.nome);
  const sugestoesFormato = (canal) => [...new Set([...(FORMATOS_EXTRA[canal] || []), ...Object.values(FORMATOS_EXTRA).flat(), ...LISTA.flatMap((c) => c.formatos)])];
  const mesmoNome = (a, b) => chave(a) === chave(b);
  /** Limpa o mapa { canal: [formatos] } deixando só canais escolhidos e formatos sem repetição. */
  function limparFormatos(mapa, canais) {
    const out = {};
    normalizar(canais).forEach((id) => {
      const lista = Array.isArray(mapa?.[id]) ? [...new Set(mapa[id].map((f) => String(f).trim()).filter(Boolean))].slice(0, 12) : [];
      if (lista.length) out[id] = lista;
    });
    return out;
  }
  /** Resumo curto: formatos sem repetição ("Reels, Carrossel, Vídeo"). */
  const resumoFormatos = (mapa, canais) => [...new Set(Object.values(limparFormatos(mapa, canais || Object.keys(mapa || {}))).flat())].join(', ');
  /** Detalhe por destino ("Instagram: Reels, Carrossel · YouTube: Vídeo"). */
  const detalheFormatos = (mapa, canais) => Object.entries(limparFormatos(mapa, canais || Object.keys(mapa || {})))
    .map(([id, l]) => `${info(id).nome}: ${l.join(', ')}`).join(' · ');

  root.CanaisCohab = { LISTA, info, icone, selo, normalizar, nomes, formatosDe, limparFormatos, resumoFormatos, detalheFormatos, definirPersonalizados, novoId, ehFixo, acharDestino, lembrarDestino, lembrarFormato, sugestoesDestino, sugestoesFormato, mesmoNome };
})(typeof globalThis !== 'undefined' ? globalThis : this);
