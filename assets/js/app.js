/* =============================================================================
 * PLANEJAMENTO EDITORIAL • ASCOM COHAB MINAS
 * Front-end conectado ao Supabase (Auth + Postgres com RLS + Realtime)
 * ========================================================================== */
'use strict';

// Proteção contra clickjacking (o GitHub Pages não permite cabeçalho X-Frame-Options)
if (window.top !== window.self) {
  try { window.top.location = window.self.location.href; } catch (_) { document.documentElement.innerHTML = ''; }
}

// =============================================================================
// CONFIGURAÇÃO E CLIENTE SUPABASE
// =============================================================================
const CFG = window.COHAB_CONFIG || {};
const IS_CONFIGURED = Boolean(
  CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY &&
  !CFG.SUPABASE_URL.includes('SEU-PROJETO') && !CFG.SUPABASE_ANON_KEY.includes('SUA-CHAVE')
);

// Detecta convite/recuperação ANTES do cliente consumir o hash da URL
const AUTH_URL_TYPE = (() => {
  const h = new URLSearchParams(window.location.hash.slice(1));
  return h.get('type') || new URLSearchParams(window.location.search).get('type') || '';
})();
// Domínio exato do e-mail institucional (o banco valida do mesmo jeito)
const DOMINIO_INSTITUCIONAL = 'cohab.mg.gov.br';
const isEmailInstitucional = (e) => /^[a-z0-9._%+-]+@cohab\.mg\.gov\.br$/.test(String(e || '').trim().toLowerCase());
const MSG_DOMINIO = 'Use o seu e-mail institucional @cohab.mg.gov.br.';
const AUTH_URL_ERROR = (() => {
  const h = new URLSearchParams(window.location.hash.slice(1));
  return h.get('error_description') || '';
})();

const REMEMBER_KEY = 'cohab-ascom-remember';
// Sessão em sessionStorage por padrão (fecha a aba = sai); localStorage só com "Manter conectado"
const authStorage = {
  getItem: (k) => sessionStorage.getItem(k) ?? localStorage.getItem(k),
  setItem: (k, v) => {
    const remember = localStorage.getItem(REMEMBER_KEY) === '1';
    (remember ? localStorage : sessionStorage).setItem(k, v);
    (remember ? sessionStorage : localStorage).removeItem(k);
  },
  removeItem: (k) => { sessionStorage.removeItem(k); localStorage.removeItem(k); }
};

const sb = IS_CONFIGURED && window.supabase
  ? window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storage: authStorage,
        storageKey: 'cohab-ascom-auth'
      }
    })
  : null;

// =============================================================================
// CONSTANTES
// =============================================================================
const LOGIN_LOCK_KEY = 'cohab-ascom-login-lock';
const TRUST_PREFIX = 'cohab-ascom-trust:';
const THEME_KEY = 'cohab-theme';
const FORMAT_OPTIONS = ['Reels', 'Carrossel', 'Card Único', 'Story'];
const MONTH_NAMES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const ROLE_LABELS = { admin: 'Administrador', editor: 'Editor', leitor: 'Leitor' };
const TABS = ['calendar', 'suggestions', 'hierarchy', 'completed', 'logs', 'users'];

const TYPE_META = {
  QUENTE: { label: 'Pauta Quente', dotClass: 'bg-red-500', dotHex: '#EF4444', badgeClass: 'bg-surface border-cohab-border' },
  FRIA: { label: 'Pauta Fria', dotClass: 'bg-sky-400', dotHex: '#38BDF8', badgeClass: 'bg-surface border-cohab-border' }
};
// =============================================================================
// PRIORIDADE (configurável pelos administradores em Prioridades > Configurar)
// Níveis do mais urgente ao menos urgente; o cálculo é o mesmo do banco
// (public.prioridade_calcular, migração 017).
// =============================================================================
const PRIO_ICONES = {
  'alerta':     { nome: 'Alerta (!)' },
  'barras-1':   { nome: 'Barras (1)' },
  'barras-2':   { nome: 'Barras (2)' },
  'barras-3':   { nome: 'Barras (3)' },
  'flag':       { nome: 'Bandeira', fa: 'fa-solid fa-flag' },
  'bolt':       { nome: 'Raio', fa: 'fa-solid fa-bolt' },
  'fire':       { nome: 'Chama', fa: 'fa-solid fa-fire' },
  'clock':      { nome: 'Relógio', fa: 'fa-solid fa-clock' },
  'arrow-up':   { nome: 'Seta para cima', fa: 'fa-solid fa-arrow-up' },
  'arrow-down': { nome: 'Seta para baixo', fa: 'fa-solid fa-arrow-down' },
  'star':       { nome: 'Estrela', fa: 'fa-solid fa-star' },
  'circle':     { nome: 'Círculo', fa: 'fa-solid fa-circle' }
};
const PRIO_REGRAS_PADRAO = Object.freeze({
  niveis: [
    { id: 'urgente', nome: 'Urgente', cor: '#B91C1C', icone: 'alerta',   descricao: 'Para hoje, amanhã ou com prazo vencido', ate_dias: 1 },
    { id: 'alta',    nome: 'Alta',    cor: '#EA580C', icone: 'barras-3', descricao: 'Prazo curto', ate_dias: 3 },
    { id: 'media',   nome: 'Média',   cor: '#EAB308', icone: 'barras-2', descricao: 'Prazo moderado', ate_dias: 7 },
    { id: 'baixa',   nome: 'Baixa',   cor: '#1D4ED8', icone: 'barras-1', descricao: 'Prazo folgado', ate_dias: null }
  ],
  usar_prazo: true, usar_classificacao: false, usar_manual: false,
  quente_nivel: null, fria_nivel: null,
  precedencia: 'mais_urgente', ordem: ['manual', 'classificacao', 'prazo'],
  padrao: 'media'
});
const clonePrio = (r) => JSON.parse(JSON.stringify(r));
let prioRegras = clonePrio(PRIO_REGRAS_PADRAO);
let PRIORITY_META = {};
let PRIORITY_KEYS = [];   // do menos urgente ao mais urgente

// Contraste: texto escuro em cores claras (amarelo), branco nas demais
function prioLuz(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  const c = [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
const prioTexto = (hex) => prioLuz(hex) > 0.42 ? '#1F1A0A' : '#FFFFFF';
// Cor das barras/ícones sobre fundo claro: escurece um pouco as cores muito claras
function prioTinta(hex) {
  if (prioLuz(hex) <= 0.42) return hex;
  const n = parseInt(hex.slice(1), 16);
  return '#' + [n >> 16 & 255, n >> 8 & 255, n & 255].map(v => Math.round(v * 0.72).toString(16).padStart(2, '0')).join('');
}

function aplicarRegrasPrioridade(regras) {
  const r = regras && Array.isArray(regras.niveis) && regras.niveis.length >= 2 ? regras : PRIO_REGRAS_PADRAO;
  prioRegras = { ...clonePrio(PRIO_REGRAS_PADRAO), ...clonePrio(r) };
  const total = prioRegras.niveis.length;
  PRIORITY_META = {};
  prioRegras.niveis.forEach((n, i) => {
    PRIORITY_META[n.id] = { label: n.nome, weight: total - i, hex: n.cor, text: prioTexto(n.cor), tinta: prioTinta(n.cor), icone: n.icone, descricao: n.descricao || '', ate_dias: n.ate_dias, ordem: i };
  });
  PRIORITY_KEYS = prioRegras.niveis.map(n => n.id).reverse();
}
aplicarRegrasPrioridade(PRIO_REGRAS_PADRAO);

function diasAte(iso) {
  if (!iso) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(); const hoje = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate());
  return Math.round((Date.UTC(y, m - 1, d) - hoje) / 864e5);
}
/** Nível de uma pauta pelas regras configuradas: { data, tipo, nivel_manual } */
function calcNivel({ data, tipo, nivel_manual } = {}) {
  const r = prioRegras, ids = r.niveis.map(n => n.id);
  let prazo = null, classe = null, manual = null;
  if (r.usar_prazo && data) {
    const d = Math.max(diasAte(data), 0);
    prazo = (r.niveis.find(n => n.ate_dias === null || n.ate_dias === undefined || d <= n.ate_dias) || r.niveis[r.niveis.length - 1]).id;
  }
  if (r.usar_classificacao) {
    const c = tipo === 'QUENTE' ? r.quente_nivel : tipo === 'FRIA' ? r.fria_nivel : null;
    if (ids.includes(c)) classe = c;
  }
  if (r.usar_manual && ids.includes(nivel_manual)) manual = nivel_manual;
  const cands = { manual, classificacao: classe, prazo };
  if (r.precedencia === 'ordem') {
    for (const k of r.ordem || ['manual', 'classificacao', 'prazo']) if (cands[k]) return cands[k];
  } else {
    const achados = [manual, classe, prazo].filter(Boolean);
    if (achados.length) return achados.sort((a, b) => ids.indexOf(a) - ids.indexOf(b))[0];
  }
  return ids.includes(r.padrao) ? r.padrao : ids[ids.length - 1];
}
const nivelPorData = (iso) => calcNivel({ data: iso });
function prazoTexto(iso) {
  const d = diasAte(iso);
  if (d === null) return '';
  if (d < 0) return d === -1 ? 'atrasada há 1 dia' : `atrasada há ${-d} dias`;
  if (d === 0) return 'vence hoje';
  if (d === 1) return 'vence amanhã';
  return `faltam ${d} dias`;
}
/** Faixa de prazo de um nível em texto curto ("até 1 dia", "2 a 3 dias", "mais de 7 dias") */
function faixaNivel(id) {
  const ns = prioRegras.niveis, i = ns.findIndex(n => n.id === id);
  if (i < 0) return '';
  const ate = ns[i].ate_dias, antes = i > 0 ? ns[i - 1].ate_dias : null;
  if (ate === null || ate === undefined) return antes === null ? 'qualquer prazo' : `mais de ${antes} dia${antes === 1 ? '' : 's'}`;
  if (i === 0) return ate === 0 ? 'hoje ou atrasada' : `até ${ate} dia${ate === 1 ? '' : 's'} ou atrasada`;
  return antes + 1 === ate ? `${ate} dia${ate === 1 ? '' : 's'}` : `${antes + 1} a ${ate} dias`;
}
const criteriosTexto = () => {
  const r = prioRegras, partes = [];
  if (r.usar_prazo) partes.push('pelo prazo de entrega');
  if (r.usar_classificacao) partes.push('pela classificação (quente/fria)');
  if (r.usar_manual) partes.push('por escolha manual na pauta');
  return partes.length ? `Definida ${partes.join(', ').replace(/, ([^,]*)$/, ' e $1')}.` : '';
};
const faixasTexto = () => prioRegras.usar_prazo ? prioRegras.niveis.map(n => `${n.nome}: ${faixaNivel(n.id)}`).join(' · ') : criteriosTexto();
const prioOf = (p) => PRIORITY_META[p?.nivel] ? p.nivel : calcNivel(p || {});
const prioWeight = (p) => PRIORITY_META[prioOf(p)]?.weight || 0;
const prioEstilo = (k) => { const m = PRIORITY_META[k]; return m ? `--prio:${m.hex};--prio-text:${m.text};--prio-tinta:${m.tinta}` : ''; };
/** Etiqueta de prioridade (preenchimento integral + tooltip). size: 'sm' | 'md' */
function priorityTag(nivel, size = 'md') {
  const k = PRIORITY_META[nivel] ? nivel : PRIORITY_KEYS[0];
  const m = PRIORITY_META[k];
  return `<span class="prio-tag prio-tag-${size} prio-cor" style="${prioEstilo(k)}" data-tip="Prioridade ${escapeHTML(m.label.toLowerCase())}" aria-label="Prioridade ${escapeHTML(m.label)}" role="img">${escapeHTML(m.label)}</span>`;
}
/** Ícone compacto de prioridade: barras, alerta (!) ou ícone escolhido, na cor do nível. Forma + cor + tooltip. */
function priorityIcon(nivel) {
  const k = PRIORITY_META[nivel] ? nivel : PRIORITY_KEYS[0];
  const m = PRIORITY_META[k];
  const label = `Prioridade ${escapeHTML(m.label.toLowerCase())}`;
  const base = `data-tip="${label}" role="img" aria-label="${label}" style="${prioEstilo(k)}"`;
  if (m.icone === 'alerta') return `<span class="prio-icon prio-icon-box" ${base}>!</span>`;
  const barras = /^barras-(\d)$/.exec(m.icone);
  if (barras) return `<span class="prio-icon prio-bars" ${base}>${[1, 2, 3].map(i => `<span class="${i <= +barras[1] ? 'on' : ''}"></span>`).join('')}</span>`;
  return `<span class="prio-icon prio-icon-box prio-icon-fa" ${base}><i class="${(PRIO_ICONES[m.icone] || PRIO_ICONES.flag).fa}"></i></span>`;
}
/** Chama (quente, em destaque) ou floco de neve (fria, discreto) antes do título. */
const hotIcon = (tipo) => tipo === 'QUENTE'
  ? '<i class="fa-solid fa-fire hot-icon" data-tip="Pauta quente" role="img" aria-label="Pauta quente"></i> '
  : '<i class="fa-regular fa-snowflake cold-icon" data-tip="Pauta fria" role="img" aria-label="Pauta fria"></i> ';

// Papéis: ícone + nome (coroa, lápis, olho)
const ROLE_META = {
  admin:  { icon: 'fa-solid fa-crown',  desc: 'Tudo, inclusive gerenciar usuários' },
  editor: { icon: 'fa-solid fa-pen',    desc: 'Cria e edita pautas e sugestões' },
  leitor: { icon: 'fa-regular fa-eye',  desc: 'Só visualiza' }
};
const roleIcon = (r) => `<i class="${(ROLE_META[r] || ROLE_META.leitor).icon} role-icon role-icon-${ROLE_META[r] ? r : 'leitor'}" aria-hidden="true"></i>`;
/** Seletor de papel com o ícone do papel escolhido ao lado do nome. */
function roleSelectHTML(current, attrs = '', extraClass = '') {
  return `<span class="role-select role-${current}">${roleIcon(current)}<select ${attrs} class="role-select-input ${extraClass}">${['admin', 'editor', 'leitor'].map(r => `<option value="${r}" ${current === r ? 'selected' : ''}>${ROLE_LABELS[r]}</option>`).join('')}</select><i class="fa-solid fa-chevron-down role-select-caret" aria-hidden="true"></i></span>`;
}
function syncRoleIcon(sel) {
  const wrap = sel.closest('.role-select');
  if (!wrap) return;
  wrap.className = `role-select role-${sel.value}`;
  wrap.querySelector('.role-icon').outerHTML = roleIcon(sel.value);
}
const sortByPriority = (a, b) => (a.status === 'Publicado') - (b.status === 'Publicado') || prioWeight(b) - prioWeight(a) || (a.prioridade || 99) - (b.prioridade || 99);

const STATUS_META = {
  'A Fazer': { dotClass: 'bg-amber-400', dotHex: '#FBBF24', borderClass: 'border-l-amber-400', badgeClass: 'bg-surface border-cohab-border text-cohab-graphite' },
  'Produzindo': { dotClass: 'bg-orange-500', dotHex: '#F97316', borderClass: 'border-l-orange-500', badgeClass: 'bg-surface border-cohab-border text-cohab-graphite' },
  'Aprovado': { dotClass: 'bg-purple-500', dotHex: '#A855F7', borderClass: 'border-l-purple-500', badgeClass: 'bg-surface border-cohab-border text-cohab-graphite' },
  'Publicado': { dotClass: 'bg-emerald-500', dotHex: '#10B981', borderClass: 'border-l-emerald-500', badgeClass: 'bg-surface border-cohab-border text-cohab-graphite' }
};

// =============================================================================
// ESTADO
// =============================================================================
const state = {
  user: null,
  profile: null,
  aal: 'aal1',
  trusted: false,
  forcePw: false,
  factors: [],
  pautas: [],
  suggestions: [],
  logs: [],
  profiles: [],
  editorias: ['Serviços'],
  channel: null,
  loaded: false,
  hierarchyFilter: 'ALL'
};
let pautas = []; // alias para compatibilidade com renderizações
let modalAssignees = [];
let currentTab = 'calendar';
const _now = new Date();
let currentYear = _now.getFullYear();
let currentMonth = _now.getMonth();
// Agenda (celular): quantos meses antes/depois do mês escolhido já foram carregados
const agendaRange = { before: 0, after: 0 };
const AGENDA_MAX_MONTHS = 24;
// Formato do calendário no celular ('lista' ou 'mes'), lembrado neste aparelho
const CAL_VIEW_KEY = 'cohab-cal-view';
let calView = (() => { try { return localStorage.getItem(CAL_VIEW_KEY) === 'mes' ? 'mes' : 'lista'; } catch (_) { return 'lista'; } })();
let expandedWeekISO = null; // semana aberta com "Mostrar mais" (só quando a pessoa pede)
let selectedDayISO = null; // dia escolhido na grade (celular e computador): a lista do dia aparece abaixo
let searchCloseTimer = null;
let reloadTimer = null;
let mfaEnrollFactorId = null;

// =============================================================================
// PERMISSÕES (a decisão final é sempre do banco via RLS)
// =============================================================================
const strongAuth = () => state.aal === 'aal2' || state.trusted;
const can = {
  edit: () => ['admin', 'editor'].includes(state.profile?.role),
  adminRole: () => state.profile?.role === 'admin',
  admin: () => state.profile?.role === 'admin' && (!CFG.ADMIN_REQUIRES_MFA || strongAuth())
};

// =============================================================================
// UTILITÁRIOS
// =============================================================================
const $ = (id) => document.getElementById(id);

function formatSentenceCase(str) {
  if (!str) return '';
  const t = String(str).trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1).toLowerCase() : '';
}

function escapeHTML(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function formatDateBR(isoDate) {
  if (!isoDate) return '';
  const p = String(isoDate).slice(0, 10).split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : isoDate;
}

function formatDateTimeBR(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function toISODate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayISO() { return toISODate(new Date()); }

function getPersonInitials(fullName) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0].charAt(0) + parts[parts.length - 1].charAt(0)).toUpperCase();
}

function normalizeAssignees(raw) {
  if (Array.isArray(raw)) return [...new Set(raw.map(n => String(n || '').trim()).filter(Boolean))];
  if (typeof raw === 'string' && raw.trim()) return [...new Set(raw.split(',').map(n => n.trim()).filter(Boolean))];
  return [];
}

function formatAssigneesFull(raw) {
  return normalizeAssignees(raw).map(n => `${n} (${getPersonInitials(n)})`).join(', ');
}

function normalizeLegacyStatus(status) {
  if (status === 'Em Produção') return 'Produzindo';
  return STATUS_META[status] ? status : 'A Fazer';
}

function appUrl() { return window.location.origin + window.location.pathname; }

function showToast(message, type = 'success') {
  const container = $('toastContainer');
  if (!container) return;
  const toast = document.createElement('div');
  toast.className = `mi-toast pointer-events-auto px-4 py-2.5 rounded-xl shadow-lg border text-xs font-bold flex items-center gap-2 max-w-sm ${
    type === 'error' ? 'bg-red-50 text-red-800 border-red-200'
      : type === 'info' ? 'bg-surface text-cohab-graphite border-cohab-border'
        : 'bg-cohab-ink text-white border-cohab-graphiteDark'}`;
  const icon = type === 'error' ? 'fa-circle-exclamation text-red-500' : type === 'info' ? 'fa-circle-info text-sky-500' : 'fa-circle-check text-emerald-400';
  toast.innerHTML = `<i class="fa-solid ${icon}"></i><span>${escapeHTML(message)}</span>`;
  container.appendChild(toast);
  setTimeout(() => { toast.classList.add('is-leaving'); setTimeout(() => toast.remove(), 320); }, type === 'error' ? 5000 : 3000);
}

function translateError(error) {
  const msg = String(error?.message || error || '');
  const code = error?.code || '';
  if (code === '42501' || /row-level security|permission denied/i.test(msg)) {
    return /administradores|próprio/i.test(msg) ? msg : 'Você não tem permissão para esta ação.';
  }
  if (/JWT expired|invalid jwt|session/i.test(msg)) return 'Sua sessão expirou. Entre novamente.';
  if (code === '23514') return 'Dados inválidos: verifique o tamanho dos campos.';
  if (code === '23505') return /convertida/i.test(msg) ? msg : 'Este registro já existe.';
  if (/Failed to fetch|NetworkError/i.test(msg)) return 'Sem conexão com o servidor. Verifique sua internet.';
  if (/rate limit/i.test(msg)) return 'Limite de envio de e-mails atingido. Tente mais tarde ou peça uma senha temporária ao administrador.';
  if (/AAL2|aal2|insufficient_aal/i.test(msg)) return 'Esta ação exige o código de 2 etapas. Saia e entre novamente informando o código.';
  return msg || 'Ocorreu um erro inesperado.';
}

async function dbRun(promise, okMessage) {
  try {
    const { data, error } = await promise;
    if (error) { showToast(translateError(error), 'error'); return { ok: false, error }; }
    if (okMessage) showToast(okMessage);
    return { ok: true, data };
  } catch (e) {
    showToast(translateError(e), 'error');
    return { ok: false, error: e };
  }
}

// =============================================================================
// MODAIS GENÉRICOS
// =============================================================================
function openModal(id) {
  const m = $(id);
  if (!m) return;
  m.classList.remove('hidden');
  m.classList.add('flex');
  const focusable = m.querySelector('input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])');
  if (focusable) setTimeout(() => focusable.focus(), 50);
}

function closeModal(id) {
  const m = $(id);
  if (!m) return;
  m.classList.add('hidden');
  m.classList.remove('flex');
}

function topOpenModal() {
  const open = [...document.querySelectorAll('[data-modal]')].filter(m => !m.classList.contains('hidden'));
  return open.sort((a, b) => (parseInt(getComputedStyle(b).zIndex, 10) || 0) - (parseInt(getComputedStyle(a).zIndex, 10) || 0))[0] || null;
}

let confirmCallback = null;
function openConfirmModal(title, message, onConfirm, confirmLabel = 'Confirmar') {
  $('confirmTitle').textContent = title;
  $('confirmMessage').textContent = message;
  $('confirmAcceptBtn').textContent = confirmLabel;
  confirmCallback = onConfirm;
  openModal('confirmModal');
  setTimeout(() => $('confirmCancelBtn').focus(), 60);
}
function closeConfirmModal() { closeModal('confirmModal'); confirmCallback = null; }

function openShortcutsHelp() { closeAllDropdowns(); openModal('shortcutsModal'); }

// =============================================================================
// TELAS: CONFIGURAÇÃO / LOGIN / APP
// =============================================================================
function showScreen(name) {
  const map = { setup: 'setupScreen', auth: 'authScreen', app: 'appShell' };
  Object.entries(map).forEach(([k, id]) => {
    const el = $(id);
    el.classList.toggle('hidden', k !== name);
    el.classList.toggle('flex', k === name);
  });
}

let authHistoryPushed = false;
function showAuthStep(step, opts = {}) {
  showScreen('auth');
  // "Voltar" do navegador/celular retorna ao login sem fechar o aplicativo
  if ((step === 'forgot' || step === 'mfa') && !authHistoryPushed && !opts.fromHistory) {
    try { history.pushState({ authStep: step }, '', location.href); authHistoryPushed = true; } catch (_) { /* noop */ }
  } else if (step === 'login' && authHistoryPushed && !opts.fromHistory) {
    authHistoryPushed = false;
    try { history.back(); } catch (_) { /* noop */ }
  }
  document.querySelectorAll('[data-auth-step]').forEach(f => f.classList.toggle('hidden', f.dataset.authStep !== step));
  hideAuthMessages();
  if (step === 'setpw') {
    $('setpwTitle').textContent = state.forcePw ? 'Defina sua senha definitiva' : 'Crie sua senha';
    $('setpwSubtitle').textContent = state.forcePw
      ? 'Você entrou com uma senha temporária. Por segurança, crie agora a sua própria senha.'
      : 'Defina uma senha forte para acessar o sistema.';
    renderPasswordRules('newPassword', 'pwRules');
  }
  if (step !== 'mfa') $('mfaRiskNote').classList.add('hidden');
  const first = document.querySelector(`[data-auth-step="${step}"] input`);
  if (first) setTimeout(() => first.focus(), 60);
}

function hideAuthMessages() { $('authError').classList.add('hidden'); $('authInfo').classList.add('hidden'); }
function showAuthError(msg) { $('authErrorText').textContent = msg; $('authError').classList.remove('hidden'); $('authInfo').classList.add('hidden'); }
function showAuthInfo(msg) { $('authInfoText').textContent = msg; $('authInfo').classList.remove('hidden'); $('authError').classList.add('hidden'); }

function setButtonLoading(btn, loading, label) {
  if (!btn) return;
  if (loading) {
    btn.dataset.originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<i class="fa-solid fa-circle-notch fa-spin"></i><span>${escapeHTML(label || 'Aguarde…')}</span>`;
  } else {
    btn.disabled = false;
    if (btn.dataset.originalHtml) btn.innerHTML = btn.dataset.originalHtml;
  }
}

function togglePasswordVisibility(inputId, btn) {
  const input = $(inputId);
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.innerHTML = `<i class="fa-regular ${show ? 'fa-eye-slash' : 'fa-eye'} text-xs"></i>`;
}

// ---------------------------------------------------------------- Senhas fortes
const PASSWORD_RULES = [
  { test: p => p.length >= 12, label: '12+ caracteres' },
  { test: p => /[A-Z]/.test(p), label: 'Letra maiúscula' },
  { test: p => /[a-z]/.test(p), label: 'Letra minúscula' },
  { test: p => /\d/.test(p), label: 'Número' },
  { test: p => /[^A-Za-z0-9]/.test(p), label: 'Símbolo (!@#…)' }
];
function isStrongPassword(p) { return PASSWORD_RULES.every(r => r.test(p || '')); }

function renderPasswordRules(inputId, listId) {
  const val = $(inputId)?.value || '';
  const list = $(listId);
  if (!list) return;
  list.innerHTML = PASSWORD_RULES.map(r => {
    const ok = r.test(val);
    return `<li class="${ok ? 'text-emerald-700' : 'text-cohab-medium'}"><i class="fa-solid ${ok ? 'fa-circle-check' : 'fa-circle'} text-[9px] mr-1"></i>${r.label}</li>`;
  }).join('');
}

function generateStrongPassword(inputId, rulesId) {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%&*?-_+='];
  const all = sets.join('');
  const rand = (n) => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
  const chars = sets.map(s => s[rand(s.length)]);
  while (chars.length < 16) chars.push(all[rand(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) { const j = rand(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  $(inputId).value = chars.join('');
  renderPasswordRules(inputId, rulesId);
}

// ---------------------------------------------------------------- Bloqueio de tentativas
function getLoginLock() {
  try { return JSON.parse(localStorage.getItem(LOGIN_LOCK_KEY)) || { fails: 0, until: 0 }; } catch { return { fails: 0, until: 0 }; }
}
function registerLoginFail() {
  const lock = getLoginLock();
  lock.fails += 1;
  if (lock.fails >= 5) lock.until = Date.now() + Math.min(15 * 60000, 30000 * Math.pow(2, lock.fails - 5));
  localStorage.setItem(LOGIN_LOCK_KEY, JSON.stringify(lock));
  return lock;
}
function clearLoginLock() { localStorage.removeItem(LOGIN_LOCK_KEY); }

// =============================================================================
// AUTENTICAÇÃO
// =============================================================================
async function bootAuth() {
  if (!sb) { showScreen('setup'); return; }

  sb.auth.onAuthStateChange((event) => {
    // Não chamar o Supabase de forma síncrona aqui (evita travamento do supabase-js)
    if (event === 'PASSWORD_RECOVERY') { state.recovery = true; setTimeout(() => showAuthStep('setpw'), 0); }
    // Logout remoto (outra aba, token revogado): só reage se ainda houver usuário em tela
    if (event === 'SIGNED_OUT') setTimeout(() => { if (state.user) { teardownApp(); showAuthStep('login'); showAuthInfo('Sua sessão foi encerrada.'); } }, 0);
  });

  if (AUTH_URL_ERROR) {
    history.replaceState(null, '', appUrl());
    showAuthStep('login');
    showAuthError('O link é inválido ou expirou. Solicite um novo.');
    return;
  }

  const { data: { session } } = await sb.auth.getSession();
  if (session && (AUTH_URL_TYPE === 'invite' || AUTH_URL_TYPE === 'recovery' || state.recovery)) {
    state.recovery = true;
    history.replaceState(null, '', appUrl());
    showAuthStep('setpw');
    return;
  }
  if (session) await afterSignIn();
  else showAuthStep('login');
}

async function handleLogin(event) {
  event.preventDefault();
  hideAuthMessages();
  const lock = getLoginLock();
  if (lock.until > Date.now()) {
    const s = Math.ceil((lock.until - Date.now()) / 1000);
    showAuthError(`Muitas tentativas. Aguarde ${s >= 60 ? Math.ceil(s / 60) + ' min' : s + ' s'} para tentar novamente.`);
    return;
  }
  const email = $('loginEmail').value.trim().toLowerCase();
  const password = $('loginPassword').value;
  if (!email || !password) { showAuthError('Informe e-mail e senha.'); return; }
  if (!isEmailInstitucional(email)) { showAuthError(MSG_DOMINIO); $('loginEmail').focus(); return; }

  localStorage.setItem(REMEMBER_KEY, $('loginRemember').checked ? '1' : '0');
  const btn = $('loginSubmit');
  setButtonLoading(btn, true, 'Entrando…');
  const { error } = await sb.auth.signInWithPassword({ email, password });
  setButtonLoading(btn, false);
  if (error) {
    const l = registerLoginFail();
    if (/email not confirmed/i.test(error.message)) showAuthError('Confirme seu e-mail antes de entrar.');
    else if (/rate limit|too many/i.test(error.message)) showAuthError('Muitas tentativas. Aguarde alguns minutos.');
    else showAuthError(`E-mail ou senha inválidos.${l.fails >= 3 && l.fails < 5 ? ` Restam ${5 - l.fails} tentativa(s) antes do bloqueio temporário.` : ''}`);
    $('loginPassword').value = '';
    return;
  }
  clearLoginLock();
  $('loginPassword').value = '';
  await afterSignIn();
}

async function handleMfaLogin(event) {
  event.preventDefault();
  const code = $('mfaCode').value.replace(/\D/g, '');
  if (code.length !== 6) { showAuthError('Digite os 6 dígitos do código.'); return; }
  const btn = event.submitter || event.target.querySelector('button[type=submit]');
  setButtonLoading(btn, true, 'Verificando…');
  const { data: f } = await sb.auth.mfa.listFactors();
  const factor = (f?.totp || []).find(x => x.status === 'verified') || (f?.totp || [])[0];
  if (!factor) { setButtonLoading(btn, false); showAuthError('Nenhum fator de verificação encontrado.'); return; }
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
  setButtonLoading(btn, false);
  $('mfaCode').value = '';
  if (error) { showAuthError('Código inválido ou expirado. Tente novamente.'); return; }
  if ($('mfaTrust').checked) await trustThisDevice();
  await afterSignIn();
}

async function handleForgot(event) {
  event.preventDefault();
  const email = $('forgotEmail').value.trim().toLowerCase();
  if (!isEmailInstitucional(email)) { showAuthError(MSG_DOMINIO); return; }
  const btn = event.submitter || event.target.querySelector('button[type=submit]');
  setButtonLoading(btn, true, 'Enviando…');
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
  setButtonLoading(btn, false);
  if (error && /rate limit|too many|seconds/i.test(error.message)) { showAuthError('Muitos pedidos seguidos. Aguarde alguns minutos e tente de novo.'); return; }
  if (error && /smtp|sending|send/i.test(error.message)) { showAuthError('O servidor não conseguiu enviar o e-mail agora. Peça ao administrador uma senha temporária.'); return; }
  // Mensagem neutra: não revela se o e-mail existe
  showAuthInfo('Se o e-mail estiver cadastrado, você receberá o link em instantes. Abra o link neste mesmo navegador. Verifique também o spam.');
}

async function handleSetPassword(event) {
  event.preventDefault();
  const p1 = $('newPassword').value;
  const p2 = $('newPasswordConfirm').value;
  if (!isStrongPassword(p1)) { showAuthError('A senha não atende aos requisitos de segurança.'); return; }
  if (p1 !== p2) { showAuthError('As senhas não conferem.'); return; }
  const btn = event.submitter || event.target.querySelector('button[type=submit]');
  setButtonLoading(btn, true, 'Salvando…');
  if (state.forcePw) {
    const res = await callFn('set_own_password', { password: p1 }, { silent: true });
    if (!res.ok) { setButtonLoading(btn, false); showAuthError(res.error); return; }
    await sb.auth.refreshSession();
    state.forcePw = false;
  } else {
    const { error } = await sb.auth.updateUser({ password: p1 });
    if (error) { setButtonLoading(btn, false); showAuthError(/same|different/i.test(error.message) ? 'A nova senha deve ser diferente da anterior.' : translateError(error)); return; }
  }
  setButtonLoading(btn, false);
  $('newPassword').value = ''; $('newPasswordConfirm').value = '';
  state.recovery = false;
  showToast('Senha definida com sucesso!');
  await afterSignIn();
}

async function afterSignIn() {
  try {
    const { data: { user }, error: uErr } = await sb.auth.getUser();
    if (uErr || !user) { showAuthStep('login'); return; }
    if (state.recovery) { showAuthStep('setpw'); return; }
    if (!isEmailInstitucional(user.email)) {
      teardownApp();
      await sb.auth.signOut();
      showAuthStep('login');
      showAuthError(MSG_DOMINIO);
      return;
    }

    // Senha temporária: troca obrigatória antes de qualquer acesso
    if (user.app_metadata?.must_change_password === true) {
      state.forcePw = true;
      showAuthStep('setpw');
      return;
    }

    const { data: aalData } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    state.trusted = false;
    if (aalData && aalData.nextLevel === 'aal2' && aalData.currentLevel !== 'aal2') {
      const trust = await verifyTrustedDevice(user.id);
      if (!trust.ok) {
        showAuthStep('mfa');
        const notes = {
          expired: 'A confiança deste dispositivo expirou (30 dias). Confirme o código para renová-la.',
          browser_changed: 'Detectamos um navegador diferente neste dispositivo. Por segurança, confirme o código.',
          unknown_device: 'Este dispositivo deixou de ser confiável (senha ou 2FA alterados, ou removido). Confirme o código.'
        };
        if (notes[trust.reason]) { $('mfaRiskNote').textContent = notes[trust.reason]; $('mfaRiskNote').classList.remove('hidden'); }
        return;
      }
      state.trusted = true;
    }
    state.aal = aalData?.currentLevel || 'aal1';
    state.user = user;

    const { data: profile, error: pErr } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
    if (pErr || !profile) {
      teardownApp();
      await sb.auth.signOut();
      showAuthStep('login');
      showAuthError('Seu perfil não foi encontrado. Fale com o administrador.');
      return;
    }
    if (!profile.ativo) {
      teardownApp();
      await sb.auth.signOut();
      showAuthStep('login');
      showAuthError('Seu acesso está desativado. Fale com o administrador.');
      return;
    }
    state.profile = profile;
    syncThemeFromProfile();
    await refreshFactors();

    if (!sessionStorage.getItem('cohab-ascom-access-logged')) {
      sessionStorage.setItem('cohab-ascom-access-logged', '1');
      sb.rpc('registrar_acesso').then(() => {}, () => {});
    }

    enterApp();
  } catch (e) {
    showAuthStep('login');
    showAuthError(translateError(e));
  }
}

async function refreshFactors() {
  const { data } = await sb.auth.mfa.listFactors();
  state.factors = (data?.all || []).filter(f => f.factor_type === 'totp');
}

async function signOut() {
  closeAllDropdowns();
  sessionStorage.removeItem('cohab-ascom-access-logged');
  teardownApp();
  if (sb) await sb.auth.signOut({ scope: 'local' }).catch(() => {});
  showAuthStep('login');
}

function signOutEverywhere() {
  openConfirmModal('Sair de todos os dispositivos', 'Todas as suas sessões serão encerradas, inclusive esta, e nenhum dispositivo continuará confiável.', async () => {
    sessionStorage.removeItem('cohab-ascom-access-logged');
    if (state.user) {
      await sb.from('trusted_devices').delete().eq('user_id', state.user.id);
      localStorage.removeItem(TRUST_PREFIX + state.user.id);
    }
    teardownApp();
    await sb.auth.signOut({ scope: 'global' }).catch(() => {});
    showAuthStep('login');
    showAuthInfo('Você saiu de todos os dispositivos.');
  }, 'Sair de todos');
}

function teardownApp() {
  if (state.channel) { sb?.removeChannel(state.channel); state.channel = null; }
  stopIdleTimer();
  Object.assign(state, { user: null, profile: null, aal: 'aal1', trusted: false, forcePw: false, factors: [], pautas: [], suggestions: [], logs: [], profiles: [], editorias: ['Serviços'], loaded: false });
  pautas = [];
  document.body.dataset.role = 'none';
  document.querySelectorAll('[data-modal]').forEach(m => { m.classList.add('hidden'); m.classList.remove('flex'); });
  closeModal('idleModal');
}

// =============================================================================
// ENTRADA NO APP
// =============================================================================
let LOADING_HTML = '';
function enterApp() {
  if (!LOADING_HTML) LOADING_HTML = $('loadingState').innerHTML;
  showScreen('app');
  document.body.dataset.role = state.profile.role;
  updateUserChip();
  applyRoleUI();
  renderPriorityLegend();
  renderCanaisChoices([]);
  $('loadingState').innerHTML = LOADING_HTML;
  $('loadingState').classList.remove('hidden');
  TABS.forEach(t => $(`view-${t}`)?.classList.add('hidden'));
  loadAll().then(() => {
    if (!state.user) return;
    if (!state.loaded) {
      $('loadingState').innerHTML = `<i class="fa-solid fa-triangle-exclamation text-2xl text-cohab-terracotta"></i>
        <span class="text-xs font-bold">Não foi possível carregar os dados.</span>
        <button type="button" onclick="location.reload()" class="btn-primary h-9 px-4 text-xs">Tentar novamente</button>`;
      return;
    }
    $('loadingState').classList.add('hidden');
    switchTab(currentTab === 'users' && !can.adminRole() ? 'calendar' : currentTab);
  });
  subscribeRealtime();
  startIdleTimer();
}

function updateUserChip() {
  const p = state.profile;
  $('userAvatar').textContent = getPersonInitials(p.nome || p.email) || '?';
  $('userName').textContent = p.nome || p.email;
  $('userRoleLabel').textContent = ROLE_LABELS[p.role] || p.role;
  $('userMenuName').textContent = p.nome || '—';
  $('userMenuEmail').textContent = p.email || state.user?.email || '';
}

function applyRoleUI() {
  document.querySelectorAll('[data-requires="edit"]').forEach(el => el.classList.toggle('hidden', !can.edit()));
  document.querySelectorAll('[data-requires="admin-role"]').forEach(el => el.classList.toggle('hidden', !can.adminRole()));
  $('readOnlyBanner').classList.toggle('hidden', can.edit());
  $('mfaAdminBanner').classList.toggle('hidden', !(can.adminRole() && CFG.ADMIN_REQUIRES_MFA && !strongAuth()));
}

// =============================================================================
// DADOS (Supabase)
// =============================================================================
function mapPauta(row) {
  return {
    id: row.id,
    titulo: row.titulo,
    data: row.data,
    tipo: row.tipo,
    prioridade: row.prioridade,
    nivel_manual: row.nivel_manual || null,
    nivel: calcNivel({ data: row.data, tipo: row.tipo, nivel_manual: row.nivel_manual }),
    canais: Array.isArray(row.canais) ? row.canais : [],
    criado_por_nome: row.criado_por_nome || '',
    status: normalizeLegacyStatus(row.status),
    responsavel: normalizeAssignees(row.responsaveis),
    formato: row.formato || '',
    formatos: row.formatos && typeof row.formatos === 'object' ? row.formatos : {},
    editoria: row.editoria || 'Serviços',
    descricao: row.descricao || '',
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at: row.created_at,
    updated_at: row.updated_at
  };
}

async function loadAll() {
  setSync('loading');
  try {
    const [p, s, l, pr, ed, cp, cpers, fpers] = await Promise.all([
      sb.from('pautas').select('*').is('deleted_at', null).order('data', { ascending: true }),
      sb.from('sugestoes').select('*').order('created_at', { ascending: false }),
      sb.from('logs').select('*').order('created_at', { ascending: false }).limit(500),
      sb.from('profiles').select('id, nome, email, role, ativo, created_at').order('nome', { ascending: true }),
      sb.from('editorias').select('nome').order('nome', { ascending: true }),
      sb.from('config_prioridade').select('regras').eq('id', 1).maybeSingle(),
      sb.from('canais_personalizados').select('id, nome, removida_em').order('created_at', { ascending: true }),
      sb.from('formatos_personalizados').select('canal, nome, removida_em').order('created_at', { ascending: true })
    ]);
    const firstErr = [p, s, l, pr, ed].find(r => r.error)?.error;
    if (firstErr) throw firstErr;
    aplicarRegrasPrioridade(!cp.error && cp.data ? cp.data.regras : null);
    // destinos e formatos criados pela equipe (se a tabela ainda não existir, segue só com os padrão)
    CanaisCohab.definirPersonalizados(cpers.error ? [] : cpers.data, fpers.error ? [] : fpers.data);

    state.pautas = (p.data || []).map(mapPauta);
    pautas = state.pautas;
    state.suggestions = s.data || [];
    state.logs = l.data || [];
    state.profiles = pr.data || [];
    state.editorias = [...new Set(['Serviços', ...(ed.data || []).map(e => e.nome)])];

    // Atualiza o próprio perfil (papel pode ter mudado por outro admin)
    const me = state.profiles.find(x => x.id === state.user?.id);
    if (me) {
      if (!me.ativo) { await signOut(); showAuthError('Seu acesso foi desativado.'); return; }
      const roleChanged = me.role !== state.profile.role;
      state.profile = { ...state.profile, ...me };
      if (roleChanged) {
        document.body.dataset.role = me.role;
        updateUserChip();
        applyRoleUI();
        showToast(`Seu papel foi alterado para ${ROLE_LABELS[me.role]}.`, 'info');
      }
    }

    state.loaded = true;
    renderEditoriaOptions($('pautaEditoria')?.value || 'Serviços');
    renderAll();
    window.AscomInbox?.onReload?.();
    setSync(state.channel ? 'live' : 'ok');
  } catch (e) {
    setSync('error');
    showToast(translateError(e), 'error');
  }
}

function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => { if (state.user) loadAll(); }, 350);
}

function subscribeRealtime() {
  if (state.channel) sb.removeChannel(state.channel);
  state.channel = sb
    .channel('ascom-planejamento')
    .on('postgres_changes', { event: '*', schema: 'public' }, () => scheduleReload())
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') setSync('live');
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setSync('ok');
    });
}

function setSync(status) {
  // Sincronização ao vivo continua ativa; só avisamos quando há erro de conexão.
  if (status === 'error') document.body.dataset.sync = 'error'; else delete document.body.dataset.sync;
}

// =============================================================================
// INATIVIDADE
// =============================================================================
let idleTimer = null, idleWarnTimer = null, idleCountdownTimer = null;
const IDLE_MS = Math.max(5, Number(CFG.INACTIVITY_MINUTES) || 30) * 60000;
const IDLE_WARN_MS = 60000;
const IDLE_EVENTS = ['mousemove', 'keydown', 'click', 'scroll', 'touchstart'];
let lastActivity = 0;

function onActivity() {
  const now = Date.now();
  if (now - lastActivity < 5000) return;
  lastActivity = now;
  if ($('idleModal').classList.contains('hidden')) resetIdleTimer(false);
}

function startIdleTimer() {
  IDLE_EVENTS.forEach(ev => window.addEventListener(ev, onActivity, { passive: true }));
  resetIdleTimer(false);
}

function stopIdleTimer() {
  IDLE_EVENTS.forEach(ev => window.removeEventListener(ev, onActivity));
  clearTimeout(idleTimer); clearTimeout(idleWarnTimer); clearInterval(idleCountdownTimer);
}

function resetIdleTimer(fromModal) {
  clearTimeout(idleTimer); clearTimeout(idleWarnTimer); clearInterval(idleCountdownTimer);
  if (fromModal) { $('idleModal').classList.add('hidden'); $('idleModal').classList.remove('flex'); }
  if (!state.user) return;
  idleWarnTimer = setTimeout(() => {
    let left = IDLE_WARN_MS / 1000;
    $('idleCountdown').textContent = left;
    $('idleModal').classList.remove('hidden'); $('idleModal').classList.add('flex');
    idleCountdownTimer = setInterval(() => { left -= 1; $('idleCountdown').textContent = Math.max(0, left); }, 1000);
  }, IDLE_MS - IDLE_WARN_MS);
  idleTimer = setTimeout(async () => {
    await signOut();
    showAuthInfo('Você foi desconectado por inatividade.');
  }, IDLE_MS);
}

// =============================================================================
// NAVEGAÇÃO E BUSCA
// =============================================================================
function switchTab(tabName) {
  if (tabName === 'users' && !can.adminRole()) tabName = 'calendar';
  currentTab = tabName;
  TABS.forEach(name => {
    $(`view-${name}`)?.classList.toggle('hidden', name !== tabName || !state.loaded);
    const btn = $(`tab-${name}`);
    if (btn) {
      btn.classList.toggle('active', name === tabName);
      btn.setAttribute('aria-selected', name === tabName ? 'true' : 'false');
    }
  });
  renderAll();
}

function openSearchOverlay(shouldFocus = false) {
  clearTimeout(searchCloseTimer); searchCloseTimer = null;
  const panel = $('searchOverlayPanel');
  panel.classList.remove('invisible', 'opacity-0', 'scale-x-95', 'pointer-events-none');
  if (shouldFocus) $('searchInput').focus();
}

function handleSearchMouseLeave() {
  const input = $('searchInput');
  if ((input.value || '').trim() || document.activeElement === input) return;
  searchCloseTimer = setTimeout(() => closeSearchOverlay(false), 140);
}

function handleSearchBlur() {
  const input = $('searchInput');
  if ((input.value || '').trim()) return;
  setTimeout(() => {
    if (!$('navSearchContainer').matches(':hover') && document.activeElement !== input) closeSearchOverlay(false);
  }, 120);
}

function closeSearchOverlay(clear = false) {
  clearTimeout(searchCloseTimer); searchCloseTimer = null;
  const input = $('searchInput');
  if (document.activeElement === input) input.blur();
  $('searchOverlayPanel').classList.add('invisible', 'opacity-0', 'scale-x-95', 'pointer-events-none');
  if (clear) clearSearchInput();
}

function clearSearchInput() { $('searchInput').value = ''; applyFilters(); }

function closeAllDropdowns() { document.querySelectorAll('[data-dropdown-menu]').forEach(m => m.classList.add('hidden')); }

function toggleCustomDropdown(menuId, event) {
  if (event) event.stopPropagation();
  const target = $(menuId);
  if (!target) return;
  const wasHidden = target.classList.contains('hidden');
  closeAllDropdowns();
  if (!wasHidden) return;
  target.classList.remove('hidden');
  // Menu de status dos cartões: fica por cima de tudo (não é cortado pela caixa do dia)
  if (menuId.startsWith('statusMenu-')) {
    const btn = target.closest('[data-dropdown-root]')?.querySelector('button');
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    const w = Math.max(r.width, 128);
    const h = target.offsetHeight;
    const abaixo = window.innerHeight - r.bottom - 8 >= h || r.top < h + 8;
    Object.assign(target.style, {
      position: 'fixed', zIndex: '70', width: `${w}px`, marginTop: '0', marginBottom: '0',
      left: `${Math.max(8, Math.min(r.left, window.innerWidth - w - 8))}px`,
      top: abaixo ? `${r.bottom + 4}px` : `${r.top - h - 4}px`, bottom: 'auto'
    });
  }
}
// menus de status abertos fecham ao rolar a página (não ficam soltos na tela)
window.addEventListener('scroll', (e) => {
  if (e.target instanceof Element && e.target.closest('[data-dropdown-menu]')) return;
  document.querySelectorAll('[id^="statusMenu-"]:not(.hidden)').forEach(m => m.classList.add('hidden'));
}, true);

function applyFilters() {
  const q = ($('searchInput').value || '').trim();
  $('clearSearchBtn').classList.toggle('hidden', !q);
  $('searchActiveDot').classList.toggle('hidden', !q);
  renderAll();
}

function stripAccents(s) { return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, ''); }

function matchesSearchAndFilter(pauta) {
  const q = stripAccents(($('searchInput')?.value || '').trim().toLowerCase());
  if (!q) return true;
  const st = normalizeLegacyStatus(pauta.status);
  const tipoLabel = pauta.tipo === 'QUENTE' ? 'pauta quente' : 'pauta fria';
  const prioText = st !== 'Publicado' ? `prioridade ${PRIORITY_META[prioOf(pauta)].label}` : 'publicado concluido realizado';
  const assignees = normalizeAssignees(pauta.responsavel);
  const day = pauta.data ? String(parseInt(pauta.data.split('-')[2], 10)) : '';
  const monthName = pauta.data ? (MONTH_NAMES[parseInt(pauta.data.split('-')[1], 10) - 1] || '') : '';
  const haystack = stripAccents([
    pauta.titulo, pauta.editoria, pauta.formato, pauta.descricao, st, tipoLabel, prioText,
    assignees.join(' '), assignees.map(getPersonInitials).join(' '),
    formatDateBR(pauta.data), pauta.data, day ? `dia ${day}` : '', monthName, CanaisCohab.nomes(pauta.canais).join(' ')
  ].join(' ').toLowerCase());
  return q.split(/\s+/).filter(Boolean).every(t => haystack.includes(t));
}

function renderCrossMonthBanner() {
  const banner = $('searchCrossMonthBanner');
  const q = ($('searchInput').value || '').trim();
  if (!q || currentTab !== 'calendar') { banner.classList.add('hidden'); banner.classList.remove('flex'); return; }
  const prefix = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
  const matches = state.pautas.filter(matchesSearchAndFilter);
  const inMonth = matches.filter(p => p.data.startsWith(prefix)).length;
  const others = {};
  matches.filter(p => !p.data.startsWith(prefix)).forEach(p => { const k = p.data.slice(0, 7); others[k] = (others[k] || 0) + 1; });
  const keys = Object.keys(others).sort();
  if (keys.length === 0) { banner.classList.add('hidden'); banner.classList.remove('flex'); return; }
  $('searchCrossMonthText').textContent = `${inMonth} resultado(s) neste mês • ${matches.length - inMonth} em outros meses:`;
  $('searchCrossMonthActions').innerHTML = keys.slice(0, 6).map(k => {
    const [y, m] = k.split('-');
    return `<button type="button" onclick="jumpToMonth(${parseInt(y, 10)}, ${parseInt(m, 10) - 1})" class="px-2.5 py-1 rounded-lg bg-surface border border-amber-300 font-bold text-amber-900 hover:bg-amber-100">${MONTH_NAMES[parseInt(m, 10) - 1].slice(0, 3)}/${y} (${others[k]})</button>`;
  }).join('');
  banner.classList.remove('hidden'); banner.classList.add('flex');
}

// =============================================================================
// CALENDÁRIO
// =============================================================================
function buildYearOptions() {
  const sel = $('yearSelect');
  const base = new Date().getFullYear();
  const years = new Set([currentYear]);
  for (let y = base - 2; y <= base + 4; y++) years.add(y);
  state.pautas.forEach(p => years.add(parseInt(p.data.slice(0, 4), 10)));
  sel.innerHTML = [...years].sort().map(y => `<option value="${y}">${y}</option>`).join('');
  sel.value = String(currentYear);
}

function syncMonthSelectors() {
  if (!$('monthSelect').options.length) {
    $('monthSelect').innerHTML = MONTH_NAMES.map((m, i) => `<option value="${i}">${m}</option>`).join('');
  }
  buildYearOptions();
  $('monthSelect').value = String(currentMonth);
}

function resetAgendaRange() { agendaRange.before = 0; agendaRange.after = 0; agendaLastAutoY = 0; }

function stepMonth(delta, opts = {}) {
  resetAgendaRange();
  selectedDayISO = null;
  currentMonth += delta;
  if (currentMonth < 0) { currentMonth = 11; currentYear--; }
  else if (currentMonth > 11) { currentMonth = 0; currentYear++; }
  renderCalendar();
  animateMonthChange(delta);
  // vindo do rodapé: sobe até o topo do calendário para mostrar o mês novo
  if (opts.fromFooter) $('view-calendar')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  renderCrossMonthBanner();
}

function jumpToMonth(y, m) { resetAgendaRange(); currentYear = y; currentMonth = m; switchTab('calendar'); }

function goToToday() {
  const d = new Date();
  currentYear = d.getFullYear(); currentMonth = d.getMonth();
  if (currentTab !== 'calendar') switchTab('calendar'); else { renderCalendar(); renderCrossMonthBanner(); }
}

function handleMonthYearChange() {
  resetAgendaRange();
  selectedDayISO = null;
  currentMonth = parseInt($('monthSelect').value, 10);
  currentYear = parseInt($('yearSelect').value, 10);
  renderCalendar();
  renderCrossMonthBanner();
}

function easterDate(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

// Feriados e pontos facultativos que afetam o expediente da Cohab Minas em Belo Horizonte.
// Fontes: feriados nacionais (Lei 662/1949, Lei 6.802/1980, Lei 14.759/2023);
// feriados municipais de BH (Lei municipal 1.327/1967, consolidada na Lei 11.397/2022:
// Sexta-feira da Paixão, Corpus Christi, Assunção de Nossa Senhora e Imaculada Conceição);
// pontos facultativos: calendário do Governo de Minas para as repartições estaduais
// (Diário do Executivo de 02/12/2025 para 2026). Para anos sem calendário publicado,
// os pontos facultativos usuais aparecem como "previsto".
const HOLIDAY_SOURCE = 'Feriados nacionais e municipais de Belo Horizonte (Lei 1.327/1967); pontos facultativos do calendário do Governo de Minas para as repartições estaduais.';
const PONTOS_FACULTATIVOS_MG = {
  2026: {
    '2026-01-02': 'Dia seguinte ao Ano-Novo', '2026-02-16': 'Carnaval', '2026-02-17': 'Carnaval', '2026-02-18': 'Quarta-feira de Cinzas',
    '2026-04-02': 'Quinta-feira Santa', '2026-04-20': 'Véspera de Tiradentes', '2026-06-05': 'Dia seguinte a Corpus Christi',
    '2026-10-30': 'Dia do Servidor Público', '2026-12-07': 'Véspera da Imaculada Conceição', '2026-12-24': 'Véspera de Natal', '2026-12-31': 'Véspera de Ano-Novo'
  }
};
const holidayCache = {};
/** Mapa ISO → { nome, tipo: 'nacional' | 'municipal' | 'facultativo', previsto?: true }. Uma entrada por data. */
function getHolidaysForYear(year) {
  if (holidayCache[year]) return holidayCache[year];
  const easter = easterDate(year);
  const rel = (days) => { const d = new Date(easter); d.setDate(d.getDate() + days); return toISODate(d); };
  const out = {};
  const add = (iso, nome, tipo, previsto = false) => {
    const cur = out[iso];
    const rank = { nacional: 3, municipal: 2, facultativo: 1 };
    if (!cur) { out[iso] = { nome, tipo, ...(previsto ? { previsto: true } : {}) }; return; }
    if (cur.nome === nome) return;                       // não duplica a mesma data
    if (rank[tipo] > rank[cur.tipo]) out[iso] = { nome: `${nome} · ${cur.nome}`, tipo };
    else if (tipo !== 'facultativo') cur.nome = `${cur.nome} · ${nome}`;
  };
  // nacionais
  add(`${year}-01-01`, 'Confraternização Universal', 'nacional');
  add(rel(-2), 'Sexta-feira Santa', 'nacional');
  add(`${year}-04-21`, 'Tiradentes', 'nacional');
  add(`${year}-05-01`, 'Dia do Trabalho', 'nacional');
  add(`${year}-09-07`, 'Independência do Brasil', 'nacional');
  add(`${year}-10-12`, 'Nossa Sra. Aparecida', 'nacional');
  add(`${year}-11-02`, 'Finados', 'nacional');
  add(`${year}-11-15`, 'Proclamação da República', 'nacional');
  add(`${year}-11-20`, 'Consciência Negra', 'nacional');
  add(`${year}-12-25`, 'Natal', 'nacional');
  // municipais de Belo Horizonte
  add(rel(60), 'Corpus Christi', 'municipal');
  add(`${year}-08-15`, 'Assunção de Nossa Senhora', 'municipal');
  add(`${year}-12-08`, 'Imaculada Conceição', 'municipal');
  // pontos facultativos (governo estadual)
  const oficial = PONTOS_FACULTATIVOS_MG[year];
  if (oficial) Object.entries(oficial).forEach(([iso, nome]) => add(iso, nome, 'facultativo'));
  else {
    add(rel(-48), 'Carnaval', 'facultativo', true);
    add(rel(-47), 'Carnaval', 'facultativo', true);
    add(rel(-46), 'Quarta-feira de Cinzas', 'facultativo', true);
    add(rel(-3), 'Quinta-feira Santa', 'facultativo', true);
    add(`${year}-10-28`, 'Dia do Servidor Público', 'facultativo', true);
    add(`${year}-12-24`, 'Véspera de Natal', 'facultativo', true);
    add(`${year}-12-31`, 'Véspera de Ano-Novo', 'facultativo', true);
  }
  holidayCache[year] = out;
  return out;
}
const holidayLabel = (h) => h ? (h.tipo === 'facultativo' ? `${h.nome} (ponto facultativo${h.previsto ? ', previsto' : ''})` : `${h.nome}${h.tipo === 'municipal' ? ' (feriado em BH)' : ''}`) : '';
const holidayBadge = (h, cls = '') => h ? `<div class="hol-badge hol-${h.tipo === 'facultativo' ? 'facultativo' : 'feriado'} ${cls}" data-tip="${escapeHTML(holidayLabel(h))}"><i class="fa-regular ${h.tipo === 'facultativo' ? 'fa-calendar-minus' : 'fa-calendar-check'}"></i><span>${escapeHTML(h.tipo === 'facultativo' ? `Facult.: ${h.nome}` : h.nome)}</span></div>` : '';

function renderCalendar() {
  const grid = $('calendarGrid');
  if (!grid) return;
  syncMonthSelectors();
  grid.innerHTML = '';

  const firstDayWeekday = new Date(currentYear, currentMonth, 1).getDay();
  const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate();
  const daysInPrevMonth = new Date(currentYear, currentMonth, 0).getDate();
  const totalCells = Math.ceil((firstDayWeekday + daysInMonth) / 7) * 7;
  const tISO = todayISO();
  const holidays = { ...getHolidaysForYear(currentYear - 1), ...getHolidaysForYear(currentYear), ...getHolidaysForYear(currentYear + 1) };
  const editable = can.edit();

  const isMobile = window.matchMedia('(max-width: 767px)').matches;
  const isAgenda = isMobile && calView === 'lista';
  const isMiniMonth = isMobile && calView === 'mes';
  syncCalViewToggle();
  $('calendarWeekHeader').classList.toggle('hidden', isAgenda);
  grid.classList.toggle('calendar-grid-7', !isAgenda);
  grid.classList.toggle('gap-px', !isAgenda);
  grid.classList.toggle('bg-cohab-border', !isAgenda);
  grid.classList.toggle('mini-month', isMiniMonth);
  $('calendarDayPanel').classList.toggle('hidden', isAgenda);
  grid.classList.toggle('cal-grid-desk', !isAgenda && !isMiniMonth);
  renderCalendarFooter(isAgenda);
  if (isAgenda) { renderAgenda(grid, tISO, editable); return; }
  if (isMiniMonth) { renderMiniMonth(grid, tISO, holidays, editable, firstDayWeekday, daysInMonth); return; }

  // Grade do computador: todas as semanas com a mesma altura. Cada dia mostra a primeira
  // pauta em caixa completa e uma linha de resumo (uma bolinha por pauta, na cor do status).
  // A semana só cresce quando a pessoa pede "Mostrar mais".
  const monthPrefix = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-`;
  if (selectedDayISO && !selectedDayISO.startsWith(monthPrefix)) selectedDayISO = null;
  const frag = document.createDocumentFragment();
  let rowKey = '';
  let weekFound = false;
  for (let cellIdx = 0; cellIdx < totalCells; cellIdx++) {
    const dayOffset = cellIdx - firstDayWeekday + 1;
    let cellYear = currentYear, cellMonth = currentMonth, cellDay = dayOffset, isCurrentMonth = true;
    if (dayOffset <= 0) {
      isCurrentMonth = false; cellDay = daysInPrevMonth + dayOffset; cellMonth = currentMonth - 1;
      if (cellMonth < 0) { cellMonth = 11; cellYear--; }
    } else if (dayOffset > daysInMonth) {
      isCurrentMonth = false; cellDay = dayOffset - daysInMonth; cellMonth = currentMonth + 1;
      if (cellMonth > 11) { cellMonth = 0; cellYear++; }
    }

    const isoDate = `${cellYear}-${String(cellMonth + 1).padStart(2, '0')}-${String(cellDay).padStart(2, '0')}`;
    if (cellIdx % 7 === 0) rowKey = isoDate;
    const rowExpanded = rowKey === expandedWeekISO;
    if (rowExpanded) weekFound = true;
    const isToday = isoDate === tISO;
    const isPastDay = isoDate < tISO && isCurrentMonth;
    const hol = isCurrentMonth ? holidays[isoDate] : null;
    const weekend = cellIdx % 7 === 0 || cellIdx % 7 === 6;
    const isSel = isoDate === selectedDayISO;
    // destaque suave: no dia escolhido; sem escolha, no dia de hoje
    const isHighlight = isCurrentMonth && isoDate === (selectedDayISO || tISO);

    const cell = document.createElement('div');
    cell.className = `calendar-cell cal-cell ${rowExpanded ? 'is-expanded' : ''} ${isSel ? 'is-selected' : ''} ${
      !isCurrentMonth ? 'bg-cohab-muted text-cohab-medium/60'
        : isHighlight ? 'bg-cohab-terracottaLight/40 ring-1 ring-inset ring-cohab-terracotta/40'
          : isPastDay ? 'bg-cohab-past'
            : weekend ? 'bg-cohab-weekend hover:bg-cohab-bg/40' : 'bg-surface hover:bg-cohab-bg/30'}`;
    cell.dataset.iso = isoDate;
    cell.dataset.week = rowKey;
    if (isHighlight) cell.dataset.hl = '1';
    if (isCurrentMonth) {
      cell.onclick = (e) => { if (!e.target.closest('[data-pauta-card], button, [data-dropdown-root]')) selectCalendarDay(isoDate); };
      if (editable) cell.ondblclick = (e) => { if (!e.target.closest('[data-pauta-card]')) openPautaModal(null, isoDate); };
    }

    const dayPautas = isCurrentMonth ? state.pautas.filter(p => p.data === isoDate && matchesSearchAndFilter(p)).sort(sortByPriority) : [];

    const header = document.createElement('div');
    header.className = 'cal-cell-head';
    header.innerHTML = `
      <div class="flex items-center gap-1 min-w-0">
        <span class="text-xs font-extrabold ${isToday ? 'px-1.5 py-0.5 rounded-md bg-cohab-terracotta text-white'
          : isPastDay ? 'line-through text-cohab-medium' : isCurrentMonth ? 'text-cohab-graphite' : 'text-cohab-medium/60'}">${cellDay}</span>
        ${isToday ? '<span class="text-[9px] font-extrabold uppercase text-cohab-terracotta hidden sm:inline">Hoje</span>' : ''}
      </div>
      ${isCurrentMonth && editable ? `
        <button type="button" onclick="openPautaModal(null, '${isoDate}')" title="Adicionar pauta em ${formatDateBR(isoDate)}" class="add-day-btn w-5 h-5 rounded-md text-cohab-medium hover:text-cohab-terracotta hover:bg-cohab-terracottaLight flex items-center justify-center transition">
          <i class="fa-solid fa-plus text-[9px]"></i>
        </button>` : ''}`;
    cell.appendChild(header);

    // espaço do feriado: sempre reservado, para todas as semanas ficarem iguais
    const holSlot = document.createElement('div');
    holSlot.className = 'cal-hol-slot';
    holSlot.innerHTML = holidayBadge(hol);
    cell.appendChild(holSlot);

    const stack = document.createElement('div');
    stack.className = 'cal-stack';
    (rowExpanded ? dayPautas : dayPautas.slice(0, 1)).forEach(p => stack.appendChild(buildCalendarCard(p, isPastDay, editable, 'cell')));
    cell.appendChild(stack);

    const sum = document.createElement('div');
    sum.className = `cal-summary${dayPautas.length ? '' : ' is-empty'}`;
    if (dayPautas.length) {
      const n = dayPautas.length;
      sum.innerHTML = `
        <span class="cal-dots ${n > 12 ? 'is-many' : ''}" role="img" aria-label="${n} demanda(s): ${dayPautas.map(p => p.status).join(', ')}">${dayPautas.map(p => `<span class="cal-dot" style="background:${(STATUS_META[p.status] || STATUS_META['A Fazer']).dotHex}" data-tip="${escapeHTML(p.status)}"></span>`).join('')}</span>
        ${n > 1 ? `<button type="button" class="cal-more" onclick="toggleWeekExpand('${rowKey}')" aria-expanded="${rowExpanded}" aria-label="${rowExpanded ? 'Mostrar menos' : 'Mostrar mais'}: semana de ${formatDateBR(rowKey)}">
          <span>${rowExpanded ? 'Mostrar menos' : 'Mostrar mais'}</span><i class="fa-solid ${rowExpanded ? 'fa-chevron-up' : 'fa-chevron-down'}"></i>
        </button>` : ''}`;
    }
    cell.appendChild(sum);
    frag.appendChild(cell);
  }
  grid.appendChild(frag);
  if (expandedWeekISO && !weekFound) expandedWeekISO = null;
  renderDayPanel(selectedDayISO, tISO, holidays, editable, true);
}

// "Mostrar mais / Mostrar menos": abre ou fecha só a semana pedida, com todas as pautas
function toggleWeekExpand(weekISO) {
  expandedWeekISO = expandedWeekISO === weekISO ? null : weekISO;
  renderCalendar();
}

// Escolhe (ou recolhe) o dia: a lista completa aparece logo abaixo da grade, sem mexer nas linhas
function selectCalendarDay(iso) {
  const isMobile = window.matchMedia('(max-width: 767px)').matches;
  selectedDayISO = (!isMobile && selectedDayISO === iso) ? null : iso;
  renderCalendar(); // sem rolar a página: a lista aparece abaixo da grade
}

// ---------------------------------------------------------------- formato do calendário
function setCalView(v) {
  calView = v === 'mes' ? 'mes' : 'lista';
  try { localStorage.setItem(CAL_VIEW_KEY, calView); } catch (_) { /* noop */ }
  resetAgendaRange();
  renderCalendar();
}
function syncCalViewToggle() {
  document.querySelectorAll('#calViewToggle [data-cal-view]').forEach(b => {
    const on = b.dataset.calView === calView;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', String(on));
  });
}

// Rodapé com mês anterior / próximo (computador e grade do celular)
function renderCalendarFooter(hidden) {
  const nav = $('calendarFooterNav');
  if (!nav) return;
  nav.classList.toggle('hidden', hidden);
  if (hidden) { nav.innerHTML = ''; return; }
  const [py, pm] = monthOffset(currentYear, currentMonth, -1);
  const [ny, nm] = monthOffset(currentYear, currentMonth, 1);
  nav.innerHTML = `
    <button type="button" onclick="stepMonth(-1, { fromFooter: true })" class="cal-footer-btn"><i class="fa-solid fa-chevron-left text-[10px]"></i><span><small>Anterior</small>${MONTH_NAMES[pm]} ${py !== currentYear ? py : ''}</span></button>
    <span class="cal-footer-current">${MONTH_NAMES[currentMonth]} ${currentYear}</span>
    <button type="button" onclick="stepMonth(1, { fromFooter: true })" class="cal-footer-btn justify-end text-right"><span><small>Próximo</small>${MONTH_NAMES[nm]} ${ny !== currentYear ? ny : ''}</span><i class="fa-solid fa-chevron-right text-[10px]"></i></button>`;
}

// Animação suave ao trocar de mês (direção do movimento)
function animateMonthChange(delta) {
  const grid = $('calendarGrid');
  if (!grid || !delta) return;
  grid.classList.remove('cal-slide-next', 'cal-slide-prev');
  void grid.offsetWidth;
  grid.classList.add(delta > 0 ? 'cal-slide-next' : 'cal-slide-prev');
}

// Deslizar o dedo para os lados troca de mês (grade no celular, tablet e telas de toque)
(function setupCalendarSwipe() {
  let x0 = null, y0 = null, t0 = 0;
  const target = () => $('calendarGrid');
  document.addEventListener('touchstart', (e) => {
    const g = target();
    if (!g || !g.contains(e.target) || (calView === 'lista' && window.matchMedia('(max-width: 767px)').matches)) { x0 = null; return; }
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; t0 = Date.now();
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Date.now() - t0 > 700 || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
    stepMonth(dx < 0 ? 1 : -1);
  }, { passive: true });
})();

// Grade compacta do celular: pontinhos coloridos por dia; ao tocar, a lista do dia aparece abaixo
function renderMiniMonth(grid, tISO, holidays, editable, firstDayWeekday, daysInMonth) {
  const iso = (d) => `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const inMonth = (s) => s && s.startsWith(`${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-`);
  if (!inMonth(selectedDayISO)) {
    const firstWith = [...Array(daysInMonth)].map((_, i) => iso(i + 1)).find(d => state.pautas.some(p => p.data === d && matchesSearchAndFilter(p)));
    selectedDayISO = inMonth(tISO) ? tISO : (firstWith || iso(1));
  }
  const cells = Math.ceil((firstDayWeekday + daysInMonth) / 7) * 7;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < cells; i++) {
    const d = i - firstDayWeekday + 1;
    const cell = document.createElement('button');
    cell.type = 'button';
    if (d < 1 || d > daysInMonth) { cell.className = 'mini-day is-out'; cell.disabled = true; cell.setAttribute('aria-hidden', 'true'); frag.appendChild(cell); continue; }
    const dISO = iso(d);
    const items = state.pautas.filter(p => p.data === dISO && matchesSearchAndFilter(p)).sort(sortByPriority);
    const dow = i % 7;
    cell.className = `mini-day${dISO === tISO ? ' is-today' : ''}${dISO === selectedDayISO ? ' is-selected' : ''}${dISO < tISO ? ' is-past' : ''}${dow === 0 || dow === 6 ? ' is-weekend' : ''}`;
    cell.setAttribute('aria-label', `${d} de ${MONTH_NAMES[currentMonth]}${items.length ? `, ${items.length} pauta(s)` : ''}${holidays[dISO] ? `, ${holidayLabel(holidays[dISO])}` : ''}`);
    cell.setAttribute('aria-pressed', String(dISO === selectedDayISO));
    const dots = items.map(p => `<span class="mini-dot ${(STATUS_META[p.status] || STATUS_META['A Fazer']).dotClass}"></span>`).join('');
    const hol = holidays[dISO];
    cell.innerHTML = `<span class="mini-num">${d}</span>${hol ? `<span class="mini-hol mini-hol-${hol.tipo === 'facultativo' ? 'facultativo' : 'feriado'}" aria-hidden="true"></span>` : ''}<span class="mini-dots ${items.length > 6 ? 'is-many' : ''}">${dots}</span>`;
    cell.onclick = () => selectCalendarDay(dISO);
    frag.appendChild(cell);
  }
  grid.appendChild(frag);
  renderDayPanel(selectedDayISO, tISO, holidays, editable);
}

function renderDayPanel(dISO, tISO, holidays, editable, desktop = false) {
  const panel = $('calendarDayPanel');
  if (!dISO) { panel.innerHTML = desktop ? `<p class="day-panel-hint"><i class="fa-regular fa-hand-pointer mr-1"></i>Clique em um dia para ver aqui, uma abaixo da outra, todas as demandas dele com as informações completas.</p>` : ''; return; }
  const [y, m, d] = dISO.split('-').map(Number);
  const wd = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'][new Date(y, m - 1, d).getDay()];
  const items = state.pautas.filter(p => p.data === dISO && matchesSearchAndFilter(p)).sort(sortByPriority);
  const hol = holidays[dISO];
  panel.innerHTML = `
    <div class="day-panel-head">
      <div class="min-w-0"><p class="day-panel-title"><span class="day-panel-sel">Dia selecionado</span>${wd}, ${d} de ${MONTH_NAMES[m - 1].toLowerCase()} de ${y}</p>
        ${hol ? `<p class="text-[11px] font-bold ${hol.tipo === 'facultativo' ? 'text-slate-600' : 'text-amber-700'}"><i class="fa-regular ${hol.tipo === 'facultativo' ? 'fa-calendar-minus' : 'fa-calendar-check'} mr-1"></i>${escapeHTML(holidayLabel(hol))}</p>` : ''}
        <p class="text-[11px] text-cohab-medium">${items.length ? `${items.length} demanda(s) neste dia` : 'Nenhuma demanda'}</p></div>
      <div class="flex items-center gap-2 shrink-0">
        ${editable ? `<button type="button" onclick="openPautaModal(null, '${dISO}')" class="btn-primary h-8 px-3 text-xs"><i class="fa-solid fa-plus text-[10px]"></i> Pauta</button>` : ''}
        ${desktop ? `<button type="button" onclick="selectCalendarDay('${dISO}')" class="h-8 px-3 rounded-xl border border-cohab-border bg-surface hover:bg-cohab-bg text-xs font-bold inline-flex items-center gap-1.5" aria-label="Fechar a lista do dia"><i class="fa-solid fa-xmark text-[10px]"></i> Fechar lista</button>` : ''}
      </div>
    </div>
    <div class="day-panel-list p-3" data-day-stack>${items.length ? '' : `<p class="text-xs text-cohab-medium text-center py-3">${dISO === tISO ? 'Nada marcado para hoje.' : 'Nada marcado neste dia.'}</p>`}</div>`;
  const stack = panel.querySelector('[data-day-stack]');
  items.forEach(p => stack.appendChild(buildCalendarCard(p, false, editable, 'wide')));
}

// Agenda do celular: lista contínua de meses, com "carregar anterior/próximo"
// e carregamento automático ao chegar no fim da lista (rolagem infinita).
const monthOffset = (y, m, delta) => { const d = new Date(y, m + delta, 1); return [d.getFullYear(), d.getMonth()]; };

function renderAgendaMonth(y, m, tISO, editable) {
  const wd = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
  const holidays = getHolidaysForYear(y);
  const daysInMonth = new Date(y, m + 1, 0).getDate();
  const section = document.createElement('section');
  section.dataset.agendaMonth = `${y}-${m}`;
  section.innerHTML = `<h3 class="agenda-month-title">${MONTH_NAMES[m]} <span>${y}</span></h3>`;
  let rows = 0;
  for (let d = 1; d <= daysInMonth; d++) {
    const iso = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const items = state.pautas.filter(p => p.data === iso && matchesSearchAndFilter(p)).sort(sortByPriority);
    const isToday = iso === tISO;
    if (!items.length && !isToday && !holidays[iso]) continue;
    rows++;
    const isPast = iso < tISO;
    const row = document.createElement('div');
    if (isToday) row.id = 'agendaToday';
    row.className = `flex gap-3 px-3 py-3 border-b border-cohab-border ${isToday ? 'bg-cohab-terracottaLight/50' : isPast ? 'bg-cohab-past' : 'bg-surface'}`;
    const dow = new Date(y, m, d).getDay();
    row.innerHTML = `
      <div class="w-12 shrink-0 text-center">
        <div class="text-[10px] font-extrabold uppercase ${isToday ? 'text-cohab-terracotta' : 'text-cohab-medium'}">${wd[dow]}</div>
        <div class="text-lg font-extrabold leading-tight ${isToday ? 'text-cohab-terracotta' : 'text-cohab-graphiteDark'}">${d}</div>
        ${editable ? `<button type="button" onclick="openPautaModal(null, '${iso}')" title="Adicionar pauta" class="mt-1 w-7 h-7 rounded-lg border border-cohab-border bg-surface text-cohab-medium"><i class="fa-solid fa-plus text-[10px]"></i></button>` : ''}
      </div>
      <div class="flex-1 min-w-0 space-y-2" data-agenda-stack></div>`;
    const stack = row.querySelector('[data-agenda-stack]');
    if (holidays[iso]) stack.insertAdjacentHTML('beforeend', holidayBadge(holidays[iso], 'hol-badge-lg'));
    items.forEach(p => stack.appendChild(buildCalendarCard(p, false, editable, 'full')));
    section.appendChild(row);
  }
  if (!rows && editable) {
    // mês sem datas marcadas: atalho discreto para criar a primeira pauta
    const iso = `${y}-${String(m + 1).padStart(2, '0')}-01`;
    section.insertAdjacentHTML('beforeend', `<button type="button" onclick="openPautaModal(null, '${iso}')" class="agenda-empty-add"><i class="fa-solid fa-plus text-[10px]"></i> Adicionar pauta em ${MONTH_NAMES[m].toLowerCase()}</button>`);
  }
  return section;
}

function agendaLoadButton(dir) {
  const [y, m] = dir < 0 ? monthOffset(currentYear, currentMonth, -agendaRange.before - 1) : monthOffset(currentYear, currentMonth, agendaRange.after + 1);
  const atLimit = (dir < 0 ? agendaRange.before : agendaRange.after) >= AGENDA_MAX_MONTHS;
  if (atLimit) return '';
  return `<button type="button" data-agenda-load="${dir}" onclick="loadAgendaMonth(${dir})" class="agenda-load-btn">
    <i class="fa-solid ${dir < 0 ? 'fa-chevron-up' : 'fa-chevron-down'} text-[10px]"></i>
    ${dir < 0 ? 'Carregar mês anterior' : 'Carregar próximo mês'} <span>(${MONTH_NAMES[m].toLowerCase()} ${y})</span></button>`;
}

let agendaLastAutoY = 0; // só carrega sozinho de novo depois que a pessoa rolar mais
function renderAgenda(grid, tISO, editable) {
  grid.innerHTML = agendaLoadButton(-1);
  for (let off = -agendaRange.before; off <= agendaRange.after; off++) {
    const [y, m] = monthOffset(currentYear, currentMonth, off);
    grid.appendChild(renderAgendaMonth(y, m, tISO, editable));
  }
  grid.insertAdjacentHTML('beforeend', agendaLoadButton(1));
}

// Rolagem infinita para baixo: perto do fim da lista, carrega o próximo mês sozinho
// (um mês por vez, só quando a pessoa continua rolando).
let agendaScrollTick = false;
window.addEventListener('scroll', () => {
  if (agendaScrollTick) return;
  agendaScrollTick = true;
  requestAnimationFrame(() => {
    agendaScrollTick = false;
    const btn = document.querySelector('#calendarGrid [data-agenda-load="1"]');
    if (!btn || btn.offsetParent === null) return;
    if (btn.getBoundingClientRect().top > window.innerHeight + 120) return;
    if (window.scrollY <= 0 || window.scrollY < agendaLastAutoY + 60) return;
    agendaLastAutoY = window.scrollY;
    loadAgendaMonth(1);
  });
}, { passive: true });

function loadAgendaMonth(dir) {
  const grid = $('calendarGrid');
  if (!grid) return;
  if (dir < 0) {
    if (agendaRange.before >= AGENDA_MAX_MONTHS) return;
    // mantém a posição de leitura ao inserir conteúdo acima
    const anchor = grid.querySelector('[data-agenda-month]');
    const topBefore = anchor ? anchor.getBoundingClientRect().top : 0;
    agendaRange.before++;
    renderCalendar();
    const sameAnchor = anchor && grid.querySelector(`[data-agenda-month="${anchor.dataset.agendaMonth}"]`);
    if (sameAnchor) window.scrollBy(0, sameAnchor.getBoundingClientRect().top - topBefore);
  } else {
    if (agendaRange.after >= AGENDA_MAX_MONTHS) return;
    agendaRange.after++;
    renderCalendar();
  }
}

// mode: 'grid' (cartão compacto de altura fixa, título em uma linha) | 'full' (lista do dia, título completo)
function buildCalendarCard(pauta, isPastDay, editable, mode = 'full') {
  const statusInfo = STATUS_META[pauta.status] || STATUS_META['A Fazer'];
  const isPublished = pauta.status === 'Publicado';
  const assignees = normalizeAssignees(pauta.responsavel);
  const compact = mode === 'grid';
  const cellMode = mode === 'cell';   // primeira pauta na grade: caixa completa, como na versão anterior
  const wide = mode === 'wide';       // lista abaixo do calendário: largura total, todas as informações

  const card = document.createElement('div');
  card.setAttribute('data-pauta-card', pauta.id);
  card.tabIndex = 0;
  if (compact) { card.setAttribute('data-tip', pauta.titulo); card.setAttribute('aria-label', `${pauta.titulo}, ${pauta.status}`); }
  card.onclick = (e) => { if (!e.target.closest('[data-dropdown-root]')) openPautaModal(pauta.id); };
  card.onkeydown = (e) => { if (e.key === 'Enter') openPautaModal(pauta.id); };
  card.className = `${compact ? 'cal-card' : cellMode ? 'cal-full-card w-full p-1.5 xl:p-2' : wide ? 'day-wide-card w-full' : 'w-full p-2.5'} rounded-lg border border-l-4 ${statusInfo.borderClass} shadow-2xs transition cursor-pointer min-w-0 focus:outline-none focus:ring-2 focus:ring-cohab-terracotta/40 ${
    isPastDay ? 'bg-cohab-pastCard border-cohab-border hover:bg-surface' : 'bg-surface border-cohab-border hover:shadow-sm'}`;

  const statusOptionsHTML = Object.keys(STATUS_META).map(st => `
    <button type="button" onclick="event.stopPropagation(); quickChangeStatus('${pauta.id}', '${st}')"
      class="w-full px-2.5 py-1.5 text-left text-[10.5px] whitespace-nowrap ${pauta.status === st ? 'font-extrabold bg-cohab-bg' : 'font-semibold'} text-cohab-graphite hover:bg-cohab-bg flex items-center gap-2 leading-none">
      <span class="w-2 h-2 rounded-full ${STATUS_META[st].dotClass} shrink-0"></span><span>${st}</span>
    </button>`).join('');

  const primaryInitials = assignees.length ? getPersonInitials(assignees[0]) : '—';
  const extra = assignees.length > 1 ? ` +${assignees.length - 1}` : '';
  const assigneeTitle = assignees.length ? `Responsáveis: ${assignees.join(', ')}` : 'Sem designação';
  const canais = CanaisCohab.normalizar(pauta.canais);

  const statusControl = editable ? `
    <div class="relative flex items-center min-w-0 ${compact ? 'cal-card-status' : cellMode ? 'cal-full-status' : 'min-w-[5.75rem]'}" data-dropdown-root>
      <button type="button" onclick="toggleCustomDropdown('statusMenu-${pauta.id}-${mode}', event)" aria-label="Status: ${escapeHTML(pauta.status)}. Alterar"
        class="w-full ${compact ? 'h-5' : 'h-6'} inline-flex items-center justify-between gap-1 text-[9px] xl:text-[9.5px] font-bold rounded-md px-1.5 border ${statusInfo.badgeClass} hover:border-cohab-graphite/40 transition min-w-0">
        <span class="truncate leading-none">${escapeHTML(pauta.status)}</span>
        <i class="fa-solid fa-chevron-down text-[6.5px] text-cohab-medium shrink-0"></i>
      </button>
      <div id="statusMenu-${pauta.id}-${mode}" data-dropdown-menu class="hidden absolute left-0 bottom-full mb-1 w-32 bg-surface border border-cohab-border rounded-lg shadow-lg py-1 z-30">${statusOptionsHTML}</div>
    </div>` : `
    <span class="${compact ? 'cal-card-status h-5' : cellMode ? 'cal-full-status h-5' : 'h-6'} inline-flex items-center text-[9px] xl:text-[9.5px] font-bold rounded-md px-1.5 border ${statusInfo.badgeClass} truncate">${escapeHTML(pauta.status)}</span>`;

  // Fim da linha de baixo: responsáveis e prioridade em "ladrilhos" do mesmo tamanho,
  // alinhados à mesma borda direita dos ícones de destino
  const tile = compact ? 'card-tile card-tile-sm' : 'card-tile';
  const endIcons = `
      <span data-tip="${escapeHTML(assigneeTitle)}" class="${tile} card-tile-resp">${escapeHTML(primaryInitials)}${extra ? `<span class="card-tile-mais">${extra.trim()}</span>` : ''}</span>
      ${isPublished ? `<span data-tip="Conteúdo publicado" class="${tile} text-emerald-600"><i class="fa-solid fa-check text-[8px]"></i></span>` : `<span class="${tile} card-tile-prio">${priorityIcon(prioOf(pauta))}</span>`}`;

  if (cellMode) {
    card.innerHTML = `
    <p class="cal-full-title ${isPastDay ? 'text-cohab-graphite' : 'text-cohab-graphiteDark'} ${isPublished ? 'line-through text-cohab-medium' : ''}" data-tip="${escapeHTML(pauta.titulo)}">${hotIcon(pauta.tipo).replace(/ data-tip="[^"]*"/, '')}${escapeHTML(pauta.titulo)}</p>
    <p class="cal-full-line font-semibold"><i class="fa-solid fa-tag text-[8px] text-cohab-graphite/70 shrink-0"></i><span class="truncate">${escapeHTML(pauta.editoria || 'Sem editoria')}</span></p>
    <p class="cal-full-line">${pauta.formato ? `<i class="fa-solid fa-clapperboard text-[8px] text-cohab-graphite/70 shrink-0"></i><span class="truncate">${escapeHTML(pauta.formato)}</span>` : '<span class="truncate opacity-70">Sem formato</span>'}${canais.length ? `<span class="card-canais">${canais.slice(0, 3).map(id => CanaisCohab.icone(id)).join('')}${canais.length > 3 ? `<span class="card-canais-mais">+${canais.length - 3}</span>` : ''}</span>` : ''}</p>
    <div class="cal-full-foot card-foot">
      ${statusControl}
      ${endIcons}
    </div>`;
    return card;
  }
  if (wide) {
    const dias = diasAte(pauta.data);
    const fmts = pauta.formatos || {};
    const temMapa = Object.keys(fmts).length > 0; // demandas antigas guardavam um formato só
    const campo = (rotulo, valor, icone) => `<div class="dw-field"><p class="dw-label">${rotulo}</p><p class="dw-value">${icone ? `<i class="${icone}"></i>` : ''}<span>${valor}</span></p></div>`;
    card.innerHTML = `
    <div class="dw-head">
      <div class="min-w-0">
        <p class="dw-title ${isPublished ? 'line-through text-cohab-medium' : ''}">${hotIcon(pauta.tipo)}${escapeHTML(pauta.titulo)}</p>
      </div>
      <div class="dw-actions">
        ${statusControl}
        ${isPublished ? `<span class="h-6 px-2 inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 text-emerald-700 text-[11px] font-bold"><i class="fa-solid fa-check text-[9px]"></i>Publicado</span>` : priorityTag(prioOf(pauta), 'md')}
      </div>
    </div>
    <div class="dw-grid">
      ${campo('Data prevista', `${formatDateBR(pauta.data)}${!isPublished ? ` <span class="dw-prazo ${dias < 0 ? 'is-late' : dias <= 1 ? 'is-soon' : ''}">${prazoTexto(pauta.data)}</span>` : ''}`, 'fa-regular fa-calendar')}
      ${campo('Classificação', pauta.tipo === 'QUENTE' ? 'Pauta quente' : 'Pauta fria', pauta.tipo === 'QUENTE' ? 'fa-solid fa-fire hot-icon' : 'fa-regular fa-snowflake cold-icon')}
      ${campo('Editoria', escapeHTML(pauta.editoria || 'Sem editoria'), 'fa-solid fa-tag')}
      ${campo('Responsáveis', assignees.length ? escapeHTML(assignees.join(', ')) : 'Sem designação', 'fa-regular fa-user')}
    </div>
    ${canais.length || pauta.formato ? `
    <div class="dw-section">
      <p class="dw-label">Destinos e formatos</p>
      <div class="dw-canais">
        ${canais.map(id => { const c = CanaisCohab.info(id); const l = fmts[id] || []; return `
          <div class="dw-canal" style="--canal:${c.cor}">
            <span class="dw-canal-nome"><i class="${c.icone}" aria-hidden="true"></i>${escapeHTML(c.nome)}</span>
            ${l.length ? `<span class="dw-canal-fmts">${l.map(f => `<span>${escapeHTML(f)}</span>`).join('')}</span>` : temMapa ? '<span class="dw-canal-vazio">sem formato</span>' : ''}
          </div>`; }).join('')}
        ${!temMapa && pauta.formato ? `<div class="dw-canal" style="--canal:#6B7280"><span class="dw-canal-nome"><i class="fa-solid fa-clapperboard"></i>Formato</span><span class="dw-canal-fmts"><span>${escapeHTML(pauta.formato)}</span></span></div>` : ''}
      </div>
    </div>` : ''}
    ${pauta.descricao ? `
    <div class="dw-section">
      <p class="dw-label">Briefing e roteiro</p>
      <p class="dw-brief">${escapeHTML(pauta.descricao)}</p>
    </div>` : ''}`;
    return card;
  }
  if (compact) {
    card.innerHTML = `
      <p class="cal-card-title ${isPastDay ? 'text-cohab-graphite' : 'text-cohab-graphiteDark'} ${isPublished ? 'line-through text-cohab-medium' : ''}">${hotIcon(pauta.tipo).replace(/ data-tip="[^"]*"/, '')}${escapeHTML(pauta.titulo)}</p>
      <div class="cal-card-foot card-foot ${canais.length ? 'tem-canais' : ''}">
        ${statusControl}
        ${canais.length ? `<span class="cal-card-canais">${canais.slice(0, 2).map(id => CanaisCohab.icone(id)).join('')}${canais.length > 2 ? `<span class="card-canais-mais">+${canais.length - 2}</span>` : ''}</span>` : ''}
        ${endIcons}
      </div>`;
    return card;
  }
  card.innerHTML = `
    <p class="text-[12px] font-bold leading-snug break-words ${isPastDay ? 'text-cohab-graphite' : 'text-cohab-graphiteDark'} ${isPublished ? 'line-through text-cohab-medium' : ''}">${hotIcon(pauta.tipo)}${escapeHTML(pauta.titulo)}</p>
    <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-cohab-medium">
      ${pauta.editoria ? `<span class="inline-flex items-center gap-1"><i class="fa-solid fa-tag text-[8px] text-cohab-graphite/70"></i>${escapeHTML(pauta.editoria)}</span>` : ''}
      ${pauta.formato ? `<span class="inline-flex items-center gap-1"><i class="fa-solid fa-clapperboard text-[8px] text-cohab-graphite/70"></i>${escapeHTML(pauta.formato)}</span>` : ''}
      ${canais.length ? `<span class="inline-flex flex-wrap items-center gap-1">${canais.map(id => CanaisCohab.selo(id)).join('')}</span>` : ''}
    </div>
    <div class="mt-2 pt-2 border-t border-cohab-border/70 card-foot">
      ${statusControl}
      ${endIcons}
    </div>`;
  return card;
}

// =============================================================================
// PRIORIDADES
// =============================================================================
function orderedActive() {
  return state.pautas
    .filter(p => p.status !== 'Publicado')
    .sort((a, b) => prioWeight(b) - prioWeight(a) || a.data.localeCompare(b.data) || (a.prioridade || 999) - (b.prioridade || 999));
}

function setHierarchyFilter(f) { state.hierarchyFilter = f; renderHierarchy(); }
function setPrioFilter(k) { state.prioFilter = k; renderHierarchy(); }

// v3.5.5 · descrições com mais de duas linhas ganham um degradê suave no fim
function marcarTextosLongos(raiz = document) {
  raiz.querySelectorAll('.texto-2l').forEach(el => el.classList.toggle('is-cortado', el.scrollHeight > el.clientHeight + 1));
}
let _textosLongosTimer = null;
window.addEventListener('resize', () => { clearTimeout(_textosLongosTimer); _textosLongosTimer = setTimeout(() => marcarTextosLongos(), 120); });

function renderHierarchy() {
  const list = $('hierarchyList');
  if (!list) return;
  const allActive = orderedActive().filter(matchesSearchAndFilter);
  $('hierarchyStatusFilter').innerHTML = ['ALL', 'A Fazer', 'Produzindo', 'Aprovado'].map(f => `
    <button type="button" onclick="setHierarchyFilter('${f}')" class="px-3 py-1.5 rounded-lg text-xs font-bold border transition ${state.hierarchyFilter === f ? 'is-selected bg-cohab-ink text-white border-cohab-graphite' : 'bg-surface text-cohab-graphite border-cohab-border hover:bg-cohab-bg'}">
      ${f !== 'ALL' ? `<span class="status-dot inline-block w-2 h-2 rounded-full ${STATUS_META[f].dotClass} mr-1"></span>` : ''}${f === 'ALL' ? 'Todas' : f}
    </button>`).join('');

  const pf = state.prioFilter && PRIORITY_META[state.prioFilter] ? state.prioFilter : 'ALL';
  $('hierarchyPrioFilter').innerHTML = ['ALL', ...[...PRIORITY_KEYS].reverse()].map(k => `
    <button type="button" onclick="setPrioFilter('${k}')" class="prio-filtro ${pf === k ? 'is-on' : ''}" ${k !== 'ALL' ? `style="${prioEstilo(k)}"` : ''} aria-pressed="${pf === k}">
      ${k === 'ALL' ? '<i class="fa-solid fa-layer-group text-[10px]"></i>Todas as prioridades' : `${priorityIcon(k).replace(/ data-tip="[^"]*"/, '')}${escapeHTML(PRIORITY_META[k].label)}`}
    </button>`).join('');
  if ($('prioResumo')) $('prioResumo').textContent = `Conteúdos em andamento, da maior para a menor prioridade. ${criteriosTexto()} Ao marcar como Publicado, vão para Realizados.`;
  const activePautas = allActive
    .filter(p => state.hierarchyFilter === 'ALL' || p.status === state.hierarchyFilter)
    .filter(p => pf === 'ALL' || prioOf(p) === pf);
  const editable = can.edit();
  list.innerHTML = '';

  if (activePautas.length === 0) {
    list.innerHTML = emptyState('fa-layer-group', 'Nenhuma demanda ativa encontrada.', editable ? 'Crie uma nova pauta para começar.' : '');
    return;
  }

  const tISO = todayISO();
  activePautas.forEach((pauta) => {
    const statusInfo = STATUS_META[pauta.status] || STATUS_META['A Fazer'];
    const assigneesLabel = formatAssigneesFull(pauta.responsavel);
    const overdue = pauta.data < tISO;
    const row = document.createElement('div');
    row.setAttribute('data-pauta-card', pauta.id);
    row.className = `rounded-2xl border border-cohab-border border-l-4 ${statusInfo.borderClass} bg-surface p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shadow-2xs`;
    const canaisH = CanaisCohab.normalizar(pauta.canais);
    row.innerHTML = `
      <div class="min-w-0 flex-1">
        <h4 class="font-extrabold text-sm text-cohab-graphiteDark break-words min-w-0">${hotIcon(pauta.tipo)}${escapeHTML(pauta.titulo)}</h4>
        <div class="hrow-meta">
          <span class="hrow-item ${overdue ? 'is-late' : ''}"><i class="fa-regular fa-calendar"></i>${formatDateBR(pauta.data)}</span>
          <span class="hrow-item"><i class="fa-solid fa-tag"></i>${escapeHTML(pauta.editoria || 'Sem editoria')}</span>
          ${pauta.formato ? `<span class="hrow-item min-w-0"><i class="fa-solid fa-clapperboard"></i><span class="truncate">${escapeHTML(pauta.formato)}</span></span>` : ''}
          ${canaisH.length ? `<span class="hrow-item hrow-canais">${canaisH.map(id => CanaisCohab.icone(id)).join('')}</span>` : ''}
          <span class="hrow-item"><i class="fa-solid fa-users"></i>${assigneesLabel ? escapeHTML(assigneesLabel) : 'Sem designação'}</span>
        </div>
        ${pauta.descricao ? `<p class="mt-2 text-xs text-cohab-medium leading-relaxed texto-2l" title="${escapeHTML(pauta.descricao)}">${escapeHTML(pauta.descricao)}</p>` : ''}
      </div>
      <div class="hrow-actions">
        ${editable ? `
        <div class="relative flex items-center" data-dropdown-root>
          <button type="button" onclick="toggleCustomDropdown('prioStatusMenu-${pauta.id}', event)" class="h-8 inline-flex items-center gap-2 rounded-xl px-3 border ${statusInfo.badgeClass} text-xs font-bold whitespace-nowrap hover:border-cohab-graphite/40 transition">
            <span class="w-2.5 h-2.5 rounded-full ${statusInfo.dotClass}"></span><span>${escapeHTML(pauta.status)}</span><i class="fa-solid fa-chevron-down text-[9px] text-cohab-medium"></i>
          </button>
          <div id="prioStatusMenu-${pauta.id}" data-dropdown-menu class="hidden absolute right-0 top-full mt-1 w-36 bg-surface border border-cohab-border rounded-xl shadow-lg py-1 z-30">
            ${Object.keys(STATUS_META).map(st => `<button type="button" onclick="quickChangeStatus('${pauta.id}', '${st}')" class="w-full px-3 py-1.5 text-left text-xs whitespace-nowrap ${pauta.status === st ? 'font-extrabold bg-cohab-bg' : 'font-semibold'} text-cohab-graphite hover:bg-cohab-bg flex items-center gap-2"><span class="w-2.5 h-2.5 rounded-full ${STATUS_META[st].dotClass}"></span>${st}</button>`).join('')}
          </div>
        </div>` : `<span class="h-8 inline-flex items-center gap-2 rounded-xl px-3 border ${statusInfo.badgeClass} text-xs font-bold"><span class="w-2.5 h-2.5 rounded-full ${statusInfo.dotClass}"></span>${escapeHTML(pauta.status)}</span>`}
        <span class="inline-flex items-center gap-1.5">${priorityTag(prioOf(pauta), 'md')}<span class="text-[11px] font-semibold ${overdue ? 'text-red-700' : 'text-cohab-medium'}">${prazoTexto(pauta.data)}</span></span>
        <button type="button" onclick="openPautaModal('${pauta.id}')" class="h-8 px-3 rounded-xl bg-cohab-bg hover:bg-cohab-border/70 text-cohab-graphite text-xs font-bold border border-cohab-border transition inline-flex items-center gap-1.5">
          <i class="fa-solid ${editable ? 'fa-pen' : 'fa-eye'}"></i> ${editable ? 'Editar' : 'Ver'}
        </button>
      </div>`;
    list.appendChild(row);
  });
  marcarTextosLongos(list);
}

async function quickChangeStatus(pautaId, newStatus) {
  closeAllDropdowns();
  if (!can.edit()) return;
  const pauta = state.pautas.find(p => p.id === pautaId);
  if (!pauta || pauta.status === newStatus) return;
  const old = pauta.status;
  pauta.status = newStatus; // otimista
  renderAll();
  const res = await dbRun(sb.from('pautas').update({ status: newStatus }).eq('id', pautaId).select('id'));
  if (!res.ok || !res.data?.length) {
    pauta.status = old;
    if (res.ok) showToast('Você não tem permissão para alterar esta pauta.', 'error');
    renderAll();
    return;
  }
  if (newStatus === 'Publicado') showToast(`"${pauta.titulo}" publicada! Movida para Realizados.`);
  scheduleReload();
}

// =============================================================================
// REALIZADOS
// =============================================================================
function emptyState(icon, title, subtitle = '') {
  return `<div class="p-10 text-center">
    <div class="w-12 h-12 rounded-2xl bg-cohab-bg border border-cohab-border flex items-center justify-center mx-auto mb-3 text-cohab-medium"><i class="fa-solid ${icon}"></i></div>
    <p class="text-sm font-bold text-cohab-graphite">${escapeHTML(title)}</p>
    ${subtitle ? `<p class="text-xs text-cohab-medium mt-1">${escapeHTML(subtitle)}</p>` : ''}
  </div>`;
}

function renderCompleted() {
  const list = $('completedList');
  list.innerHTML = '';
  const published = state.pautas.filter(p => p.status === 'Publicado' && matchesSearchAndFilter(p)).sort((a, b) => b.data.localeCompare(a.data));
  if (!published.length) { list.innerHTML = emptyState('fa-circle-check', 'Nenhum conteúdo publicado encontrado.'); return; }

  let lastMonth = '';
  published.forEach(pauta => {
    const mk = pauta.data.slice(0, 7);
    if (mk !== lastMonth) {
      lastMonth = mk;
      const [y, m] = mk.split('-');
      list.insertAdjacentHTML('beforeend', `<div class="px-4 py-2 bg-cohab-bg text-[11px] font-extrabold uppercase tracking-wider text-cohab-graphite">${MONTH_NAMES[parseInt(m, 10) - 1]} ${y}</div>`);
    }
    const item = document.createElement('div');
    item.setAttribute('data-pauta-card', pauta.id);
    item.className = 'p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-cohab-bg/40 transition';
    item.innerHTML = `
      <div class="flex items-start sm:items-center gap-3 min-w-0">
        <span class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-extrabold shrink-0">${formatDateBR(pauta.data)}</span>
        <div class="min-w-0">
          <h4 class="text-sm font-bold text-cohab-graphiteDark truncate">${escapeHTML(pauta.titulo)}</h4>
          <div class="mt-0.5 flex flex-wrap items-center gap-3 text-xs text-cohab-medium">
            ${pauta.editoria ? `<span><i class="fa-solid fa-tag text-cohab-graphite/70 mr-1"></i>${escapeHTML(pauta.editoria)}</span>` : ''}
            ${pauta.formato ? `<span><i class="fa-solid fa-clapperboard text-cohab-graphite/70 mr-1"></i>${escapeHTML(pauta.formato)}</span>` : ''}
            ${pauta.responsavel.length ? `<span><i class="fa-solid fa-users text-cohab-graphite/70 mr-1"></i>${escapeHTML(pauta.responsavel.join(', '))}</span>` : ''}
            ${canaisInline(pauta.canais)}
          </div>
        </div>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-cohab-border bg-surface text-xs font-bold"><span class="w-2 h-2 rounded-full bg-emerald-500"></span>Publicado</span>
        <button type="button" onclick="openPautaModal('${pauta.id}')" class="px-3 py-1 rounded-lg bg-cohab-bg hover:bg-cohab-border/70 text-cohab-graphite text-xs font-bold border border-cohab-border transition">${can.edit() ? 'Editar' : 'Ver'}</button>
      </div>`;
    list.appendChild(item);
  });
}

// =============================================================================
// SUGESTÕES
// =============================================================================
function renderSuggestions() {
  window.AscomInbox?.renderShell?.();
  const container = $('suggestionsList');
  container.innerHTML = '';
  const q = stripAccents(($('searchInput').value || '').trim().toLowerCase());
  const items = state.suggestions.filter(s => !q || q.split(/\s+/).every(t => stripAccents(`${s.titulo} ${s.descricao || ''} ${s.editoria} ${s.formato || ''} ${s.autor_nome || ''}`.toLowerCase()).includes(t)));
  if (!items.length) {
    container.innerHTML = `<div class="col-span-full bg-cohab-bg/50 rounded-2xl border border-dashed border-cohab-border">${emptyState('fa-lightbulb', 'Nenhuma sugestão cadastrada.', can.edit() ? 'Use o formulário acima para registrar ideias.' : '')}</div>`;
    return;
  }
  const editable = can.edit();
  items.forEach(sug => {
    const card = document.createElement('div');
    card.className = 'rounded-2xl border border-cohab-border bg-surface p-4 flex flex-col justify-between gap-3 shadow-2xs hover:shadow-sm transition';
    card.innerHTML = `
      <div>
        <div class="flex items-start justify-between gap-2">
          <h4 class="text-sm font-extrabold text-cohab-graphiteDark break-words min-w-0">${hotIcon(sug.tipo)}${escapeHTML(sug.titulo)}</h4>
        </div>
        <div class="mt-1.5 flex flex-wrap items-center gap-3 text-xs text-cohab-medium">
          ${sug.editoria ? `<span><i class="fa-solid fa-tag text-cohab-graphite/70 mr-1"></i>${escapeHTML(sug.editoria)}</span>` : ''}
          ${sug.formato ? `<span><i class="fa-solid fa-clapperboard text-cohab-graphite/70 mr-1"></i>${escapeHTML(sug.formato)}</span>` : ''}
          ${canaisInline(sug.canais)}
          ${sug.origem_pauta_id ? '<span class="text-[11px] font-semibold"><i class="fa-regular fa-calendar-xmark mr-1"></i>veio do calendário</span>' : sug.origem_resposta_id ? '<span class="text-[11px] font-semibold"><i class="fa-solid fa-inbox mr-1"></i>veio de um formulário</span>' : ''}
        </div>
        ${sug.descricao ? `<p class="mt-2 text-xs text-cohab-medium leading-relaxed texto-2l" title="${escapeHTML(sug.descricao)}">${escapeHTML(sug.descricao)}</p>` : ''}
      </div>
      <div class="pt-2.5 border-t border-cohab-border flex items-center justify-between gap-2 text-[11px] text-cohab-medium">
        <span class="truncate">Por <strong class="text-cohab-graphite">${escapeHTML(sug.autor_nome || 'Equipe Ascom')}</strong> • ${formatDateBR(String(sug.created_at).slice(0, 10))}</span>
        ${editable ? `<div class="flex items-center gap-1.5 shrink-0">
          <button type="button" onclick="promoteSuggestionToPauta('${sug.id}')" class="px-2.5 py-1 rounded-lg bg-cohab-terracotta hover:bg-cohab-terracottaDark text-white font-bold transition"><i class="fa-regular fa-calendar-plus mr-1"></i>Agendar</button>
          <button type="button" onclick="deleteSuggestion('${sug.id}')" title="Excluir sugestão" class="w-7 h-7 rounded-lg bg-cohab-bg hover:bg-red-50 hover:text-red-600 text-cohab-medium flex items-center justify-center transition"><i class="fa-regular fa-trash-can"></i></button>
        </div>` : ''}
      </div>`;
    container.appendChild(card);
  });
  marcarTextosLongos(container);
}

async function addSuggestion(event) {
  event.preventDefault();
  if (!can.edit()) return;
  const titulo = $('sugTitulo').value.trim();
  if (!titulo) return;
  let editoria = $('sugEditoria').value;
  if (editoria === '__NEW__') {
    editoria = formatSentenceCase($('sugNovaEditoriaInput').value) || 'Serviços';
    await ensureEditoria(editoria);
  }
  const btn = event.submitter;
  setButtonLoading(btn, true, 'Salvando…');
  const res = await dbRun(sb.from('sugestoes').insert({
    titulo,
    tipo: $('sugTipo').value,
    formato: $('sugFormato').value || null,
    editoria: formatSentenceCase(editoria) || 'Serviços',
    descricao: $('sugDescricao').value.trim() || null
  }), 'Sugestão adicionada!');
  setButtonLoading(btn, false);
  if (!res.ok) return;
  $('sugTitulo').value = ''; $('sugFormato').value = ''; $('sugDescricao').value = '';
  $('sugEditoria').value = 'Serviços';
  $('sugNovaEditoriaWrapper').classList.add('hidden');
  await loadAll();
}

function promoteSuggestionToPauta(sugId) {
  const sug = state.suggestions.find(s => s.id === sugId);
  if (!sug) return;
  openPautaModal(null, null);
  $('modalTitle').textContent = 'Agendar Sugestão como Pauta';
  $('modalSubtitle').textContent = 'A sugestão sairá do banco de ideias ao salvar a pauta';
  $('fromSuggestionId').value = sug.id;
  $('pautaTitulo').value = sug.titulo;
  setFormatoSelectValue('pautaFormato', sug.formato || '');
  renderEditoriaOptions(sug.editoria || 'Serviços');
  $('pautaDescricao').value = sug.descricao || '';
  renderCanaisChoices(Array.isArray(sug.canais) ? sug.canais : []);
  renderFormatosChoices(sug.formatos || {});
  collapseCatBox(catBoxCompleta());
  requestAnimationFrame(() => autoGrow($('pautaDescricao')));
  const radio = document.querySelector(`input[name="pautaTipo"][value="${sug.tipo}"]`);
  if (radio) radio.checked = true;
  setTimeout(() => $('pautaData').focus(), 80);
}

function deleteSuggestion(sugId) {
  const sug = state.suggestions.find(s => s.id === sugId);
  if (!sug) return;
  openConfirmModal('Excluir Sugestão', `Deseja remover a sugestão "${sug.titulo}"?`, async () => {
    const res = await dbRun(sb.from('sugestoes').delete().eq('id', sugId), 'Sugestão removida.');
    if (res.ok) await loadAll();
  }, 'Excluir');
}

// =============================================================================
// EDITORIAS / FORMATO
// =============================================================================
function renderEditoriaOptions(selectedVal = 'Serviços') {
  const normalized = formatSentenceCase(selectedVal) || 'Serviços';
  const list = [...state.editorias];
  if (normalized !== '__new__' && !list.some(e => e.toLowerCase() === normalized.toLowerCase())) list.push(normalized);
  ['pautaEditoria', 'sugEditoria'].forEach(selectId => {
    const el = $(selectId);
    if (!el) return;
    const keep = selectId === 'pautaEditoria' ? normalized : (el.value && el.value !== '__NEW__' ? el.value : 'Serviços');
    el.innerHTML = list.map(ed => `<option value="${escapeHTML(ed)}">${escapeHTML(ed)}</option>`).join('') +
      (can.edit() ? `<option value="__NEW__">+ Nova editoria...</option>` : '');
    const match = list.find(e => e.toLowerCase() === String(keep).toLowerCase());
    el.value = match || 'Serviços';
  });
}

function handleEditoriaSelectChange(selectId, wrapperId, inputId) {
  const isNew = $(selectId).value === '__NEW__';
  $(wrapperId).classList.toggle('hidden', !isNew);
  if (isNew) { $(inputId).value = ''; $(inputId).focus(); }
}

async function ensureEditoria(nome) {
  if (state.editorias.some(e => e.toLowerCase() === nome.toLowerCase())) return;
  state.editorias.push(nome);
  const { error } = await sb.from('editorias').insert({ nome });
  if (error && error.code !== '23505') showToast(translateError(error), 'error');
}

async function confirmNewEditoria(selectId, wrapperId, inputId) {
  const formatted = formatSentenceCase($(inputId).value);
  if (!formatted) { showToast('Digite o nome da nova editoria.', 'error'); return; }
  await ensureEditoria(formatted);
  const other = selectId === 'pautaEditoria' ? 'sugEditoria' : 'pautaEditoria';
  const otherVal = $(other).value;
  renderEditoriaOptions(selectId === 'pautaEditoria' ? formatted : $('pautaEditoria').value);
  $(selectId).value = formatted;
  if (otherVal && otherVal !== '__NEW__') $(other).value = otherVal;
  $(wrapperId).classList.add('hidden');
  showToast(`Editoria "${formatted}" adicionada!`);
}

function setFormatoSelectValue(selectId, value) {
  const sel = $(selectId);
  if (sel.tagName !== 'SELECT') { sel.value = value || ''; return; } // formulário da pauta: formatos por destino
  if (value && ![...sel.options].some(o => o.value === value)) {
    const opt = document.createElement('option');
    opt.value = value; opt.textContent = value;
    sel.appendChild(opt);
  }
  sel.value = value || '';
}

// =============================================================================
// LOG
// =============================================================================
const LOG_ICONS = {
  'CRIAÇÃO': 'fa-plus', 'EDIÇÃO': 'fa-pen', 'EXCLUSÃO': 'fa-trash-can', 'RESTAURAÇÃO': 'fa-trash-arrow-up', 'STATUS': 'fa-arrows-rotate',
  'HIERARQUIA': 'fa-layer-group', 'SUGESTÃO': 'fa-lightbulb', 'NOTA': 'fa-pen-clip', 'USUÁRIO': 'fa-user-shield', 'ACESSO': 'fa-right-to-bracket'
};

let logView = 'historico';
const LOG_VIEW_INFO = {
  historico: 'Registro automático e imutável gerado pelo servidor.',
  lixeira: 'Pautas excluídas ficam na lixeira e podem ser restauradas por quem as criou.',
  sugestoes: 'Nomes já usados que aparecem ao digitar na Categorização (Tab completa). Excluir tira só a sugestão; as demandas não mudam.'
};
let trashItems = null;
function setLogView(v) {
  logView = ['lixeira', 'sugestoes'].includes(v) ? v : 'historico';
  renderLogs();
  if (logView === 'lixeira') loadTrash();
  if (logView === 'sugestoes') loadSugCat();
}

// ---------------------------------------------------------------- Sugestões de categorização
// Histórico do preenchimento automático (destinos e formatos digitados pelo "+").
// Excluir tira o nome das sugestões; as demandas já cadastradas não mudam.
let sugCatItens = null;
async function loadSugCat() {
  const [c, f] = await Promise.all([
    sb.from('canais_personalizados').select('id, nome, created_by, created_at, removida_em').order('created_at', { ascending: false }),
    sb.from('formatos_personalizados').select('id, canal, nome, created_by, created_at, removida_em').order('created_at', { ascending: false })
  ]);
  if (c.error || f.error) { showToast(translateError(c.error || f.error), 'error'); sugCatItens = []; }
  else {
    // mantém o preenchimento automático igual ao que está no banco
    CanaisCohab.definirPersonalizados([...c.data].reverse(), [...f.data].reverse());
    sugCatItens = [
      ...c.data.filter(x => !x.removida_em).map(x => ({ tipo: 'destino', ref: x.id, nome: x.nome, canal: x.id, por: x.created_by, em: x.created_at })),
      ...f.data.filter(x => !x.removida_em).map(x => ({ tipo: 'formato', ref: x.id, nome: x.nome, canal: x.canal, por: x.created_by, em: x.created_at }))
    ].sort((a, b) => String(b.em).localeCompare(String(a.em)));
  }
  if (currentTab === 'logs') renderSugCat();
}
function renderSugCat() {
  const box = $('sugCatContainer');
  if (!box || logView !== 'sugestoes') return;
  if (sugCatItens === null) { box.innerHTML = '<p class="p-6 text-center text-xs text-cohab-medium"><i class="fa-solid fa-circle-notch fa-spin mr-1"></i>Carregando…</p>'; return; }
  const filtro = $('sugCatFiltro')?.value || 'todos';
  const lista = sugCatItens.filter(i => filtro === 'todos' || i.tipo === filtro);
  if (!lista.length) { box.innerHTML = emptyState('fa-tag', 'Nenhuma sugestão registrada.', 'Destinos e formatos digitados pelo “+” na Categorização aparecem aqui.'); return; }
  const nomeDe = (id) => state.profiles.find(p => p.id === id)?.nome || '—';
  box.innerHTML = lista.map(i => {
    const c = CanaisCohab.info(i.canal);
    const rot = i.tipo === 'destino' ? 'DESTINO' : 'FORMATO';
    return `
    <div class="p-3 rounded-xl border border-cohab-border bg-cohab-bg/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs" data-key="${i.tipo}:${escapeHTML(i.ref)}">
      <div class="flex items-start sm:items-center gap-2.5 min-w-0">
        <span class="px-2 py-0.5 rounded-md bg-surface border border-cohab-border font-extrabold text-[10px] text-cohab-terracotta shrink-0 inline-flex items-center gap-1"><i class="fa-solid ${i.tipo === 'destino' ? 'fa-tag' : 'fa-shapes'} text-[9px]"></i>${rot}</span>
        <span class="min-w-0">
          <span class="text-cohab-graphiteDark font-bold break-words">${escapeHTML(i.nome)}</span>
          ${i.tipo === 'formato' ? `<span class="sugcat-canal" style="--canal:${c.cor}"><i class="${c.icone}" aria-hidden="true"></i>${escapeHTML(c.nome)}</span>` : ''}
        </span>
      </div>
      <div class="flex items-center gap-3 shrink-0">
        <span class="text-[11px] text-cohab-medium"><strong class="text-cohab-graphite">${escapeHTML(nomeDe(i.por))}</strong> &bull; ${formatDateTimeBR(i.em)}</span>
        ${can.edit() ? `<button type="button" class="sugcat-del" onclick="excluirSugCat('${i.tipo}', '${escapeHTML(i.ref)}')" aria-label="Excluir sugestão ${escapeHTML(i.nome)}" data-tip="Excluir sugestão"><i class="fa-regular fa-trash-can"></i></button>` : ''}
      </div>
    </div>`;
  }).join('');
}
function excluirSugCat(tipo, ref) {
  const i = (sugCatItens || []).find(x => x.tipo === tipo && x.ref === ref);
  if (!i) return;
  const onde = tipo === 'formato' ? ` (formato de ${CanaisCohab.info(i.canal).nome})` : '';
  openConfirmModal('Excluir sugestão', `“${i.nome}”${onde} deixa de aparecer no preenchimento automático. As demandas já cadastradas não mudam.`, async () => {
    const res = await dbRun(sb.rpc('sugestao_excluir', { p_tipo: tipo, p_ref: ref }), 'Sugestão excluída.');
    if (!res.ok) return;
    sugCatItens = sugCatItens.filter(x => x !== i);
    renderSugCat();
    loadSugCat();
    loadAll();
  }, 'Excluir');
}
async function loadTrash() {
  const { data, error } = await sb.rpc('pautas_lixeira');
  if (error) { showToast(translateError(error), 'error'); trashItems = []; }
  else trashItems = data || [];
  if (currentTab === 'logs') renderTrash();
}
function renderTrash() {
  const box = $('trashContainer');
  const n = (trashItems || []).length;
  const badge = $('trashCount'); if (badge) { badge.textContent = String(n); badge.classList.toggle('hidden', !n); }
  if (!box || logView !== 'lixeira') return;
  if (trashItems === null) { box.innerHTML = '<p class="p-6 text-center text-xs text-cohab-medium"><i class="fa-solid fa-circle-notch fa-spin mr-1"></i>Carregando…</p>'; return; }
  if (!n) { box.innerHTML = emptyState('fa-trash-can', 'A lixeira está vazia.', 'Pautas excluídas aparecem aqui e podem ser restauradas por quem as criou.'); return; }
  box.innerHTML = trashItems.map(t => `
    <div class="p-3 rounded-xl border border-cohab-border bg-cohab-bg/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
      <div class="min-w-0">
        <p class="font-extrabold text-sm text-cohab-graphiteDark break-words">${escapeHTML(t.titulo)}</p>
        <p class="mt-0.5 text-cohab-medium flex flex-wrap gap-x-3 gap-y-0.5">
          <span><i class="fa-regular fa-calendar mr-1"></i>${formatDateBR(t.data)}</span>
          <span><i class="fa-regular fa-user mr-1"></i>Dona/dono: <strong class="text-cohab-graphite">${escapeHTML(t.criado_por_nome || '—')}</strong></span>
          <span><i class="fa-regular fa-trash-can mr-1"></i>${t.delete_motivo === 'Movida para Sugestões' ? 'Movida para Sugestões' : 'Excluída'} por ${escapeHTML(t.deleted_by_nome || '—')} em ${formatDateTimeBR(t.deleted_at)}</span>
          ${t.delete_motivo && t.delete_motivo !== 'Movida para Sugestões' ? `<span>Motivo: ${escapeHTML(t.delete_motivo)}</span>` : ''}
        </p>
      </div>
      ${t.pode_restaurar
        ? `<button type="button" onclick="restorePauta('${t.id}', this)" class="btn-dark h-8 px-3 text-xs shrink-0"><i class="fa-solid fa-trash-arrow-up"></i> Restaurar</button>`
        : `<span class="text-[11px] text-cohab-medium shrink-0"><i class="fa-solid fa-lock mr-1"></i>Só ${escapeHTML(t.criado_por_nome || 'quem criou')} pode restaurar</span>`}
    </div>`).join('');
}
async function restorePauta(id, btn) {
  const t = (trashItems || []).find(x => x.id === id);
  setButtonLoading(btn, true, 'Restaurando…');
  const res = await dbRun(sb.rpc('pauta_restaurar', { p_id: id }), 'Pauta restaurada no calendário.');
  setButtonLoading(btn, false);
  if (!res.ok) { loadTrash(); return; }
  trashItems = (trashItems || []).filter(x => x.id !== id);
  await loadAll();
  if (t?.data) { const [y, m] = t.data.split('-').map(Number); currentYear = y; currentMonth = m - 1; }
  renderTrash();
}

function renderLogs() {
  document.querySelectorAll('[data-log-view]').forEach(b => { const on = b.dataset.logView === logView; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
  $('logsContainer').classList.toggle('hidden', logView !== 'historico');
  $('trashContainer').classList.toggle('hidden', logView !== 'lixeira');
  $('sugCatContainer').classList.toggle('hidden', logView !== 'sugestoes');
  $('sugCatFiltro').classList.toggle('hidden', logView !== 'sugestoes');
  $('logFilterAction').classList.toggle('hidden', logView !== 'historico');
  $('manualLogForm')?.classList.toggle('lixeira-hidden', logView !== 'historico');
  $('logViewInfo').textContent = LOG_VIEW_INFO[logView];
  if (logView === 'lixeira') { renderTrash(); return; }
  if (logView === 'sugestoes') { renderSugCat(); return; }
  if (trashItems === null) loadTrash();
  const container = $('logsContainer');
  const filter = $('logFilterAction').value;
  container.innerHTML = '';
  const filtered = filter === 'ALL' ? state.logs : state.logs.filter(l => l.acao === filter);
  if (!filtered.length) { container.innerHTML = emptyState('fa-clock-rotate-left', 'Nenhum registro para este filtro.'); return; }

  let lastDay = '';
  filtered.forEach(item => {
    const day = new Date(item.created_at).toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' });
    if (day !== lastDay) {
      lastDay = day;
      container.insertAdjacentHTML('beforeend', `<p class="pt-2 text-[10.5px] font-extrabold uppercase tracking-wider text-cohab-medium">${escapeHTML(day)}</p>`);
    }
    const row = document.createElement('div');
    row.className = 'p-3 rounded-xl border border-cohab-border bg-cohab-bg/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs';
    row.innerHTML = `
      <div class="flex items-start sm:items-center gap-2.5 min-w-0">
        <span class="px-2 py-0.5 rounded-md bg-surface border border-cohab-border font-extrabold text-[10px] text-cohab-terracotta shrink-0 inline-flex items-center gap-1"><i class="fa-solid ${LOG_ICONS[item.acao] || 'fa-circle'} text-[9px]"></i>${escapeHTML(item.acao)}</span>
        <span class="text-cohab-graphite font-medium break-words">${escapeHTML(item.detalhe)}</span>
      </div>
      <div class="text-[11px] text-cohab-medium shrink-0"><strong class="text-cohab-graphite">${escapeHTML(item.user_nome || 'Sistema')}</strong> &bull; ${new Date(item.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</div>`;
    container.appendChild(row);
  });
}

async function addManualLogNote(event) {
  event.preventDefault();
  const input = $('manualLogInput');
  const text = input.value.trim();
  if (!text) return;
  const res = await dbRun(sb.from('logs').insert({ acao: 'NOTA', detalhe: text }), 'Nota registrada no log.');
  if (res.ok) { input.value = ''; await loadAll(); }
}

// =============================================================================
// MODAL DE PAUTA
// =============================================================================
// Prioridade do formulário: calculada pelas regras configuradas. Com a escolha manual
// ligada, quem edita pode fixar um nível (ou deixar "Automática").
let modalNivelManual = null;
function setModalNivelManual(v) { modalNivelManual = v || null; updateModalPriority(); }
function updateModalPriority() {
  const box = $('pautaNivelAuto');
  if (!box) return;
  const iso = $('pautaData').value;
  const tipo = document.querySelector('input[name="pautaTipo"]:checked')?.value || 'FRIA';
  const r = prioRegras;
  const manualLigado = r.usar_manual && can.edit() && !$('pautaFieldset').disabled;
  if (!iso && r.usar_prazo && !modalNivelManual) { box.innerHTML = '<span class="text-xs text-cohab-medium">Escolha a data prevista para calcular.</span>'; return; }
  const k = calcNivel({ data: iso, tipo, nivel_manual: modalNivelManual });
  const auto = calcNivel({ data: iso, tipo, nivel_manual: null });
  const ordem = [...PRIORITY_KEYS].reverse();
  const cols = Math.min(ordem.length + (manualLigado ? 1 : 0), 5);
  box.innerHTML = `
    <div class="prio-form-grid" style="--cols:${cols}" role="radiogroup" aria-label="Prioridade${manualLigado ? '' : ' (automática)'}">
      ${manualLigado ? `
        <label class="min-w-0" data-tip="Segue as regras (${escapeHTML(PRIORITY_META[auto].label)})">
          <input type="radio" name="pautaNivelView" value="" class="peer sr-only" ${!modalNivelManual ? 'checked' : ''} onchange="setModalNivelManual(null)" />
          <div class="choice-chip prio-chip prio-chip-auto"><i class="fa-solid fa-wand-magic-sparkles text-[10px]"></i><span class="truncate">Automática</span></div>
        </label>` : ''}
      ${ordem.map(n => `
        <label class="min-w-0 ${manualLigado ? '' : 'prio-auto-opt'}" data-tip="${escapeHTML(PRIORITY_META[n].descricao || PRIORITY_META[n].label)}">
          <input type="radio" name="pautaNivelView" value="${n}" class="peer sr-only" ${manualLigado ? (modalNivelManual === n ? 'checked' : '') : (n === k ? 'checked' : '')} ${manualLigado ? `onchange="setModalNivelManual('${n}')"` : 'disabled'} />
          <div class="choice-chip prio-chip" style="${prioEstilo(n)}">${priorityIcon(n).replace(/ data-tip="[^"]*"/, '')}<span class="truncate">${escapeHTML(PRIORITY_META[n].label)}</span></div>
        </label>`).join('')}
    </div>
    ${iso ? `<span class="text-xs font-semibold ${diasAte(iso) < 0 ? 'text-red-700' : 'text-cohab-graphite'}"><i class="fa-regular fa-clock mr-1"></i>${prazoTexto(iso)}</span>` : ''}
    <span class="text-[11px] text-cohab-medium">${manualLigado && modalNivelManual ? `Escolhida na pauta. Pelas regras seria ${escapeHTML(PRIORITY_META[auto].label)}.` : faixasTexto()}</span>`;
}
function setModalPriority() { updateModalPriority(); } // compatibilidade com o módulo de respostas

// Canais de destino no formulário: grade fixa (11 destinos + "+"). Um destino criado
// pelo "+" vale só para esta demanda e tem "x" para tirar; o nome fica como sugestão.
function renderCanaisChoices(selecionados = []) {
  const group = $('pautaCanaisGroup');
  if (!group) return;
  const sel = new Set(selecionados);
  const extras = selecionados.filter(id => !CanaisCohab.ehFixo(id)).map(id => CanaisCohab.info(id));
  const chip = (c, extra) => `
    <label class="canal-chip${extra ? ' canal-chip-extra' : ''}" style="--canal:${c.cor}">
      <input type="checkbox" name="pautaCanal" value="${escapeHTML(c.id)}" class="sr-only peer" ${sel.has(c.id) || extra ? 'checked' : ''} ${extra ? 'data-extra="1" onclick="return false"' : ''} />
      <span class="canal-chip-box"><i class="${c.icone}" aria-hidden="true"></i><span>${escapeHTML(c.nome)}</span></span>
      ${extra ? `<button type="button" class="chip-x" onclick="removerDestinoExtra(event, '${escapeHTML(c.id)}')" aria-label="Remover ${escapeHTML(c.nome)} desta demanda" data-tip="Remover"><i class="fa-solid fa-xmark"></i></button>` : ''}
    </label>`;
  group.innerHTML = CanaisCohab.LISTA.map(c => chip(c, false)).join('') + extras.map(c => chip(c, true)).join('') + (can.edit() ? `
    <div class="canal-add" data-canal-add>
      <button type="button" class="canal-add-btn" onclick="abrirNovoDestino()" aria-label="Adicionar outro destino" data-tip="Outro destino"><i class="fa-solid fa-plus"></i></button>
    </div>` : '');
}
function removerDestinoExtra(e, id) {
  e.preventDefault(); e.stopPropagation();
  const fm = getModalFormatos(); delete fm[id];
  renderCanaisChoices(getModalCanais().filter(c => c !== id));
  renderFormatosChoices(fm);
}
function removerFormatoExtra(e, btn) {
  e.preventDefault(); e.stopPropagation();
  const { canal, nome } = btn.dataset;
  const fm = getModalFormatos();
  fm[canal] = (fm[canal] || []).filter(f => f !== nome);
  renderFormatosChoices(fm);
}

// Campo para digitar um destino ou formato novo. Sugere nomes já usados: o resto do nome
// aparece selecionado e o Tab (ou →) completa.
function campoNovo(container, { placeholder, rotulo, max, salvar, sugestoes = () => [], classe = '' }) {
  // (div, não form: fica dentro do formulário da pauta e o Enter não pode salvar a pauta)
  container.innerHTML = `
    <div class="novo-item ${classe}">
      <input type="text" maxlength="${max}" placeholder="${placeholder}" aria-label="${rotulo}" class="novo-item-input" enterkeyhint="done" autocomplete="off" spellcheck="false" />
      <button type="button" class="novo-item-ok" aria-label="Adicionar"><i class="fa-solid fa-check"></i></button>
      <button type="button" class="novo-item-x" aria-label="Cancelar"><i class="fa-solid fa-xmark"></i></button>
    </div>`;
  const form = container.querySelector('.novo-item'), input = form.querySelector('input');
  const lista = sugestoes();
  const sem = (t) => String(t).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  input.addEventListener('input', (e) => {
    if (e.inputType && !e.inputType.startsWith('insert')) return; // apagando: não completa
    const digitado = input.value;
    if (!digitado.trim() || input.selectionStart !== digitado.length) return;
    const achou = lista.find(n => n.length > digitado.length && sem(n.slice(0, digitado.length)) === sem(digitado));
    if (!achou) return;
    input.value = achou;
    input.setSelectionRange(digitado.length, input.value.length);
  });
  let ocupado = false;
  const enviar = async (e) => {
    e?.preventDefault(); e?.stopPropagation();
    const nome = input.value.replace(/\s+/g, ' ').trim();
    if (!nome) { input.focus(); return; }
    if (ocupado) return;
    ocupado = true; form.classList.add('is-busy');
    const ok = await salvar(nome);
    ocupado = false; form.classList.remove('is-busy');
    if (!ok) input.focus();
  };
  form.querySelector('.novo-item-ok').addEventListener('click', enviar);
  form.querySelector('.novo-item-x').addEventListener('click', (e) => { e.stopPropagation(); renderCanaisChoices(getModalCanais()); renderFormatosChoices(getModalFormatos()); });
  input.addEventListener('keydown', (e) => {
    const completando = input.selectionEnd > input.selectionStart && input.selectionEnd === input.value.length;
    if ((e.key === 'Tab' && !e.shiftKey || e.key === 'ArrowRight') && completando) {
      e.preventDefault(); input.setSelectionRange(input.value.length, input.value.length);
    } else if (e.key === 'Enter') enviar(e);
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); form.querySelector('.novo-item-x').click(); }
  });
  setTimeout(() => input.focus(), 0);
}
// Guarda o nome no histórico de sugestões (sem bloquear a demanda se já existir ou falhar)
const guardarSugestao = (args) => sb.rpc('sugestao_registrar', args).then(() => { sugCatItens = null; }, () => {});
function abrirNovoDestino() {
  const box = document.querySelector('[data-canal-add]');
  if (!box || !can.edit()) return;
  campoNovo(box, {
    placeholder: 'Nome do destino', rotulo: 'Nome do outro destino', max: 40, classe: 'novo-destino',
    sugestoes: () => CanaisCohab.sugestoesDestino(),
    salvar: async (nome) => {
      const ja = CanaisCohab.acharDestino(nome);
      const id = ja ? ja.id : CanaisCohab.novoId(nome);
      if (id.length < 3) { showToast('Use letras ou números no nome do destino.', 'error'); return false; }
      if (!ja) { CanaisCohab.lembrarDestino(id, nome); guardarSugestao({ p_tipo: 'destino', p_nome: nome, p_id: id }); }
      const sel = getModalCanais(), fm = getModalFormatos();
      renderCanaisChoices([...new Set([...sel, id])]);
      renderFormatosChoices(fm);
      window.Motion?.pop(document.querySelector(`input[name="pautaCanal"][value="${CSS.escape(id)}"]`)?.nextElementSibling);
      if (!CanaisCohab.ehFixo(id)) setTimeout(() => abrirNovoFormato(id), 30);
      return true;
    }
  });
}
function abrirNovoFormato(canal) {
  const box = document.querySelector(`[data-fmt-add="${CSS.escape(canal)}"]`);
  if (!box || !can.edit()) return;
  campoNovo(box, {
    placeholder: 'Formato', rotulo: `Outro formato para ${CanaisCohab.info(canal).nome}`, max: 40, classe: 'novo-formato',
    sugestoes: () => CanaisCohab.sugestoesFormato(canal),
    salvar: async (digitado) => {
      const fm = getModalFormatos();
      const fixo = CanaisCohab.formatosDe(canal).find(f => CanaisCohab.mesmoNome(f, digitado));
      const nome = fixo || CanaisCohab.sugestoesFormato(canal).find(f => CanaisCohab.mesmoNome(f, digitado)) || digitado;
      if (!(fm[canal] || []).some(f => CanaisCohab.mesmoNome(f, nome))) fm[canal] = [...(fm[canal] || []), nome];
      if (!fixo) { CanaisCohab.lembrarFormato(canal, nome); guardarSugestao({ p_tipo: 'formato', p_nome: nome, p_canal: canal }); }
      renderFormatosChoices(fm);
      window.Motion?.pop([...document.querySelectorAll(`#pautaFormatosBox input[data-fmt-canal="${CSS.escape(canal)}"]`)].find(i => i.value === nome)?.nextElementSibling);
      return true;
    }
  });
}
const getModalCanais = () => [...document.querySelectorAll('input[name="pautaCanal"]:checked')].map(i => i.value);

// Formatos de conteúdo por destino: ao marcar um destino, aparecem os formatos dele
function getModalFormatos() {
  const mapa = {};
  document.querySelectorAll('#pautaFormatosBox input[data-fmt-canal]:checked').forEach(i => {
    (mapa[i.dataset.fmtCanal] ||= []).push(i.value);
  });
  return CanaisCohab.limparFormatos(mapa, getModalCanais());
}
function renderFormatosChoices(mapa) {
  const box = $('pautaFormatosBox');
  if (!box) return;
  const atual = mapa || {};
  const canais = CanaisCohab.normalizar(getModalCanais());
  if (!canais.length) {
    box.innerHTML = `<p class="fmt-empty"><i class="fa-regular fa-hand-pointer mr-1"></i>Escolha o destino acima para ver os formatos disponíveis.</p>`;
    updateCatBoxSummary();
    return;
  }
  box.innerHTML = canais.map(id => {
    const c = CanaisCohab.info(id);
    const marcados = new Set(atual[id] || []);
    const fixos = CanaisCohab.formatosDe(id);
    const opcoes = [...new Set([...fixos, ...marcados])];
    return `
      <div class="fmt-row" style="--canal:${c.cor}">
        <span class="fmt-row-canal"><i class="${c.icone}" aria-hidden="true"></i>${escapeHTML(c.nome)}</span>
        <div class="fmt-chips" role="group" aria-label="Formatos para ${escapeHTML(c.nome)}">
          ${opcoes.map(f => `
            <label class="fmt-chip${fixos.includes(f) ? '' : ' fmt-chip-extra'}">
              <input type="checkbox" class="sr-only peer" data-fmt-canal="${escapeHTML(id)}" value="${escapeHTML(f)}" ${marcados.has(f) ? 'checked' : ''} />
              <span>${escapeHTML(f)}${fixos.includes(f) ? '' : `<button type="button" class="chip-x" data-canal="${escapeHTML(id)}" data-nome="${escapeHTML(f)}" onclick="removerFormatoExtra(event, this)" aria-label="Remover ${escapeHTML(f)}" data-tip="Remover"><i class="fa-solid fa-xmark"></i></button>`}</span>
            </label>`).join('')}
          ${can.edit() ? `<span class="fmt-add" data-fmt-add="${escapeHTML(id)}"><button type="button" class="fmt-add-btn" onclick="abrirNovoFormato('${escapeHTML(id)}')" aria-label="Adicionar outro formato para ${escapeHTML(c.nome)}" data-tip="Outro formato"><i class="fa-solid fa-plus"></i></button></span>` : ''}
        </div>
      </div>`;
  }).join('');
  updateCatBoxSummary();
}
const catBoxCompleta = () => {
  const canais = CanaisCohab.normalizar(getModalCanais());
  const f = getModalFormatos();
  return canais.length > 0 && canais.every(id => (f[id] || []).length);
};
function updateCatBoxSummary() {
  const resumo = $('catBoxResumo'), status = $('catBoxStatus');
  if (!resumo) return;
  const canais = CanaisCohab.normalizar(getModalCanais());
  const f = getModalFormatos();
  resumo.textContent = 'Destino, formato de conteúdo e editoria da demanda';
  const ok = catBoxCompleta();
  const faltam = canais.filter(id => !(f[id] || []).length).map(id => CanaisCohab.info(id).nome);
  status.className = `cat-box-status ${ok ? 'is-ok' : canais.length ? 'is-pend' : ''}`;
  status.innerHTML = ok ? '<i class="fa-solid fa-check"></i> Completa' : canais.length ? `<i class="fa-solid fa-circle-exclamation"></i> Falta formato: ${escapeHTML(faltam.join(', '))}` : '';
}
function collapseCatBox(collapse) {
  const box = $('catBox');
  if (!box) return;
  box.classList.toggle('is-collapsed', !!collapse);
  $('catBoxToggle').setAttribute('aria-expanded', String(!collapse));
  updateCatBoxSummary();
  if (collapse && box.contains(document.activeElement) && document.activeElement !== $('catBoxToggle')) $('catBoxToggle').focus();
}
function toggleCatBox() { collapseCatBox(!$('catBox').classList.contains('is-collapsed')); }
function initCatBox() {
  const box = $('catBox');
  if (!box || box.dataset.ready) return;
  box.dataset.ready = '1';
  $('pautaCanaisGroup').addEventListener('change', () => renderFormatosChoices(getModalFormatos()));
  $('pautaFormatosBox').addEventListener('change', updateCatBoxSummary);
  $('pautaEditoria').addEventListener('change', updateCatBoxSummary);
  // terminou de preencher e saiu da caixa: recolhe sozinha
  box.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (!to || box.contains(to) || box.classList.contains('is-collapsed')) return;
    if (catBoxCompleta() && $('pautaEditoria').value !== '__NEW__') collapseCatBox(true);
  });
}
const canaisInline = (lista) => (lista && lista.length) ? `<span class="inline-flex items-center gap-1.5">${CanaisCohab.normalizar(lista).map(id => CanaisCohab.icone(id)).join('')}</span>` : '';

function renderPriorityLegend() {
  const el = $('legendMenu');
  if (!el) return;
  const row = (icon, text, hint = '') => `<li class="flex items-center gap-2"><span class="w-4 inline-flex justify-center shrink-0">${icon}</span><span class="font-semibold text-cohab-graphite">${text}</span>${hint ? `<span class="text-cohab-medium ml-auto">${hint}</span>` : ''}</li>`;
  const noTip = (html) => html.replace(/ data-tip="[^"]*"/, '');
  el.innerHTML = `
    <p class="legend-title legend-title-info">Prioridade ${legendInfo('prio', escapeHTML(criteriosTexto() + (prioRegras.usar_classificacao && prioRegras.quente_nivel && PRIORITY_META[prioRegras.quente_nivel] ? ` Pauta quente: ${PRIORITY_META[prioRegras.quente_nivel].label}.` : '') + (prioRegras.usar_classificacao && prioRegras.fria_nivel && PRIORITY_META[prioRegras.fria_nivel] ? ` Pauta fria: ${PRIORITY_META[prioRegras.fria_nivel].label}.` : '')))}</p>
    <ul class="space-y-1.5">${[...PRIORITY_KEYS].reverse().map(k => row(noTip(priorityIcon(k)), escapeHTML(PRIORITY_META[k].label), escapeHTML(prioRegras.usar_prazo ? faixaNivel(k) : (PRIORITY_META[k].descricao || '')))).join('')}</ul>
    <p class="legend-title">Classificação</p>
    <ul class="space-y-1.5">
      ${row('<i class="fa-solid fa-fire hot-icon"></i>', 'Pauta quente', 'categoria editorial')}
      ${row('<i class="fa-regular fa-snowflake cold-icon"></i>', 'Pauta fria', 'categoria editorial')}
    </ul>
    <p class="legend-title legend-title-info">Status ${legendInfo('status', 'A cor da barra lateral de cada cartão mostra o status da pauta. Na linha de baixo de cada dia, cada pontinho é uma pauta, na cor do status dela.')}</p>
    <ul class="grid grid-cols-2 gap-1.5">${Object.keys(STATUS_META).map(st => `<li class="flex items-center gap-2"><span class="w-1 h-3.5 rounded-sm ${STATUS_META[st].dotClass} shrink-0"></span><span class="font-semibold text-cohab-graphite">${st}</span></li>`).join('')}</ul>
    <p class="legend-title">Feriados</p>
    <ul class="space-y-1.5">
      ${row('<span class="hol-key hol-key-feriado"></span>', 'Feriado', 'Sem expediente')}
      ${row('<span class="hol-key hol-key-facultativo"></span>', 'Ponto facultativo', 'Governo de Minas')}
    </ul>
    <p class="pt-2 border-t border-cohab-border text-cohab-medium"><i class="fa-regular fa-hand-pointer mr-1"></i>Passe o mouse (ou toque) sobre um ícone para ver o que ele significa.</p>`;
}

// Ícone ⓘ da legenda: abre uma caixinha flutuante com a explicação; fecha ao clicar fora
function legendInfo(id, texto) {
  return `<span class="legend-info-wrap"><button type="button" class="legend-info" aria-label="O que significa" aria-expanded="false" aria-controls="legendTip-${id}" onclick="toggleLegendTip(event, '${id}')"><i class="fa-solid fa-circle-info"></i></button><span id="legendTip-${id}" role="tooltip" class="legend-tip hidden">${texto}</span></span>`;
}
function closeLegendTips(exceto) {
  document.querySelectorAll('.legend-tip:not(.hidden)').forEach(t => { if (t.id !== exceto) { t.classList.add('hidden'); t.previousElementSibling?.setAttribute('aria-expanded', 'false'); } });
}
function toggleLegendTip(event, id) {
  event.stopPropagation();
  const tip = $(`legendTip-${id}`), btn = event.currentTarget;
  closeLegendTips(tip.id);
  const abrir = tip.classList.contains('hidden');
  tip.classList.toggle('hidden', !abrir);
  btn.setAttribute('aria-expanded', String(abrir));
  if (!abrir) return;
  const r = btn.getBoundingClientRect();
  const w = Math.min(230, window.innerWidth - 16);
  tip.style.width = `${w}px`;
  tip.style.left = `${Math.max(8, Math.min(r.left - 12, window.innerWidth - w - 8))}px`;
  tip.style.top = `${r.bottom + 6}px`;
}
document.addEventListener('click', (e) => { if (!e.target.closest('.legend-info, .legend-tip')) closeLegendTips(); }, true);
document.addEventListener('scroll', (e) => { if (!(e.target instanceof Element && e.target.closest('.legend-tip'))) closeLegendTips(); }, true);

function toggleLegend(event) { togglePopover(event, 'legendBtn', 'legendMenu', renderPriorityLegend); }
function toggleRoleLegend(event) { togglePopover(event, 'roleLegendBtn', 'roleLegendMenu', renderRoleLegend); }

function renderRoleLegend() {
  const el = $('roleLegendMenu');
  if (!el || el.childElementCount) return;
  el.innerHTML = `
    <p class="legend-title">Papéis</p>
    <ul class="space-y-2">${['admin', 'editor', 'leitor'].map(r => `
      <li class="flex items-start gap-2.5"><span class="w-4 inline-flex justify-center shrink-0 mt-0.5">${roleIcon(r)}</span>
        <span><span class="block font-bold text-cohab-graphite">${ROLE_LABELS[r]}</span><span class="text-cohab-medium">${ROLE_META[r].desc}</span></span></li>`).join('')}</ul>
    <p class="pt-2 border-t border-cohab-border text-cohab-medium">Alterar papéis e acessos exige administrador com verificação em duas etapas.</p>`;
}

function togglePopover(event, btnId, menuId, render) {
  event?.stopPropagation();
  const menu = $(menuId), btn = $(btnId);
  const willOpen = menu.classList.contains('hidden');
  closeAllDropdowns();
  document.querySelectorAll('[aria-haspopup="dialog"][aria-expanded="true"]').forEach(b => b.setAttribute('aria-expanded', 'false'));
  btn.setAttribute('aria-expanded', String(willOpen));
  if (!willOpen) return;
  render();
  menu.classList.remove('hidden');
  openPopover = { btnId, menuId };
  positionPopover();
}
// Legenda aberta acompanha a página ao rolar (não fecha) e tem rolagem própria se não couber na tela
let openPopover = null;
function positionPopover() {
  if (!openPopover) return;
  const menu = $(openPopover.menuId), btn = $(openPopover.btnId);
  if (!menu || !btn || menu.classList.contains('hidden')) { openPopover = null; return; }
  const r = btn.getBoundingClientRect();
  const w = Math.min(272, window.innerWidth - 16);
  menu.style.width = `${w}px`;
  menu.style.left = `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
  // posição fixa: escapa do container com overflow do calendário; nunca sai do topo da tela
  const top = Math.max(8, r.bottom + 6);
  menu.style.top = `${top}px`;
  menu.style.maxHeight = `${Math.max(160, window.innerHeight - top - 12)}px`;
}
const hideLegendPopovers = () => { openPopover = null; document.querySelectorAll('.legend-pop').forEach(m => m.classList.add('hidden')); };
window.addEventListener('scroll', (e) => {
  if (!openPopover) return;
  if (e.target instanceof Element && e.target.closest('.legend-pop')) return; // rolando dentro da legenda
  requestAnimationFrame(positionPopover);
}, true);
window.addEventListener('resize', () => requestAnimationFrame(positionPopover));

// Caixas de texto que crescem com o conteúdo (sem impedir o ajuste manual)
function autoGrow(el) {
  if (!el) return;
  const min = parseFloat(getComputedStyle(el).minHeight) || 0;
  el.style.height = 'auto';
  el.style.height = Math.max(min, Math.min(el.scrollHeight + 2, window.innerHeight * 0.6)) + 'px';
}
document.addEventListener('input', (e) => { if (e.target.matches?.('textarea[data-autogrow]')) autoGrow(e.target); });

// Tooltip leve e acessível para elementos com data-tip (não é cortado por containers com overflow)
(function setupTooltips() {
  let tip = null, current = null;
  const ensure = () => {
    if (tip) return tip;
    tip = document.createElement('div');
    tip.className = 'app-tooltip';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    return tip;
  };
  const show = (el) => {
    const text = el.getAttribute('data-tip');
    if (!text) return;
    current = el;
    const t = ensure();
    t.textContent = text;
    t.classList.add('visible');
    const r = el.getBoundingClientRect();
    const tw = t.offsetWidth, th = t.offsetHeight;
    let top = r.top - th - 6;
    if (top < 4) top = r.bottom + 6;
    const left = Math.max(4, Math.min(window.innerWidth - tw - 4, r.left + r.width / 2 - tw / 2));
    t.style.top = `${top}px`; t.style.left = `${left}px`;
  };
  const hide = () => { current = null; tip?.classList.remove('visible'); };
  document.addEventListener('mouseover', (e) => { const el = e.target.closest?.('[data-tip]'); if (el && el !== current) show(el); else if (!el && current) hide(); });
  document.addEventListener('focusin', (e) => { const el = e.target.closest?.('[data-tip]'); if (el) show(el); });
  document.addEventListener('focusout', hide);
  document.addEventListener('scroll', hide, true);
  document.addEventListener('click', hide, true);
})();

function selectModalStatus(statusVal) {
  $('pautaStatus').value = statusVal;
  document.querySelectorAll('.modal-status-btn').forEach(btn => btn.classList.toggle('selected', btn.dataset.statusVal === statusVal));
  $('pautaNivelRow').classList.toggle('hidden', statusVal === 'Publicado');
  updateModalPriority();
}

function renderAssigneeOptions() {
  const sel = $('pautaResponsavel');
  const people = state.profiles.filter(p => p.ativo && p.nome).map(p => p.nome);
  sel.innerHTML = people.map(n => `<option value="${escapeHTML(n)}">${escapeHTML(n)} (${escapeHTML(getPersonInitials(n))})</option>`).join('') +
    `<option value="CUSTOM">Outra pessoa...</option>`;
  sel.value = people.includes(state.profile?.nome) ? state.profile.nome : (people[0] || 'CUSTOM');
  handlePautaResponsavelChange(false);
}

function renderModalAssigneesList() {
  const container = $('pautaResponsaveisList');
  const ro = $('pautaFieldset').disabled;
  if (!modalAssignees.length) { container.innerHTML = `<span class="text-[11px] text-cohab-medium italic">Nenhuma pessoa designada ainda.</span>`; return; }
  container.innerHTML = modalAssignees.map((person, i) => `
    <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-cohab-border bg-cohab-bg text-xs font-bold text-cohab-graphite">
      <span class="px-1.5 py-0.5 rounded bg-surface border border-cohab-border text-[10px] font-extrabold text-cohab-terracotta">${escapeHTML(getPersonInitials(person))}</span>
      <span>${escapeHTML(person)}</span>
      ${ro ? '' : `<button type="button" onclick="removeModalAssignee(${i})" title="Remover" class="text-cohab-medium hover:text-red-600 ml-0.5"><i class="fa-solid fa-xmark text-[10px]"></i></button>`}
    </span>`).join('');
}

function addSelectedResponsavel() {
  const sel = $('pautaResponsavel');
  const custom = $('pautaResponsavelCustom');
  const name = (sel.value === 'CUSTOM' ? custom.value : sel.value).trim().slice(0, 120);
  if (!name) { showToast('Digite ou selecione o nome do responsável.', 'error'); if (sel.value === 'CUSTOM') custom.focus(); return; }
  if (modalAssignees.some(p => p.toLowerCase() === name.toLowerCase())) { showToast(`${name} já está designado(a).`, 'error'); return; }
  if (modalAssignees.length >= 20) { showToast('Máximo de 20 responsáveis.', 'error'); return; }
  modalAssignees.push(name);
  if (sel.value === 'CUSTOM') custom.value = '';
  renderModalAssigneesList();
}

function removeModalAssignee(index) { modalAssignees.splice(index, 1); renderModalAssigneesList(); }

function handlePautaResponsavelChange(focus = true) {
  const isCustom = $('pautaResponsavel').value === 'CUSTOM';
  $('pautaResponsavelCustom').classList.toggle('hidden', !isCustom);
  if (isCustom && focus) $('pautaResponsavelCustom').focus();
}

function openPautaModal(pautaId = null, prefillDate = null) {
  if (!pautaId && !can.edit()) return;
  closeAllDropdowns();
  const editable = can.edit();
  $('fromSuggestionId').value = '';
  $('fromRespostaId').value = '';
  $('pautaNovaEditoriaWrapper').classList.add('hidden');
  $('modalSubtitle').textContent = 'Preencha os blocos abaixo para organizar a demanda no calendário';
  renderAssigneeOptions();
  const meta = $('pautaMetaInfo');
  meta.classList.add('hidden');

  if (pautaId) {
    const pauta = state.pautas.find(p => p.id === pautaId);
    if (!pauta) return;
    $('modalTitle').textContent = editable ? 'Editar Pauta' : 'Detalhes da Pauta';
    $('pautaId').value = pauta.id;
    $('pautaTitulo').value = pauta.titulo;
    $('pautaData').value = pauta.data;
    modalNivelManual = pauta.nivel_manual || null;
    renderCanaisChoices(pauta.canais);
    selectModalStatus(pauta.status);
    modalAssignees = [...pauta.responsavel];
    setFormatoSelectValue('pautaFormato', pauta.formato || '');
    renderEditoriaOptions(pauta.editoria || 'Serviços');
    renderFormatosChoices(pauta.formatos || {});
    $('pautaDescricao').value = pauta.descricao || '';
    const radio = document.querySelector(`input[name="pautaTipo"][value="${pauta.tipo || 'FRIA'}"]`);
    if (radio) radio.checked = true;

    const by = (id) => state.profiles.find(p => p.id === id)?.nome;
    const parts = [];
    if (pauta.created_at) parts.push(`Criada por ${by(pauta.created_by) || pauta.criado_por_nome || '—'} em ${formatDateTimeBR(pauta.created_at)}`);
    if (pauta.updated_at && pauta.updated_at !== pauta.created_at) parts.push(`Última edição: ${by(pauta.updated_by) || '—'} em ${formatDateTimeBR(pauta.updated_at)}`);
    if (parts.length) { meta.textContent = parts.join(' • '); meta.classList.remove('hidden'); }

    ['deletePautaBtn', 'movePautaSugBtn'].forEach(bid => {
      $(bid).classList.toggle('hidden', !editable);
      $(bid).classList.toggle('inline-flex', editable);
    });
  } else {
    $('modalTitle').textContent = 'Nova Pauta';
    $('pautaId').value = '';
    $('pautaTitulo').value = '';
    $('pautaData').value = prefillDate || (currentYear === new Date().getFullYear() && currentMonth === new Date().getMonth()
      ? todayISO() : `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}-01`);
    modalNivelManual = null;
    renderCanaisChoices([]);
    selectModalStatus('A Fazer');
    modalAssignees = state.profile?.nome ? [state.profile.nome] : [];
    setFormatoSelectValue('pautaFormato', '');
    renderEditoriaOptions('Serviços');
    renderFormatosChoices({});
    $('pautaDescricao').value = '';
    const radio = document.querySelector('input[name="pautaTipo"][value="FRIA"]');
    if (radio) radio.checked = true;
    ['deletePautaBtn', 'movePautaSugBtn'].forEach(bid => { $(bid).classList.add('hidden'); $(bid).classList.remove('inline-flex'); });
  }

  $('pautaFieldset').disabled = !editable;
  if (!editable) $('modalSubtitle').textContent = 'Visualização somente leitura';
  $('pautaResponsavel').closest('.flex').classList.toggle('hidden', !editable);
  $('pautaSaveBtn').classList.toggle('hidden', !editable);
  $('pautaCancelBtn').textContent = editable ? 'Cancelar' : 'Fechar';
  renderModalAssigneesList();
  initCatBox();
  collapseCatBox(!!pautaId && (catBoxCompleta() || !editable));
  openModal('pautaModal');
  requestAnimationFrame(() => autoGrow($('pautaDescricao')));
  updateModalPriority();
  if (editable) setTimeout(() => (pautaId ? $('pautaTitulo') : document.querySelector('input[name="pautaCanal"]'))?.focus(), 60);
}

function closePautaModal() { closeModal('pautaModal'); modalNivelManual = null; }

async function savePauta(event) {
  event.preventDefault();
  if (!can.edit()) return;

  const id = $('pautaId').value;
  const fromSugId = $('fromSuggestionId').value;
  const titulo = $('pautaTitulo').value.trim();
  const data = $('pautaData').value;
  if (!titulo || !data) { showToast('Preencha título e data.', 'error'); return; }

  const tipo = document.querySelector('input[name="pautaTipo"]:checked')?.value || 'FRIA';
  const nivel_manual = prioRegras.usar_manual ? modalNivelManual : undefined;
  const nivel = calcNivel({ data, tipo, nivel_manual: nivel_manual ?? null }); // o banco recalcula do mesmo jeito
  const status = $('pautaStatus').value;
  const canais = CanaisCohab.normalizar(getModalCanais());
  const formatos = getModalFormatos();

  const customPending = $('pautaResponsavel').value === 'CUSTOM' ? $('pautaResponsavelCustom').value.trim() : '';
  if (customPending && !modalAssignees.some(p => p.toLowerCase() === customPending.toLowerCase())) modalAssignees.push(customPending);

  let editoria = $('pautaEditoria').value;
  if (editoria === '__NEW__') {
    const typed = formatSentenceCase($('pautaNovaEditoriaInput').value);
    editoria = typed || 'Serviços';
    if (typed) await ensureEditoria(typed);
  } else {
    editoria = formatSentenceCase(editoria) || 'Serviços';
  }

  const payload = {
    titulo, data, tipo, nivel, status, canais,
    ...(nivel_manual !== undefined ? { nivel_manual } : {}),
    responsaveis: [...modalAssignees].slice(0, 20),
    formatos,
    formato: (CanaisCohab.resumoFormatos(formatos, canais) || $('pautaFormato').value || '').slice(0, 300) || null,
    editoria,
    descricao: $('pautaDescricao').value.trim() || null
  };

  const btn = $('pautaSaveBtn');
  // Conversão de resposta do portal em pauta: transação atômica no banco (sem duplicar)
  const fromRespostaId = $('fromRespostaId').value;
  if (fromRespostaId && !id) {
    setButtonLoading(btn, true, 'Convertendo…');
    const conv = await dbRun(sb.rpc('pauta_recebida_converter', {
      p_id: fromRespostaId, p_titulo: payload.titulo, p_data: payload.data, p_tipo: payload.tipo, p_nivel: payload.nivel,
      p_status: payload.status, p_responsaveis: payload.responsaveis, p_formato: payload.formato,
      p_editoria: payload.editoria, p_descricao: payload.descricao, p_canais: payload.canais
    }), 'Resposta convertida em pauta!');
    setButtonLoading(btn, false);
    if (!conv.ok) return;
    if (conv.data && Object.keys(payload.formatos).length) await sb.from('pautas').update({ formatos: payload.formatos, formato: payload.formato }).eq('id', conv.data);
    closePautaModal();
    const [cy, cm] = data.split('-').map(Number);
    if (cy && cm) { currentYear = cy; currentMonth = cm - 1; }
    await loadAll();
    window.AscomInbox?.afterConvert?.(fromRespostaId, conv.data);
    return;
  }
  setButtonLoading(btn, true, 'Salvando…');
  let res;
  if (id) {
    res = await dbRun(sb.from('pautas').update(payload).eq('id', id).select().single(), 'Pauta atualizada!');
  } else {
    res = await dbRun(sb.from('pautas').insert(payload).select().single(), 'Nova pauta criada!');
  }
  setButtonLoading(btn, false);
  if (!res.ok) return;

  // atualiza estado local imediatamente
  const mapped = mapPauta(res.data);
  const idx = state.pautas.findIndex(p => p.id === mapped.id);
  if (idx >= 0) state.pautas[idx] = mapped; else state.pautas.push(mapped);

  if (fromSugId) await sb.from('sugestoes').delete().eq('id', fromSugId);

  closePautaModal();

  const [py, pm] = data.split('-').map(Number);
  if (py && pm) { currentYear = py; currentMonth = pm - 1; }
  await loadAll();
}

function deleteCurrentPauta() {
  const id = $('pautaId').value;
  const pauta = state.pautas.find(p => p.id === id);
  if (!pauta || !can.edit()) return;
  const dono = state.profiles.find(p => p.id === pauta.created_by)?.nome || pauta.criado_por_nome || 'quem criou';
  openConfirmModal('Excluir pauta', `A pauta "${pauta.titulo}" sai do calendário e vai para a lixeira (aba Log › Lixeira).\n${pauta.created_by === state.user?.id ? 'Você' : dono} poderá restaurá-la com todos os dados.`, async () => {
    const res = await dbRun(sb.rpc('pauta_excluir', { p_id: id, p_motivo: null }), 'Pauta movida para a lixeira.');
    if (!res.ok) return;
    state.pautas = state.pautas.filter(p => p.id !== id);
    pautas = state.pautas;
    closePautaModal();
    await loadAll();
  }, 'Excluir');
}

function movePautaToSuggestions() {
  const id = $('pautaId').value;
  const pauta = state.pautas.find(p => p.id === id);
  if (!pauta || !can.edit()) return;
  openConfirmModal('Mover para Sugestões', `"${pauta.titulo}" sai do calendário e vira uma sugestão no Banco de ideias, com o mesmo conteúdo. Para voltar ao calendário, use "Agendar" na sugestão.`, async () => {
    const res = await dbRun(sb.rpc('pauta_para_sugestao', { p_id: id }), 'Pauta movida para Sugestões.');
    if (!res.ok) return;
    state.pautas = state.pautas.filter(p => p.id !== id);
    pautas = state.pautas;
    closePautaModal();
    await loadAll();
  }, 'Mover');
}

// =============================================================================
// MINHA CONTA / MFA
// =============================================================================
async function openAccountModal() {
  closeAllDropdowns();
  $('myNameInput').value = state.profile?.nome || '';
  $('myEmailLabel').textContent = state.profile?.email || state.user?.email || '';
  $('myRoleLabel').textContent = ROLE_LABELS[state.profile?.role] || '';
  $('myNewPassword').value = ''; $('myNewPasswordConfirm').value = '';
  renderPasswordRules('myNewPassword', 'myPwRules');
  $('mfaEnrollBox').classList.add('hidden');
  await refreshFactors();
  renderMfaStatus();
  renderTrustedDevices();
  openModal('accountModal');
}

function renderMfaStatus() {
  const verified = state.factors.filter(f => f.status === 'verified');
  const pill = $('mfaStatusPill');
  if (verified.length) {
    pill.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md border bg-emerald-50 text-emerald-700 border-emerald-200';
    pill.textContent = 'Ativa';
  } else {
    pill.className = 'text-[11px] font-bold px-2 py-0.5 rounded-md border bg-amber-50 text-amber-700 border-amber-200';
    pill.textContent = 'Desativada';
  }
  $('mfaEnrollBtn').classList.toggle('hidden', verified.length > 0);
  $('mfaFactorsList').innerHTML = verified.map(f => `
    <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface border border-cohab-border text-xs">
      <span class="font-semibold"><i class="fa-solid fa-mobile-screen-button text-cohab-terracotta mr-1.5"></i>${escapeHTML(f.friendly_name || 'App autenticador')} <span class="text-cohab-medium font-normal">• desde ${formatDateBR(String(f.created_at).slice(0, 10))}</span></span>
      <button type="button" onclick="unenrollFactor('${escapeHTML(f.id)}')" class="text-[11px] font-bold text-cohab-terracotta hover:underline">Remover</button>
    </div>`).join('');
}

async function startMfaEnroll() {
  // Remove fatores não verificados antigos (tentativas abandonadas)
  for (const f of state.factors.filter(x => x.status !== 'verified')) await sb.auth.mfa.unenroll({ factorId: f.id });
  const { data, error } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Cohab Ascom ${new Date().toLocaleDateString('pt-BR')}` });
  if (error) { showToast(translateError(error), 'error'); return; }
  mfaEnrollFactorId = data.id;
  $('mfaQr').src = data.totp.qr_code;
  $('mfaSecret').textContent = data.totp.secret;
  $('mfaEnrollCode').value = '';
  $('mfaEnrollBox').classList.remove('hidden');
  $('mfaEnrollCode').focus();
}

async function verifyMfaEnroll() {
  const code = $('mfaEnrollCode').value.replace(/\D/g, '');
  if (code.length !== 6 || !mfaEnrollFactorId) { showToast('Digite os 6 dígitos.', 'error'); return; }
  const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: mfaEnrollFactorId, code });
  if (error) { showToast('Código inválido. Confira o horário do celular e tente novamente.', 'error'); return; }
  mfaEnrollFactorId = null;
  $('mfaEnrollBox').classList.add('hidden');
  await refreshFactors();
  const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  state.aal = aal?.currentLevel || state.aal;
  if ($('mfaEnrollTrust').checked) await trustThisDevice();
  renderMfaStatus();
  renderTrustedDevices();
  applyRoleUI();
  renderAll();
  showToast('Verificação em duas etapas ativada!');
}

function unenrollFactor(factorId) {
  const warn = can.adminRole() && CFG.ADMIN_REQUIRES_MFA ? ' Como administrador, você perderá os poderes de admin até reativar.' : '';
  openConfirmModal('Remover 2FA', `Sua conta ficará protegida apenas pela senha.${warn}`, async () => {
    const { error } = await sb.auth.mfa.unenroll({ factorId });
    if (error) { showToast(translateError(error), 'error'); return; }
    await sb.auth.refreshSession();
    await refreshFactors();
    const { data: aal } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    state.aal = aal?.currentLevel || 'aal1';
    renderMfaStatus(); applyRoleUI(); renderAll();
    showToast('2FA removida.');
  }, 'Remover');
}

async function saveMyName(event) {
  event.preventDefault();
  const nome = $('myNameInput').value.trim().slice(0, 120);
  if (!nome) return;
  const res = await dbRun(sb.from('profiles').update({ nome }).eq('id', state.user.id).select().single(), 'Nome atualizado!');
  if (res.ok) { state.profile = { ...state.profile, ...res.data }; updateUserChip(); await loadAll(); }
}

async function changeMyPassword(event) {
  event.preventDefault();
  const p1 = $('myNewPassword').value, p2 = $('myNewPasswordConfirm').value;
  if (!isStrongPassword(p1)) { showToast('A senha não atende aos requisitos.', 'error'); return; }
  if (p1 !== p2) { showToast('As senhas não conferem.', 'error'); return; }
  const btn = event.submitter;
  setButtonLoading(btn, true, 'Salvando…');
  const { error } = await sb.auth.updateUser({ password: p1 });
  setButtonLoading(btn, false);
  if (error) {
    const msg = /reauthentication|recent/i.test(error.message) ? 'Por segurança, saia e entre novamente antes de trocar a senha.'
      : /same|different/i.test(error.message) ? 'A nova senha deve ser diferente da atual.' : translateError(error);
    showToast(msg, 'error');
    return;
  }
  $('myNewPassword').value = ''; $('myNewPasswordConfirm').value = '';
  renderPasswordRules('myNewPassword', 'myPwRules');
  showToast('Senha alterada com sucesso!');
}

// =============================================================================
// GESTÃO DE USUÁRIOS (ADMIN)
// =============================================================================
async function callFn(action, payload = {}, opts = {}) {
  try {
    const { data, error } = await sb.functions.invoke(CFG.ADMIN_FUNCTION || 'admin-users', {
      body: { action, ...payload, redirectTo: appUrl() }
    });
    if (error) {
      let msg = error.message;
      try { const ctx = await error.context?.json(); if (ctx?.error) msg = ctx.error; } catch (_) { /* noop */ }
      if (/Failed to send|fetch/i.test(msg)) msg = 'Serviço de usuários indisponível no momento. Tente novamente.';
      if (!opts.silent) showToast(msg, 'error');
      return { ok: false, error: msg };
    }
    return { ok: true, data };
  } catch (e) {
    const msg = translateError(e);
    if (!opts.silent) showToast(msg, 'error');
    return { ok: false, error: msg };
  }
}

async function adminFn(action, payload = {}) {
  if (!can.admin()) { showToast('Ative a verificação em duas etapas para administrar usuários.', 'error'); return null; }
  const res = await callFn(action, payload);
  return res.ok ? res.data : null;
}

// =============================================================================
// DISPOSITIVOS CONFIÁVEIS (2FA)
// =============================================================================
async function verifyTrustedDevice(userId) {
  const token = localStorage.getItem(TRUST_PREFIX + userId);
  if (!token) return { ok: false, reason: 'none' };
  let res = await callFn('verify_device', { token }, { silent: true });
  if (!res.ok) res = await callFn('verify_device', { token }, { silent: true }); // falha de rede: tenta mais uma vez
  if (res.ok && res.data?.ok) return { ok: true };
  if (res.ok) localStorage.removeItem(TRUST_PREFIX + userId); // recusado pelo servidor
  return { ok: false, reason: res.data?.reason || 'error' };
}

async function trustThisDevice() {
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return false;
  let res = await callFn('trust_device', {}, { silent: true });
  if (!res.ok) {
    // a sessão aal2 pode ainda não ter sido propagada: renova e tenta de novo
    await sb.auth.refreshSession().catch(() => {});
    res = await callFn('trust_device', {}, { silent: true });
  }
  if (res.ok && res.data?.token) {
    try {
      localStorage.setItem(TRUST_PREFIX + user.id, res.data.token);
      localStorage.setItem(TRUST_PREFIX + 'id:' + user.id, res.data.device_id);
    } catch (_) {
      showToast('O navegador bloqueou o armazenamento local; o código será pedido no próximo acesso.', 'error');
      return false;
    }
    showToast(`Dispositivo confiável por 30 dias (${res.data.label}).`);
    return true;
  }
  showToast(`Não foi possível lembrar este dispositivo: ${res.error || 'tente novamente'}.`, 'error');
  return false;
}

async function renderTrustedDevices() {
  const box = $('trustedDevicesList');
  const { data, error } = await sb.from('trusted_devices')
    .select('id, label, created_at, last_used_at, expires_at')
    .order('last_used_at', { ascending: false });
  if (error) { box.innerHTML = `<p class="text-[11px] text-cohab-medium">Não foi possível carregar.</p>`; return; }
  const currentId = localStorage.getItem(TRUST_PREFIX + 'id:' + state.user.id);
  $('revokeAllDevicesBtn').classList.toggle('hidden', !data.length);
  if (!data.length) {
    box.innerHTML = `<p class="text-[11px] text-cohab-medium italic">Nenhum dispositivo confiável. Marque "Confiar neste dispositivo" ao informar o código.</p>`;
    return;
  }
  box.innerHTML = data.map(d => `
    <div class="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface border border-cohab-border text-xs">
      <div class="min-w-0">
        <p class="font-semibold text-cohab-graphite truncate"><i class="fa-solid ${/iPhone|Android/.test(d.label) ? 'fa-mobile-screen-button' : 'fa-laptop'} text-cohab-terracotta mr-1.5"></i>${escapeHTML(d.label)}
          ${d.id === currentId ? '<span class="ml-1 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-700">este dispositivo</span>' : ''}</p>
        <p class="text-[10.5px] text-cohab-medium">Último uso ${formatDateTimeBR(d.last_used_at)} • expira ${formatDateBR(String(d.expires_at).slice(0, 10))}</p>
      </div>
      <button type="button" onclick="removeTrustedDevice('${escapeHTML(d.id)}')" class="text-[11px] font-bold text-cohab-terracotta hover:underline shrink-0">Remover</button>
    </div>`).join('');
}

async function removeTrustedDevice(id) {
  const { error } = await sb.from('trusted_devices').delete().eq('id', id);
  if (error) { showToast(translateError(error), 'error'); return; }
  if (localStorage.getItem(TRUST_PREFIX + 'id:' + state.user.id) === id) {
    localStorage.removeItem(TRUST_PREFIX + state.user.id);
    localStorage.removeItem(TRUST_PREFIX + 'id:' + state.user.id);
  }
  showToast('Dispositivo removido. O código será pedido no próximo acesso por ele.');
  renderTrustedDevices();
}

function revokeAllMyDevices() {
  openConfirmModal('Remover todos os dispositivos', 'O código de 2 etapas voltará a ser pedido em todos os seus dispositivos.', async () => {
    const { error } = await sb.from('trusted_devices').delete().eq('user_id', state.user.id);
    if (error) { showToast(translateError(error), 'error'); return; }
    localStorage.removeItem(TRUST_PREFIX + state.user.id);
    localStorage.removeItem(TRUST_PREFIX + 'id:' + state.user.id);
    showToast('Todos os dispositivos confiáveis foram removidos.');
    renderTrustedDevices();
  }, 'Remover todos');
}

// =============================================================================
// TEMA CLARO / ESCURO
// =============================================================================
function currentTheme() { return document.documentElement.classList.contains('dark') ? 'escuro' : 'claro'; }

function applyTheme(tema) {
  const dark = tema === 'escuro';
  document.documentElement.classList.toggle('dark', dark);
  document.querySelectorAll('[data-theme-toggle]').forEach(btn => {
    btn.setAttribute('aria-checked', dark ? 'true' : 'false');
    btn.classList.toggle('is-on', dark);
    const icon = btn.querySelector('[data-theme-icon]');
    if (icon) icon.className = `${dark ? 'fa-solid fa-moon' : 'fa-regular fa-moon'} w-4`;
  });
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#1E2023' : '#B84231';
}

function toggleTheme(event) {
  event?.stopPropagation(); // mantém o menu aberto para ver o resultado
  const next = currentTheme() === 'escuro' ? 'claro' : 'escuro';
  applyTheme(next);
  try { localStorage.setItem(THEME_KEY, next); } catch (_) { /* noop */ }
  if (state.user && sb) {
    sb.from('profiles').update({ tema: next }).eq('id', state.user.id).then(() => {}, () => {});
    if (state.profile) state.profile.tema = next;
  }
}

function syncThemeFromProfile() {
  const tema = state.profile?.tema;
  if (tema === 'claro' || tema === 'escuro') {
    applyTheme(tema);
    try { localStorage.setItem(THEME_KEY, tema); } catch (_) { /* noop */ }
  }
}

function renderUsers() {
  const body = $('usersTableBody');
  if (!body || !can.adminRole()) return;
  $('createUserForm').classList.toggle('opacity-60', !can.admin());
  [...$('createUserForm').elements].forEach(el => { el.disabled = !can.admin(); });

  const q = stripAccents(($('searchInput').value || '').trim().toLowerCase());
  const list = state.profiles.filter(p => !q || stripAccents(`${p.nome} ${p.email} ${ROLE_LABELS[p.role]}`.toLowerCase()).includes(q));
  if (!list.length) { body.innerHTML = `<tr><td colspan="4">${emptyState('fa-users', 'Nenhum usuário encontrado.')}</td></tr>`; return; }

  const admin = can.admin();
  body.innerHTML = list.map(p => {
    const isMe = p.id === state.user?.id;
    const dis = !admin || isMe ? 'disabled' : '';
    return `
      <tr class="${p.ativo ? '' : 'bg-cohab-subtle text-cohab-medium'}">
        <td class="px-4 py-3">
          <div class="flex items-center gap-2.5">
            <span class="w-8 h-8 rounded-lg ${p.ativo ? 'bg-cohab-terracottaLight text-cohab-terracotta' : 'bg-cohab-past text-cohab-medium'} text-[11px] font-extrabold flex items-center justify-center shrink-0">${escapeHTML(getPersonInitials(p.nome || p.email))}</span>
            <div class="min-w-0"><p class="font-bold text-cohab-graphiteDark truncate">${escapeHTML(p.nome || '—')} ${isMe ? '<span class="text-[10px] font-bold text-cohab-terracotta">(você)</span>' : ''}</p><p class="text-[11px] text-cohab-medium truncate">${escapeHTML(p.email)}</p></div>
          </div>
        </td>
        <td class="px-3 py-3">
          ${roleSelectHTML(p.role, `${dis} onchange="syncRoleIcon(this); setUserRole('${p.id}', this.value, this)" aria-label="Papel de ${escapeHTML(p.nome)}"`, 'h-8 text-xs')}
        </td>
        <td class="px-3 py-3">
          <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-bold ${p.ativo ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : 'bg-cohab-past text-cohab-medium border-cohab-border'}">
            <span class="w-1.5 h-1.5 rounded-full ${p.ativo ? 'bg-emerald-500' : 'bg-neutral-400'}"></span>${p.ativo ? 'Ativo' : 'Desativado'}
          </span>
        </td>
        <td class="px-4 py-3">
          <div class="flex items-center justify-end gap-1">
            ${isMe ? '<span class="text-[11px] text-cohab-medium">Use "Minha conta"</span>' : `
            <button ${dis} type="button" onclick="openUserAccess('${p.id}')" title="Senha, 2FA e dispositivos" class="icon-btn"><i class="fa-solid fa-key"></i></button>
            <button ${dis} type="button" onclick="toggleUserActive('${p.id}', ${!p.ativo})" title="${p.ativo ? 'Desativar acesso' : 'Reativar acesso'}" class="icon-btn"><i class="fa-solid ${p.ativo ? 'fa-user-lock' : 'fa-user-check'}"></i></button>
            <button ${dis} type="button" onclick="deleteUser('${p.id}')" title="Excluir usuário" class="icon-btn hover:!text-red-600 hover:!bg-red-50"><i class="fa-regular fa-trash-can"></i></button>`}
          </div>
        </td>
      </tr>`;
  }).join('');
}

async function createUser(event) {
  event.preventDefault();
  const nome = $('newUserNome').value.trim();
  const email = $('newUserEmail').value.trim().toLowerCase();
  const role = $('newUserRole').value;
  const mode = $('newUserMode').value;
  if (!isEmailInstitucional(email)) { showToast(`${MSG_DOMINIO} O endereço precisa terminar exatamente em @${DOMINIO_INSTITUCIONAL}.`, 'error'); $('newUserEmail').focus(); return; }
  const btn = event.submitter;
  setButtonLoading(btn, true, 'Criando…');
  const res = await adminFn('create', { nome, email, role, mode });
  setButtonLoading(btn, false);
  if (!res) return;
  $('createUserForm').reset();
  syncRoleIcon($('newUserRole'));
  await loadAll();
  if (res.temp_password) showTempPassword(res.temp_password, `${nome} • ${email} • ${ROLE_LABELS[role]}`);
  else showToast(`Convite enviado para ${email}. ${nome} já está ativo como ${ROLE_LABELS[role]}.`);
}

let accessTargetId = null;
function openUserAccess(userId) {
  const p = state.profiles.find(x => x.id === userId);
  if (!p) return;
  accessTargetId = userId;
  $('userAccessName').textContent = p.nome || p.email;
  $('userAccessEmail').textContent = p.email;
  openModal('userAccessModal');
}

async function userAccessAction(action) {
  const p = state.profiles.find(x => x.id === accessTargetId);
  if (!p) return;
  const labels = {
    set_temp_password: ['Gerar senha temporária', `A senha atual de ${p.nome} deixará de funcionar. Continuar?`, 'Gerar senha'],
    reset_password: ['Enviar link por e-mail', `Enviar link de redefinição de senha para ${p.email}?`, 'Enviar link'],
    reset_mfa: ['Redefinir 2 etapas', `Remover a verificação em duas etapas de ${p.nome}? Confirme a identidade da pessoa antes.`, 'Redefinir'],
    revoke_devices: ['Remover dispositivos confiáveis', `${p.nome} precisará informar o código de 2 etapas novamente em todos os dispositivos.`, 'Remover']
  };
  const [title, msg, ok] = labels[action];
  closeModal('userAccessModal');
  openConfirmModal(title, msg, async () => {
    const res = await adminFn(action, { user_id: p.id });
    if (!res) return;
    if (action === 'set_temp_password') showTempPassword(res.temp_password, `${p.nome} • ${p.email}`);
    else showToast({ reset_password: 'Link enviado.', reset_mfa: '2 etapas redefinidas.', revoke_devices: 'Dispositivos confiáveis removidos.' }[action]);
    await loadAll();
  }, ok);
}

function showTempPassword(pwd, who) {
  $('tempPasswordValue').textContent = pwd;
  $('tempPasswordFor').textContent = who;
  $('tempPasswordCopyLabel').textContent = 'Copiar';
  openModal('tempPasswordModal');
}

async function copyTempPassword() {
  try {
    await navigator.clipboard.writeText($('tempPasswordValue').textContent);
    $('tempPasswordCopyLabel').textContent = 'Copiada!';
  } catch (_) {
    const r = document.createRange(); r.selectNodeContents($('tempPasswordValue'));
    const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    showToast('Selecionada. Use Ctrl+C para copiar.', 'info');
  }
}

function closeTempPassword() {
  $('tempPasswordValue').textContent = '';
  closeModal('tempPasswordModal');
}

async function setUserRole(userId, role, selectEl) {
  const p = state.profiles.find(x => x.id === userId);
  if (!p) return;
  const res = await dbRun(sb.from('profiles').update({ role }).eq('id', userId).select('id'));
  if (!res.ok || !res.data?.length) { if (res.ok) showToast('Alteração não permitida.', 'error'); selectEl.value = p.role; syncRoleIcon(selectEl); return; }
  showToast(`${p.nome} agora é ${ROLE_LABELS[role]}.`);
  await loadAll();
}

function toggleUserActive(userId, ativo) {
  const p = state.profiles.find(x => x.id === userId);
  if (!p) return;
  const run = async () => { if (await adminFn('set_active', { user_id: userId, ativo })) { showToast(`Acesso de ${p.nome} ${ativo ? 'reativado' : 'desativado'}.`); await loadAll(); } };
  if (ativo) run();
  else openConfirmModal('Desativar acesso', `${p.nome} será desconectado(a) e não poderá entrar até ser reativado(a). O histórico é mantido.`, run, 'Desativar');
}

function deleteUser(userId) {
  const p = state.profiles.find(x => x.id === userId);
  if (!p) return;
  openConfirmModal('Excluir usuário', `Excluir permanentemente ${p.nome} (${p.email})? Prefira "Desativar" se quiser manter a possibilidade de retorno.`, async () => {
    if (await adminFn('delete', { user_id: userId })) { showToast('Usuário excluído.'); await loadAll(); }
  }, 'Excluir');
}

// =============================================================================
// RENDER GERAL
// =============================================================================
function updateBadges() { /* contadores ficam apenas nos relatórios */ }

function refreshNiveis() { state.pautas.forEach(p => { p.nivel = calcNivel(p); }); }
function renderAll() {
  if (!state.user) return;
  refreshNiveis();
  updateBadges();
  // Renderiza somente a aba visível (desempenho) + calendário sempre atualizado
  if (currentTab === 'calendar') renderCalendar();
  if (currentTab === 'hierarchy') renderHierarchy();
  if (currentTab === 'completed') renderCompleted();
  if (currentTab === 'suggestions') renderSuggestions();
  if (currentTab === 'logs') renderLogs();
  if (currentTab === 'users') renderUsers();
  renderCrossMonthBanner();
}

// =============================================================================
// EXPORTAÇÕES (Excel, PNG e Relatório)
// =============================================================================
function getPresetDates(mode) {
  if (mode === 'WEEK') {
    const now = new Date();
    const sun = new Date(now); sun.setDate(now.getDate() - now.getDay());
    const sat = new Date(sun); sat.setDate(sun.getDate() + 6);
    return { start: toISODate(sun), end: toISODate(sat) };
  }
  const lastDay = new Date(currentYear, currentMonth + 1, 0).getDate();
  const mm = String(currentMonth + 1).padStart(2, '0');
  return { start: `${currentYear}-${mm}-01`, end: `${currentYear}-${mm}-${String(lastDay).padStart(2, '0')}` };
}

function setRangePreset(prefix, mode) {
  const { start, end } = getPresetDates(mode);
  $(`${prefix}StartDate`).value = start;
  $(`${prefix}EndDate`).value = end;
  if (prefix === 'report') generateEditorialReport();
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function openExcelExportModal() { setRangePreset('excel', 'MONTH'); openModal('excelExportModal'); }
function openPngExportModal() { setRangePreset('png', 'MONTH'); openModal('pngExportModal'); }

function validRange(startStr, endStr) {
  if (!startStr || !endStr || startStr > endStr) { showToast('Selecione um intervalo de datas válido.', 'error'); return false; }
  return true;
}

function exportToExcel(event) {
  event.preventDefault();
  const startStr = $('excelStartDate').value, endStr = $('excelEndDate').value;
  if (!validRange(startStr, endStr)) return;
  const items = state.pautas.filter(p => p.data >= startStr && p.data <= endStr)
    .sort((a, b) => a.data.localeCompare(b.data) || prioWeight(b) - prioWeight(a));
  // Neutraliza injeção de fórmulas (CSV/Excel injection)
  const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return escapeHTML(s); };
  const rowsHTML = !items.length
    ? `<tr><td colspan="10" style="padding:12px;text-align:center;color:#666;">Nenhuma pauta no período selecionado.</td></tr>`
    : items.map((p, i) => `
      <tr style="background:${i % 2 === 0 ? '#FFFFFF' : '#F8F8F8'};">
        <td style="padding:8px;border:1px solid #DDD;">${formatDateBR(p.data)}</td>
        <td style="padding:8px;border:1px solid #DDD;font-weight:bold;">${cell(p.titulo)}</td>
        <td style="padding:8px;border:1px solid #DDD;">${cell(CanaisCohab.nomes(p.canais).join(', ') || '-')}</td>
        <td style="padding:8px;border:1px solid #DDD;">${cell(p.editoria || '-')}</td>
        <td style="padding:8px;border:1px solid #DDD;">${cell(CanaisCohab.detalheFormatos(p.formatos || {}, p.canais) || p.formato || '-')}</td>
        <td style="padding:8px;border:1px solid #DDD;">${p.tipo === 'QUENTE' ? 'Pauta Quente' : 'Pauta Fria'}</td>
        <td style="padding:8px;border:1px solid #DDD;">${p.status === 'Publicado' ? '-' : PRIORITY_META[prioOf(p)].label}</td>
        <td style="padding:8px;border:1px solid #DDD;">${cell(p.status)}</td>
        <td style="padding:8px;border:1px solid #DDD;">${cell(formatAssigneesFull(p.responsavel) || '-')}</td>
        <td style="padding:8px;border:1px solid #DDD;">${cell(p.descricao || '')}</td>
      </tr>`).join('');
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="UTF-8" /></head>
    <body style="font-family:Arial,sans-serif;"><table>
      <tr><td colspan="10" style="background:#B84231;color:#FFF;font-size:15px;font-weight:bold;padding:12px;">COHAB MINAS &bull; Planejamento Editorial (${formatDateBR(startStr)} a ${formatDateBR(endStr)})</td></tr>
      <tr style="background:#333;color:#FFF;font-weight:bold;">
        ${['Data', 'Título da Pauta', 'Canais', 'Editoria', 'Formato', 'Classificação', 'Prioridade', 'Status', 'Designação', 'Briefing'].map(h => `<th style="padding:8px;border:1px solid #333;">${h}</th>`).join('')}
      </tr>${rowsHTML}
    </table></body></html>`;
  downloadBlob(new Blob(['﻿' + html], { type: 'application/vnd.ms-excel;charset=utf-8;' }), `planejamento_editorial_${startStr}_a_${endStr}.xls`);
  closeModal('excelExportModal');
  showToast('Planilha Excel exportada!');
}

function generateCalendarPNG(event) {
  event.preventDefault();
  const startStr = $('pngStartDate').value, endStr = $('pngEndDate').value;
  if (!validRange(startStr, endStr)) return;
  const [sy, sm, sd] = startStr.split('-').map(Number);
  const [ey, em, ed] = endStr.split('-').map(Number);
  const startDate = new Date(sy, sm - 1, sd), endDate = new Date(ey, em - 1, ed);
  if ((endDate - startDate) / 86400000 > 120) { showToast('Selecione no máximo 4 meses para a imagem.', 'error'); return; }

  const gridStart = new Date(startDate); gridStart.setDate(startDate.getDate() - startDate.getDay());
  const gridEnd = new Date(endDate); gridEnd.setDate(endDate.getDate() + (6 - endDate.getDay()));
  const days = [];
  for (let d = new Date(gridStart); d <= gridEnd; d.setDate(d.getDate() + 1)) days.push(new Date(d));

  const weeks = Math.max(1, Math.ceil(days.length / 7));
  const scale = 2, width = 1400, colW = (width - 80) / 7, headerH = 115, weekRowH = 175;
  const height = headerH + 40 + weeks * weekRowH + 40;
  const canvas = document.createElement('canvas');
  canvas.width = width * scale; canvas.height = height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  ctx.fillStyle = '#F5F5F5'; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#B84231'; ctx.fillRect(0, 0, width, 8);
  ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 8, width, headerH - 8);

  // Símbolo Cohab
  const mark = [[[48, 4], [8, 27], [48, 50]], [[52, 4], [92, 27], [52, 50]], [[6, 31], [6, 79], [46, 55]], [[94, 31], [94, 79], [54, 55]], [[8, 83], [48, 106], [48, 60]], [[92, 83], [52, 106], [52, 60]]];
  mark.forEach((tri, i) => {
    ctx.fillStyle = i === 3 ? '#B84231' : '#1F1F1F';
    ctx.beginPath();
    tri.forEach(([x, y], j) => { const px = 40 + x * 0.5, py = 30 + y * 0.5; j ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
    ctx.closePath(); ctx.fill();
  });

  ctx.fillStyle = '#333333'; ctx.font = '800 24px Inter, sans-serif';
  ctx.fillText('Planejamento Editorial • Cohab Minas', 104, 56);
  ctx.fillStyle = '#7A7A7A'; ctx.font = '600 14px Inter, sans-serif';
  ctx.fillText(`Assessoria de Comunicação Social  |  Período: ${formatDateBR(startStr)} a ${formatDateBR(endStr)}`, 104, 84);

  const weekNames = ['DOMINGO', 'SEGUNDA', 'TERÇA', 'QUARTA', 'QUINTA', 'SEXTA', 'SÁBADO'];
  const topY = headerH + 12;
  ctx.fillStyle = '#EAEAEA'; ctx.fillRect(40, topY, width - 80, 32);
  ctx.fillStyle = '#4A4A4A'; ctx.font = '800 11px Inter, sans-serif';
  weekNames.forEach((w, i) => ctx.fillText(w, 40 + i * colW + 12, topY + 20));

  days.forEach((d, idx) => {
    const col = idx % 7, row = Math.floor(idx / 7);
    const x = 40 + col * colW, y = topY + 32 + row * weekRowH;
    const iso = toISODate(d);
    const inRange = iso >= startStr && iso <= endStr;
    ctx.fillStyle = inRange ? '#FFFFFF' : '#EFEFEF'; ctx.fillRect(x, y, colW, weekRowH);
    ctx.strokeStyle = '#DCDCDC'; ctx.strokeRect(x, y, colW, weekRowH);
    ctx.fillStyle = inRange ? '#333333' : '#999999'; ctx.font = '800 13px Inter, sans-serif';
    ctx.fillText(String(d.getDate()), x + 10, y + 22);
    if (!inRange) return;

    const dayItems = state.pautas.filter(p => p.data === iso).sort(sortByPriority);
    let cursorY = y + 32;
    dayItems.slice(0, 3).forEach(item => {
      const st = STATUS_META[item.status] || STATUS_META['A Fazer'];
      const tp = TYPE_META[item.tipo] || TYPE_META.FRIA;
      const cardH = 40;
      ctx.fillStyle = '#FAFAFA'; ctx.fillRect(x + 8, cursorY, colW - 16, cardH);
      ctx.strokeStyle = '#E2E2E2'; ctx.strokeRect(x + 8, cursorY, colW - 16, cardH);
      ctx.fillStyle = st.dotHex; ctx.fillRect(x + 8, cursorY, 4, cardH);
      ctx.fillStyle = '#333333'; ctx.font = '700 10px Inter, sans-serif';
      ctx.fillText(item.titulo.length > 24 ? item.titulo.slice(0, 23) + '…' : item.titulo, x + 17, cursorY + 14);
      ctx.fillStyle = '#666666'; ctx.font = '600 9px Inter, sans-serif';
      const a = item.responsavel;
      const initials = a.length ? `${getPersonInitials(a[0])}${a.length > 1 ? ' +' + (a.length - 1) : ''}` : '';
      ctx.fillText(`${item.status}${item.status !== 'Publicado' ? ' • ' + PRIORITY_META[prioOf(item)].label : ''}${initials ? ' • ' + initials : ''}`, x + 17, cursorY + 30);
      ctx.fillStyle = tp.dotHex; ctx.beginPath(); ctx.arc(x + colW - 16, cursorY + 12, 3.5, 0, Math.PI * 2); ctx.fill();
      cursorY += cardH + 5;
    });
    if (dayItems.length > 3) {
      ctx.fillStyle = '#B84231'; ctx.font = '700 9px Inter, sans-serif';
      ctx.fillText(`+${dayItems.length - 3} pauta(s)`, x + 12, cursorY + 8);
    }
  });

  canvas.toBlob(blob => {
    if (!blob) return;
    downloadBlob(blob, `calendario_cohab_${startStr}_a_${endStr}.png`);
    closeModal('pngExportModal');
    showToast('Imagem PNG exportada!');
  }, 'image/png');
}

function openReportModal() {
  setRangePreset('report', 'MONTH');
  openModal('reportModal');
}

function generateEditorialReport(event) {
  if (event) event.preventDefault();
  const startStr = $('reportStartDate').value, endStr = $('reportEndDate').value;
  const container = $('reportOutputContainer');
  if (!startStr || !endStr) return;
  const items = state.pautas.filter(p => p.data >= startStr && p.data <= endStr).sort((a, b) => a.data.localeCompare(b.data));
  const total = items.length;
  const countBy = (fn) => items.reduce((acc, it) => { const k = fn(it); acc[k] = (acc[k] || 0) + 1; return acc; }, {});
  const byStatus = countBy(i => i.status || 'A Fazer');
  // cada formato conta uma vez por pauta (uma demanda pode ter vários formatos, em vários destinos)
  const byFormato = items.reduce((acc, it) => {
    const lista = Object.keys(it.formatos || {}).length ? [...new Set(Object.values(it.formatos).flat())] : [it.formato || 'Não definido'];
    lista.forEach(f => { acc[f] = (acc[f] || 0) + 1; });
    return acc;
  }, {});
  const byEditoria = countBy(i => i.editoria || 'Serviços');
  const byPessoa = items.reduce((acc, it) => { (it.responsavel.length ? it.responsavel : ['Sem designação']).forEach(n => { acc[n] = (acc[n] || 0) + 1; }); return acc; }, {});
  const quentes = items.filter(i => i.tipo === 'QUENTE').length;
  const frias = total - quentes;
  const publicados = byStatus['Publicado'] || 0;
  const taxa = total ? Math.round((publicados / total) * 100) : 0;
  const atrasadas = items.filter(i => i.status !== 'Publicado' && i.data < todayISO()).length;
  const emAndamento = items.filter(i => i.status !== 'Publicado').length;
  const dias = Math.max(1, Math.round((new Date(endStr) - new Date(startStr)) / 86400000) + 1);
  const mediaSemana = (total / (dias / 7)).toFixed(1).replace('.', ',');
  const hojeISO = todayISO();
  const em7 = toISODate(new Date(Date.now() + 7 * 86400000));
  const proximos = state.pautas.filter(p => p.status !== 'Publicado' && p.data >= hojeISO && p.data <= em7).length;
  const sugestoes = state.suggestions.length;

  const stopWords = new Set(['para', 'com', 'sobre', 'pela', 'pelo', 'das', 'dos', 'nos', 'nas', 'uma', 'uns', 'umas', 'que', 'por', 'como', 'mais', 'esta', 'este', 'essa', 'esse', 'entre', 'também', 'seus', 'suas']);
  const wordFreq = {};
  items.forEach(it => {
    `${it.titulo || ''} ${it.descricao || ''}`.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/)
      .filter(w => w.length > 3 && !stopWords.has(w)).forEach(w => { wordFreq[w] = (wordFreq[w] || 0) + 1; });
  });
  const topWords = Object.entries(wordFreq).sort((a, b) => b[1] - a[1]).slice(0, 20);

  const renderBars = (obj) => {
    const entries = Object.entries(obj).sort((a, b) => b[1] - a[1]);
    if (!entries.length) return `<p class="text-xs text-cohab-medium">Sem dados no período.</p>`;
    return entries.map(([label, count]) => {
      const pct = total ? Math.round((count / total) * 100) : 0;
      return `<div class="space-y-1"><div class="flex justify-between text-xs font-bold text-cohab-graphite"><span>${escapeHTML(label)}</span><span>${count} (${pct}%)</span></div>
        <div class="h-2 rounded-full bg-cohab-bg overflow-hidden"><div class="h-full bg-cohab-terracotta rounded-full" style="width:${pct}%"></div></div></div>`;
    }).join('');
  };

  container.innerHTML = `
    <div class="bg-surface rounded-2xl border border-cohab-border p-5 space-y-5">
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-cohab-border">
        <div>
          <span class="text-[10px] font-extrabold uppercase tracking-wider text-cohab-terracotta">Relatório Executivo • Ascom Cohab Minas</span>
          <h4 class="text-lg font-extrabold text-cohab-graphiteDark">Período: ${formatDateBR(startStr)} a ${formatDateBR(endStr)}</h4>
        </div>
        <span class="text-xs font-bold text-cohab-medium">Emitido por ${escapeHTML(state.profile?.nome || '')} em ${new Date().toLocaleDateString('pt-BR')}</span>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-5 gap-3">
        <div class="p-3.5 rounded-xl bg-cohab-bg border border-cohab-border"><div class="text-[11px] font-bold text-cohab-medium">Total</div><div class="text-2xl font-extrabold text-cohab-graphiteDark mt-1">${total}</div></div>
        <div class="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200"><div class="text-[11px] font-bold text-emerald-800">Publicados</div><div class="text-2xl font-extrabold text-emerald-700 mt-1">${publicados} <span class="text-xs">(${taxa}%)</span></div></div>
        <div class="p-3.5 rounded-xl bg-red-50 border border-red-200"><div class="text-[11px] font-bold text-red-800">Pautas Quentes</div><div class="text-2xl font-extrabold text-red-600 mt-1">${quentes}</div></div>
        <div class="p-3.5 rounded-xl bg-sky-50 border border-sky-200"><div class="text-[11px] font-bold text-sky-800">Pautas Frias</div><div class="text-2xl font-extrabold text-sky-600 mt-1">${frias}</div></div>
        <div class="p-3.5 rounded-xl bg-amber-50 border border-amber-200"><div class="text-[11px] font-bold text-amber-800">Atrasadas</div><div class="text-2xl font-extrabold text-amber-700 mt-1">${atrasadas}</div></div>
      </div>
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div class="p-3.5 rounded-xl bg-cohab-bg border border-cohab-border"><div class="text-[11px] font-bold text-cohab-medium">Em andamento</div><div class="text-2xl font-extrabold text-cohab-graphiteDark mt-1">${emAndamento}</div></div>
        <div class="p-3.5 rounded-xl bg-cohab-bg border border-cohab-border"><div class="text-[11px] font-bold text-cohab-medium">Média por semana</div><div class="text-2xl font-extrabold text-cohab-graphiteDark mt-1">${mediaSemana}</div></div>
        <div class="p-3.5 rounded-xl bg-cohab-bg border border-cohab-border"><div class="text-[11px] font-bold text-cohab-medium">Próximos 7 dias <span class="font-normal">(a partir de hoje)</span></div><div class="text-2xl font-extrabold text-cohab-graphiteDark mt-1">${proximos}</div></div>
        <div class="p-3.5 rounded-xl bg-cohab-bg border border-cohab-border"><div class="text-[11px] font-bold text-cohab-medium">Sugestões no banco</div><div class="text-2xl font-extrabold text-cohab-graphiteDark mt-1">${sugestoes}</div></div>
      </div>
      <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4">
        <div class="p-4 rounded-xl border border-cohab-border space-y-2.5"><h5 class="text-xs font-extrabold uppercase tracking-wider text-cohab-graphite">Por Status</h5>${renderBars(byStatus)}</div>
        <div class="p-4 rounded-xl border border-cohab-border space-y-2.5"><h5 class="text-xs font-extrabold uppercase tracking-wider text-cohab-graphite">Por Formato</h5>${renderBars(byFormato)}</div>
        <div class="p-4 rounded-xl border border-cohab-border space-y-2.5"><h5 class="text-xs font-extrabold uppercase tracking-wider text-cohab-graphite">Por Editoria</h5>${renderBars(byEditoria)}</div>
        <div class="p-4 rounded-xl border border-cohab-border space-y-2.5"><h5 class="text-xs font-extrabold uppercase tracking-wider text-cohab-graphite">Por Responsável</h5>${renderBars(byPessoa)}</div>
      </div>
      <div class="p-4 rounded-xl border border-cohab-border">
        <h5 class="text-xs font-extrabold uppercase tracking-wider text-cohab-graphite mb-2.5">Palavras mais frequentes</h5>
        <div class="flex flex-wrap gap-2">
          ${!topWords.length ? '<span class="text-xs text-cohab-medium">Nenhuma palavra relevante no período.</span>'
            : topWords.map(([w, c]) => `<span class="px-2.5 py-1 rounded-lg bg-cohab-bg border border-cohab-border text-xs font-bold text-cohab-graphite">${escapeHTML(w)} <span class="text-cohab-terracotta">(${c})</span></span>`).join('')}
        </div>
      </div>
    </div>`;
}

function reportDocument(content) {
  const css = new URL('assets/css/app.css', window.location.href).href;
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório Editorial - Cohab Minas</title><link rel="stylesheet" href="${css}"></head><body class="p-6 bg-surface font-sans text-cohab-graphite">${content}</body></html>`;
}

function printEditorialReport() {
  const win = window.open('', '_blank');
  if (!win) { showToast('Permita pop-ups para imprimir.', 'error'); return; }
  win.opener = null;
  win.document.write(reportDocument($('reportOutputContainer').innerHTML));
  win.document.close();
  let printed = false;
  const doPrint = () => { if (printed) return; printed = true; try { win.focus(); win.print(); } catch (_) { /* noop */ } };
  win.onload = doPrint;
  setTimeout(doPrint, 900);
}

function downloadReportHTML() {
  const startStr = $('reportStartDate').value, endStr = $('reportEndDate').value;
  // Versão autônoma: embute o CSS
  fetch('assets/css/app.css').then(r => r.text()).then(css => {
    const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="UTF-8"><title>Relatório Editorial - Cohab Minas</title><style>${css.replace(/url\([^)]*\)/g, 'none')}</style></head><body class="p-6 bg-neutral-100" style="font-family:Inter,Arial,sans-serif">${$('reportOutputContainer').innerHTML}</body></html>`;
    downloadBlob(new Blob([html], { type: 'text/html;charset=utf-8;' }), `relatorio_editorial_${startStr}_a_${endStr}.html`);
  }).catch(() => showToast('Não foi possível gerar o arquivo.', 'error'));
}

// =============================================================================
// ATALHOS DE TECLADO
// =============================================================================
function isTyping(el) {
  return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!$('idleModal').classList.contains('hidden')) { resetIdleTimer(true); return; }
    const m = topOpenModal();
    if (m) { if (m.hasAttribute('data-sticky')) { e.preventDefault(); return; } m.id === 'confirmModal' ? closeConfirmModal() : closeModal(m.id); e.preventDefault(); return; }
    closeAllDropdowns();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !$('pautaModal').classList.contains('hidden')) {
    e.preventDefault();
    if (!$('pautaFieldset').disabled) $('pautaForm').requestSubmit();
    return;
  }
  if (!state.user || isTyping(document.activeElement) || topOpenModal() || e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key.toLowerCase();
  if (k === 'n' && can.edit()) { e.preventDefault(); openPautaModal(); }
  else if (e.key === '/') { e.preventDefault(); openSearchOverlay(true); }
  else if (k === 't') { goToToday(); }
  else if (e.key === 'ArrowLeft' && currentTab === 'calendar') stepMonth(-1);
  else if (e.key === 'ArrowRight' && currentTab === 'calendar') stepMonth(1);
  else if (/^[1-6]$/.test(e.key)) {
    const order = ['calendar', 'suggestions', 'hierarchy', 'completed', 'logs', 'users'];
    switchTab(order[parseInt(e.key, 10) - 1]);
  }
});

// =============================================================================
// INICIALIZAÇÃO
// =============================================================================
function initApp() {
  $('confirmCancelBtn').onclick = closeConfirmModal;
  $('confirmAcceptBtn').onclick = async () => {
    const cb = confirmCallback;
    closeConfirmModal();
    if (typeof cb === 'function') await cb();
  };

  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-dropdown-root]')) closeAllDropdowns();
  });

  // Fecha modais ao clicar no fundo
  document.querySelectorAll('[data-modal]').forEach(m => {
    m.addEventListener('mousedown', (e) => {
      if (e.target === m && !m.hasAttribute('data-sticky')) m.id === 'confirmModal' ? closeConfirmModal() : closeModal(m.id);
    });
  });

  $('loginForm').addEventListener('submit', handleLogin);
  $('mfaForm').addEventListener('submit', handleMfaLogin);
  $('forgotForm').addEventListener('submit', handleForgot);
  $('setPasswordForm').addEventListener('submit', handleSetPassword);
  $('loginPassword').addEventListener('keyup', (e) => {
    $('capsLockHint').classList.toggle('hidden', !(e.getModifierState && e.getModifierState('CapsLock')));
  });
  $('mfaCode').addEventListener('input', (e) => {
    e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
    if (e.target.value.length === 6) $('mfaForm').requestSubmit();
  });
  $('loginRemember').checked = localStorage.getItem(REMEMBER_KEY) === '1';

  const layoutKey = () => `${window.matchMedia('(max-width: 767px)').matches}-${window.matchMedia('(min-width: 1280px)').matches}`;
  let lastLayout = layoutKey();
  window.addEventListener('resize', () => {
    const now = layoutKey();
    if (now !== lastLayout && state.user && currentTab === 'calendar') { lastLayout = now; renderCalendar(); }
  });

  $('pautaData').addEventListener('input', updateModalPriority);
  document.querySelectorAll('input[name="pautaTipo"]').forEach(r => r.addEventListener('change', updateModalPriority));
  $('pautaData').addEventListener('change', updateModalPriority);

  // Virada do dia: prioridades e "hoje" se atualizam sozinhos
  let lastDay = todayISO();
  setInterval(() => { const d = todayISO(); if (d !== lastDay) { lastDay = d; if (state.user) renderAll(); } }, 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && todayISO() !== lastDay) { lastDay = todayISO(); if (state.user) renderAll(); } });

  // Botão "Voltar" do navegador/celular nas telas de acesso: volta ao login em vez de sair do app
  window.addEventListener('popstate', () => {
    if (!$('authScreen').classList.contains('hidden')) {
      const visible = document.querySelector('[data-auth-step]:not(.hidden)')?.dataset.authStep;
      if (visible && visible !== 'login' && visible !== 'setpw') { authHistoryPushed = false; showAuthStep('login', { fromHistory: true }); }
    }
  });

  applyTheme(currentTheme());
  syncMonthSelectors();
  bootAuth();
}

window.addEventListener('DOMContentLoaded', initApp);
