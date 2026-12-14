/* =============================================================================
 * Aba Sugestões • Respostas recebidas (portal público) + Envios e agendamentos
 * Ascom Cohab Minas — v3.0
 *
 * Usa o cliente e os utilitários do app.js (sb, state, escapeHTML, showToast…).
 * Toda autorização é do banco (RLS + RPCs com is_admin) e da Edge Function
 * "disparos" (sessão + papel). Nada aqui envia e-mail diretamente.
 * ============================================================================= */
(function () {
  'use strict';

  const h = (s) => escapeHTML(s);
  const A = () => window.AgendaCohab;
  const TZ = 'America/Sao_Paulo';
  const PANE_KEY = 'cohab-sug-pane';
  const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;

  const TIPO = {
    agenda: { label: 'Agenda futura', icon: 'fa-regular fa-calendar' },
    realizada: { label: 'Ação realizada', icon: 'fa-regular fa-circle-check' },
    outra: { label: 'Outra pauta', icon: 'fa-regular fa-lightbulb' },
  };
  const STATUS = {
    nova: { label: 'Nova', cls: 'rs-nova' },
    em_analise: { label: 'Em análise', cls: 'rs-analise' },
    encaminhada: { label: 'Encaminhada', cls: 'rs-encaminhada' },
    convertida: { label: 'Convertida', cls: 'rs-convertida' },
    arquivada: { label: 'Arquivada', cls: 'rs-arquivada' },
    sugestao: { label: 'Virou sugestão', cls: 'rs-convertida' },
  };
  const EVENTO = {
    recebida: 'Recebida', status: 'Status alterado', encaminhada: 'Encaminhada', convertida: 'Convertida em pauta',
    nota: 'Anotação interna', complemento_solicitado: 'Complemento solicitado', sugestao: 'Transformada em sugestão',
  };
  const CAMP_STATUS = {
    rascunho: { label: 'Rascunho', cls: 'cs-rascunho' }, ativa: { label: 'Ativo', cls: 'cs-ativa' },
    pausada: { label: 'Pausado', cls: 'cs-pausada' }, concluida: { label: 'Concluído', cls: 'cs-concluida' },
    cancelada: { label: 'Cancelado', cls: 'cs-cancelada' }, erro: { label: 'Erro', cls: 'cs-erro' },
  };
  const EXEC_STATUS = {
    processando: 'Processando', concluida: 'Concluída', parcial: 'Parcial (com falhas)', erro: 'Erro', ignorada: 'Não enviada (ocorrência perdida)',
  };
  const ENVIO_STATUS = {
    pendente: { label: 'Na fila', cls: 'es-pendente' }, enviando: { label: 'Enviando', cls: 'es-pendente' },
    aceito: { label: 'Aceito pelo provedor', cls: 'es-aceito' }, falha: { label: 'Falha temporária', cls: 'es-falha' },
    falha_definitiva: { label: 'Falha', cls: 'es-erro' }, incerto: { label: 'Incerto — verificar', cls: 'es-falha' },
  };
  const DEFAULT_ASSUNTO = 'Compartilhe as agendas e pautas do seu setor | Cohab Minas';
  const DEFAULT_CORPO = 'Olá!\n\nA Assessoria de Comunicação Social convida você a compartilhar as agendas, atividades e informações relevantes do seu setor. Sempre que possível, informe as ações futuras com uma semana de antecedência. Você também pode encaminhar ações já realizadas e sugestões de pauta.\n\n[BOTAO]\n\nO formulário é rápido e não exige login.\n\nAgradecemos a colaboração!\nAssessoria de Comunicação Social | Cohab Minas';
  const DEFAULT_BOTAO = 'Compartilhar agenda ou pauta';
  const BOTAO_RE = /\[BOTAO(?::([^\]\n]{1,60}))?\]/;
  // o corpo salvo continua sendo um texto só; o painel separa "antes do botão", "texto do botão" e "depois do botão"
  function splitCorpo(corpo) {
    const t = String(corpo || '').replace(/\r\n?/g, '\n');
    const m = t.match(BOTAO_RE);
    if (!m) return { antes: t.trim(), botao: DEFAULT_BOTAO, depois: '' };
    return { antes: t.slice(0, m.index).trim(), botao: (m[1] || '').trim() || DEFAULT_BOTAO, depois: t.slice(m.index + m[0].length).trim() };
  }
  function joinCorpo(antes, botao, depois) {
    const b = String(botao || '').replace(/[\[\]\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    const tag = !b || b === DEFAULT_BOTAO ? '[BOTAO]' : `[BOTAO:${b}]`;
    return [String(antes || '').trim(), tag, String(depois || '').trim()].filter(Boolean).join('\n\n');
  }

  const M = {
    pane: (() => { try { return localStorage.getItem(PANE_KEY) || 'ideias'; } catch (e) { return 'ideias'; } })(),
    respostas: [], loadedRespostas: false, loadingRespostas: false,
    f: { q: '', tipo: '', status: '', de: '', ate: '' },
    camp: [], contatos: [], grupos: [], membros: [], dest: [], setores: [], lastExec: {},
    loadedEnvios: false, enviosSub: 'campanhas', provider: null, contatoQ: '',
    cfg: { coletivo: true, cc: ['acs@cohab.mg.gov.br'], reply_to: 'acs@cohab.mg.gov.br' },
    openId: null,
  };

  // ------------------------------------------------------------------ helpers
  const isAdmin = () => can.admin();
  const portalUrl = (token) => {
    const base = window.location.origin + window.location.pathname.replace(/[^/]*$/, '');
    return `${base}pautas/${token ? `?c=${encodeURIComponent(token)}` : ''}`;
  };
  const fmtInst = (iso) => iso ? A().formatInstant(new Date(iso).getTime(), TZ) : '—';
  const chip = (label, cls, icon) => `<span class="rs-chip ${cls}">${icon ? `<i class="${icon}" aria-hidden="true"></i>` : ''}${h(label)}</span>`;
  const linkify = (text) => h(text).replace(/https?:\/\/[^\s<]+/g, (u) => {
    const clean = u.replace(/[),.;:!?]+$/, ''); const rest = u.slice(clean.length);
    return `<a href="${clean}" target="_blank" rel="noopener noreferrer nofollow" class="rs-link">${clean}</a>${rest}`;
  });
  const safeUrl = (u) => { try { const x = new URL(u); return ['http:', 'https:'].includes(x.protocol) ? x.toString() : null; } catch (e) { return null; } };
  const profName = (id) => state.profiles.find((p) => p.id === id)?.nome || '—';

  async function callDisparos(action, payload = {}, opts = {}) {
    try {
      const { data, error } = await sb.functions.invoke(CFG.DISPAROS_FUNCTION || 'disparos', { body: { action, ...payload } });
      if (error) {
        let msg = error.message, code;
        try { const ctx = await error.context?.json(); if (ctx?.error) { msg = ctx.error; code = ctx.code; } } catch (_) { /* noop */ }
        if (/Failed to send|fetch/i.test(msg)) msg = 'Serviço de envios indisponível no momento. Tente novamente.';
        if (!opts.silent) showToast(msg, 'error');
        return { ok: false, error: msg, code };
      }
      return { ok: true, data };
    } catch (e) {
      const msg = translateError(e);
      if (!opts.silent) showToast(msg, 'error');
      return { ok: false, error: msg };
    }
  }

  // ------------------------------------------------------------------ modal genérico
  function openM(html, wide) {
    const box = $('ascomModalBox');
    box.className = `bg-surface rounded-2xl shadow-2xl w-full ${wide ? 'max-w-4xl' : 'max-w-3xl'} border border-cohab-border my-6 flex flex-col max-h-[calc(100vh-3rem)]`;
    box.innerHTML = html;
    openModal('ascomModal');
    box.querySelectorAll('textarea[data-autogrow]').forEach((t) => requestAnimationFrame(() => autoGrow(t)));
  }
  function closeM() { closeModal('ascomModal'); M.openId = null; }
  function modalHead(title, sub) {
    return `<div class="flex items-start justify-between gap-3 p-5 border-b border-cohab-border shrink-0">
      <div class="min-w-0"><h3 id="ascomModalTitle" class="text-base sm:text-lg font-extrabold text-cohab-graphiteDark break-words">${title}</h3>
      ${sub ? `<div class="text-xs text-cohab-medium mt-1">${sub}</div>` : ''}</div>
      <button type="button" onclick="AscomInbox.closeModal()" class="w-9 h-9 rounded-xl hover:bg-cohab-bg text-cohab-medium shrink-0" aria-label="Fechar"><i class="fa-solid fa-xmark"></i></button></div>`;
  }

  // ------------------------------------------------------------------ shell / navegação
  function renderShell() {
    if (!can.adminRole() && M.pane === 'envios') M.pane = 'ideias';
    document.querySelectorAll('[data-sug-pane]').forEach((b) => {
      const on = b.dataset.sugPane === M.pane;
      b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['ideias', 'respostas', 'envios'].forEach((p) => $(`sugPane-${p}`)?.classList.toggle('hidden', p !== M.pane));
    if (M.pane === 'respostas') { if (!M.loadedRespostas) loadRespostas(); else renderInbox(); }
    if (M.pane === 'envios') { if (!M.loadedEnvios) loadEnvios(); else renderEnvios(); }
    updateBadge();
    if (can.adminRole()) loadNotifs();
  }
  function setPane(p) {
    M.pane = p; try { localStorage.setItem(PANE_KEY, p); } catch (e) { /* ignore */ }
    renderShell();
  }
  function updateBadge() {
    const n = M.respostas.filter((r) => r.status === 'nova' && !r.visualizada_em).length;
    const b = $('sugNovasBadge');
    if (b) { b.textContent = n > 99 ? '99+' : String(n); b.classList.toggle('hidden', !n); b.setAttribute('aria-label', `${n} novas`); }
    renderNotifBadge();
  }

  // ================================================================== AVISOS (sino) — só administradores
  function ensureProvider() {
    if (M.provider || M.providerLoading || !can.adminRole()) return;
    M.providerLoading = true;
    callDisparos('status', {}, { silent: true }).then((r) => {
      M.providerLoading = false;
      M.provider = r.ok ? r.data : { configurado: false, erro: r.error };
      if (M.pane === 'envios' && currentTab === 'suggestions') renderEnvios();
      renderNotifBadge(); if (M.notifOpen) renderNotifs();
    });
  }
  async function loadNotifs() {
    if (!can.adminRole() || M.notifLoading) return;
    M.notifLoading = true;
    const desde = new Date(Date.now() - 7 * 864e5).toISOString();
    const [st, ex, prox] = await Promise.all([
      sb.from('setores').select('id').eq('sugerido', true).limit(200),
      sb.from('campanha_execucoes').select('id,campanha_id,status,falhas,created_at').neq('tipo', 'teste').gte('created_at', desde).order('created_at', { ascending: false }).limit(50),
      sb.from('campanhas').select('id,assunto,next_run_at').eq('status', 'ativa').order('next_run_at').limit(50),
    ]);
    M.notifLoading = false;
    M.notif = {
      setores: st.error ? 0 : (st.data || []).length,
      falhas: ex.error ? [] : (ex.data || []).filter((x) => x.status === 'erro' || (x.falhas || 0) > 0),
      proximo: prox.error ? null : (prox.data || []).filter((x) => x.next_run_at).sort((x, y) => String(x.next_run_at).localeCompare(String(y.next_run_at)))[0] || null,
    };
    ensureProvider();
    renderNotifBadge(); if (M.notifOpen) renderNotifs();
  }
  function notifCount() {
    const n = M.notif || { setores: 0, falhas: [] };
    const novas = M.respostas.filter((r) => r.status === 'nova' && !r.visualizada_em).length;
    return novas + n.setores + n.falhas.length + (M.provider && !M.provider.configurado ? 1 : 0);
  }
  function renderNotifBadge() {
    const b = $('sugNotifBadge'); if (!b) return;
    const n = can.adminRole() ? notifCount() : 0;
    b.textContent = n > 99 ? '99+' : String(n); b.classList.toggle('hidden', !n);
    $('sugNotifBtn')?.setAttribute('aria-label', n ? `Avisos do sistema: ${n} pendente(s)` : 'Avisos do sistema');
  }
  function notifItem(icon, title, text, opts = {}) {
    const cls = `notif-item ${opts.tone === 'alert' ? 'is-alert' : opts.tone === 'ok' ? 'is-ok' : ''}`;
    const inner = `<span class="ni-ic"><i class="fa-solid ${icon}"></i></span><span class="min-w-0"><strong>${title}</strong>${text}</span>`;
    return opts.go ? `<button type="button" class="${cls}" onclick="AscomInbox.notifGo('${opts.go}')">${inner}</button>` : `<div class="${cls}">${inner}</div>`;
  }
  function renderNotifs() {
    const panel = $('sugNotifPanel'); if (!panel) return;
    const n = M.notif || { setores: 0, falhas: [], proximo: null };
    const novas = M.respostas.filter((r) => r.status === 'nova' && !r.visualizada_em).length;
    const p = M.provider;
    const pend = [];
    if (novas) pend.push(notifItem('fa-inbox', `${novas} resposta(s) nova(s)`, 'Chegaram pelo formulário e ainda não foram abertas.', { tone: 'alert', go: 'respostas' }));
    if (n.setores) pend.push(notifItem('fa-sitemap', `${n.setores} gerência(s) para aprovar`, 'Alguém adicionou um setor que não estava na lista do formulário.', { tone: 'alert', go: 'setores' }));
    if (n.falhas.length) pend.push(notifItem('fa-triangle-exclamation', `${n.falhas.length} envio(s) com falha nos últimos 7 dias`, 'Abra o histórico do e-mail para ver quem não recebeu e reenviar.', { tone: 'alert', go: 'campanhas' }));
    if (p && !p.configurado) pend.push(notifItem('fa-plug-circle-xmark', 'Conta de envio desconectada', 'Os e-mails programados não saem até a conta de envio ser conectada.', { tone: 'alert', go: 'campanhas' }));
    const sist = [];
    sist.push(n.proximo
      ? notifItem('fa-calendar-check', 'Próximo envio programado', `${h(fmtInst(n.proximo.next_run_at))} · ${h(n.proximo.assunto)}`, { go: 'campanhas' })
      : notifItem('fa-calendar', 'Nenhum envio programado', 'Ative o e-mail padrão em Envios para ele sair sozinho.', { go: 'campanhas' }));
    if (!p) sist.push(notifItem('fa-circle-notch fa-spin', 'Serviço de e-mail', 'Verificando…'));
    else if (p.configurado) sist.push(notifItem('fa-circle-check', 'Serviço de e-mail funcionando', `Remetente: ${h(p.remetente || '')}. Plano gratuito: até 300 e-mails por dia.`, { tone: 'ok' }));
    const dicas = [
      notifItem('fa-circle-info', 'Como funcionam os envios', `O servidor envia no horário programado (Brasília), mesmo com os computadores desligados. ${h(modoTexto())}`),
      notifItem('fa-circle-info', '“Aceito” no histórico', 'Quer dizer que o serviço de e-mail recebeu a mensagem. Não garante que ela não caiu no spam de quem recebeu.'),
      notifItem('fa-circle-info', 'Respostas e gerências', 'O que as pessoas enviam pelo formulário aparece em Formulários. Setores novos só entram na lista depois de aprovados.'),
    ];
    panel.innerHTML = `<div class="flex items-center justify-between gap-2 px-2.5 pt-1.5 pb-1">
        <p class="font-extrabold text-sm text-cohab-graphite">Avisos do sistema</p>
        <button type="button" onclick="AscomInbox.toggleNotifs(false)" class="w-8 h-8 rounded-lg hover:bg-cohab-bg text-cohab-medium" aria-label="Fechar avisos"><i class="fa-solid fa-xmark"></i></button></div>
      <p class="notif-sep">Pendências</p>
      ${pend.length ? pend.join('') : notifItem('fa-check', 'Tudo em dia', 'Nenhuma pendência agora.', { tone: 'ok' })}
      <p class="notif-sep">Situação</p>${sist.join('')}
      <p class="notif-sep">Sobre o sistema</p>${dicas.join('')}`;
  }
  function toggleNotifs(force) {
    const panel = $('sugNotifPanel'); if (!panel) return;
    M.notifOpen = typeof force === 'boolean' ? force : panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !M.notifOpen);
    $('sugNotifBtn')?.setAttribute('aria-expanded', M.notifOpen ? 'true' : 'false');
    if (M.notifOpen) { renderNotifs(); loadNotifs(); }
  }
  function notifGo(dest) {
    toggleNotifs(false);
    if (dest === 'respostas') { setPane('respostas'); return; }
    M.enviosSub = dest === 'setores' ? 'setores' : 'campanhas';
    setPane('envios');
  }
  document.addEventListener('click', (ev) => {
    if (!M.notifOpen) return;
    if (ev.target.closest('#sugNotifPanel') || ev.target.closest('#sugNotifBtn')) return;
    toggleNotifs(false);
  });
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && M.notifOpen) { toggleNotifs(false); $('sugNotifBtn')?.focus(); } });

  // chamado pelo app.js após cada recarga (inclui eventos em tempo real)
  function onReload() {
    if (!state.user) return;
    loadRespostas(true);
    if (M.loadedEnvios && can.adminRole()) loadEnvios(true); else if (can.adminRole()) loadNotifs();
  }

  // ================================================================== RESPOSTAS
  async function loadRespostas(silent) {
    if (M.loadingRespostas) return;
    M.loadingRespostas = true;
    const { data, error } = await sb.from('pautas_recebidas')
      .select('id,tipo,titulo,nome,setor,email,data_atividade,hora_atividade,local,campanha_id,enviado_em,status,responsavel_id,orientacao,pauta_id,visualizada_em')
      .order('enviado_em', { ascending: false }).limit(500);
    M.loadingRespostas = false;
    if (error) { if (!silent) showToast(translateError(error), 'error'); return; }
    M.respostas = data || [];
    M.loadedRespostas = true;
    if (can.adminRole() && !M.camp.length) {
      const c = await sb.from('campanhas').select('id,nome').limit(500);
      if (!c.error) M.campNames = Object.fromEntries((c.data || []).map((x) => [x.id, x.nome]));
    }
    updateBadge();
    if (M.pane === 'respostas' && currentTab === 'suggestions') renderInbox();
    if (M.openId && !$('ascomModal').classList.contains('hidden') && $('ascomModal').dataset.kind === 'resposta') openResposta(M.openId, true);
  }

  function filtered() {
    const q = stripAccents(M.f.q.trim().toLowerCase());
    return M.respostas.filter((r) => {
      if (M.f.tipo && r.tipo !== M.f.tipo) return false;
      if (M.f.status && r.status !== M.f.status) return false;
      const d = String(r.enviado_em).slice(0, 10);
      const dLocal = new Date(r.enviado_em).toLocaleDateString('sv-SE', { timeZone: TZ }) || d;
      if (M.f.de && dLocal < M.f.de) return false;
      if (M.f.ate && dLocal > M.f.ate) return false;
      if (q) {
        const hay = stripAccents(`${r.titulo} ${r.nome} ${r.email} ${r.setor}`.toLowerCase());
        if (!q.split(/\s+/).every((t) => hay.includes(t))) return false;
      }
      return true;
    });
  }

  function origem(r) {
    if (!r.campanha_id) return 'Portal público';
    return M.campNames?.[r.campanha_id] || M.camp.find((c) => c.id === r.campanha_id)?.nome || 'Campanha de e-mail';
  }

  function renderInbox() {
    const pane = $('sugPane-respostas');
    if (!pane) return;
    if (!pane.dataset.built) {
      pane.dataset.built = '1';
      pane.innerHTML = `<div class="bg-surface rounded-2xl shadow-2xs border border-cohab-border p-5">
        <div class="pb-4 border-b border-cohab-border flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <h2 class="text-base sm:text-lg font-extrabold text-cohab-graphite flex items-center gap-2"><i class="fa-solid fa-inbox text-cohab-terracotta"></i> Formulários: respostas recebidas</h2>
            <p class="text-xs text-cohab-medium mt-0.5">Todas as pautas enviadas pelos setores no formulário, visíveis para toda a equipe. As mais recentes aparecem primeiro.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <button type="button" onclick="AscomInbox.copyPortal()" class="rs-btn"><i class="fa-regular fa-copy"></i> Copiar link do formulário</button>
            <a href="${h(portalUrl())}" target="_blank" rel="noopener" class="rs-btn"><i class="fa-solid fa-arrow-up-right-from-square"></i> Abrir formulário</a>
            <button type="button" onclick="AscomInbox.refresh()" class="rs-btn" aria-label="Recarregar respostas"><i class="fa-solid fa-rotate-right"></i> Atualizar</button>
          </div>
        </div>
        <div class="mt-4 grid grid-cols-2 md:grid-cols-12 gap-2.5">
          <div class="col-span-2 md:col-span-4 relative"><label for="rsQ" class="sr-only">Buscar</label>
            <i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-cohab-medium text-xs"></i>
            <input id="rsQ" type="search" placeholder="Buscar por título, nome, e-mail ou setor" class="input-base pl-8" /></div>
          <div class="md:col-span-2"><label for="rsTipo" class="sr-only">Tipo</label><select id="rsTipo" class="input-base cursor-pointer"><option value="">Todos os tipos</option>${Object.entries(TIPO).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('')}</select></div>
          <div class="md:col-span-2"><label for="rsStatus" class="sr-only">Status</label><select id="rsStatus" class="input-base cursor-pointer"><option value="">Todos os status</option>${Object.entries(STATUS).map(([k, t]) => `<option value="${k}">${t.label}</option>`).join('')}</select></div>
          <div class="md:col-span-2"><label for="rsDe" class="sr-only">Enviadas a partir de</label><input id="rsDe" type="date" class="input-base" title="Enviadas a partir de" /></div>
          <div class="md:col-span-2"><label for="rsAte" class="sr-only">Enviadas até</label><input id="rsAte" type="date" class="input-base" title="Enviadas até" /></div>
        </div>
        <div id="rsList" class="mt-4 space-y-2"></div>
      </div>`;
      const bindF = (id, key, ev = 'input') => $(id).addEventListener(ev, (e) => { M.f[key] = e.target.value; renderInboxList(); });
      bindF('rsQ', 'q'); bindF('rsTipo', 'tipo', 'change'); bindF('rsStatus', 'status', 'change'); bindF('rsDe', 'de', 'change'); bindF('rsAte', 'ate', 'change');
    }
    renderInboxList();
  }

  function renderInboxList() {
    const list = $('rsList');
    if (!list) return;
    const items = filtered();
    if (!M.loadedRespostas) { list.innerHTML = '<div class="p-8 text-center text-xs text-cohab-medium"><i class="fa-solid fa-circle-notch fa-spin mr-1"></i> Carregando…</div>'; return; }
    if (!items.length) {
      const any = M.respostas.length;
      list.innerHTML = `<div class="bg-cohab-bg/50 rounded-2xl border border-dashed border-cohab-border">${emptyState('fa-inbox', any ? 'Nenhuma resposta com esses filtros.' : 'Nenhuma resposta recebida ainda.', any ? 'Ajuste a busca ou os filtros.' : 'Compartilhe o link do formulário com os setores.')}</div>`;
      return;
    }
    list.innerHTML = items.map((r) => {
      const nova = r.status === 'nova' && !r.visualizada_em;
      const t = TIPO[r.tipo] || TIPO.outra;
      const st = STATUS[r.status] || STATUS.nova;
      return `<button type="button" onclick="AscomInbox.open('${r.id}')" class="rs-row ${nova ? 'is-new' : ''}">
        <span class="rs-dot" aria-hidden="true"></span>
        <span class="min-w-0 flex-1 text-left">
          <span class="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span class="rs-title">${h(r.titulo)}</span>${nova ? '<span class="sr-only">(nova)</span>' : ''}
          </span>
          <span class="rs-meta">
            <span><i class="fa-regular fa-user"></i>${h(r.nome)} · ${h(r.setor)}</span>
            <span><i class="fa-regular fa-paper-plane"></i>Enviada em ${h(fmtInst(r.enviado_em))}</span>
            ${r.data_atividade ? `<span><i class="fa-regular fa-calendar"></i>Atividade: ${h(formatDateBR(r.data_atividade))}${r.hora_atividade ? ` às ${h(String(r.hora_atividade).slice(0, 5))}` : ''}</span>` : ''}
            <span><i class="fa-solid fa-signs-post"></i>${h(origem(r))}</span>
          </span>
        </span>
        <span class="rs-chips">${chip(t.label, 'rs-tipo', t.icon)}${chip(st.label, st.cls)}</span>
      </button>`;
    }).join('');
  }

  async function openResposta(id, keepScroll) {
    const box = $('ascomModalBox');
    const scroll = keepScroll ? box.querySelector('.rs-body')?.scrollTop : 0;
    const [r, ev] = await Promise.all([
      sb.from('pautas_recebidas').select('*').eq('id', id).maybeSingle(),
      sb.from('pauta_recebida_eventos').select('*').eq('pauta_recebida_id', id).order('created_at', { ascending: true }),
    ]);
    if (r.error || !r.data) { showToast(r.error ? translateError(r.error) : 'Resposta não encontrada.', 'error'); return; }
    const x = r.data;
    M.openId = id;
    if (!x.visualizada_em) {
      sb.rpc('pauta_recebida_visualizar', { p_id: id }).then(() => {
        const loc = M.respostas.find((y) => y.id === id); if (loc) loc.visualizada_em = new Date().toISOString();
        updateBadge(); renderInboxList();
      });
    }
    const t = TIPO[x.tipo] || TIPO.outra;
    const st = STATUS[x.status] || STATUS.nova;
    const campos = Object.values(x.respostas?.campos || {});
    const links = (x.respostas?.links || []).map(safeUrl).filter(Boolean);
    const pauta = x.pauta_id ? state.pautas.find((p) => p.id === x.pauta_id) : null;
    const admin = can.edit(); // editores e administradores tratam as respostas
    const locked = x.status === 'convertida' || x.status === 'sugestao';
    const metaRow = (label, val) => `<div><dt class="label-caps !mb-0.5">${label}</dt><dd class="text-sm text-cohab-graphite break-words">${val}</dd></div>`;
    const activeProfiles = state.profiles.filter((p) => p.ativo);

    const html = `${modalHead(h(x.titulo), `${chip(t.label, 'rs-tipo', t.icon)} ${chip(st.label, st.cls)}`)}
      <div class="rs-body p-5 overflow-y-auto space-y-5">
        <dl class="grid grid-cols-1 sm:grid-cols-2 gap-x-5 gap-y-3 bg-cohab-bg/60 rounded-2xl border border-cohab-border p-4">
          ${metaRow('Remetente', `${h(x.nome)}<br><a class="rs-link" href="mailto:${h(x.email)}">${h(x.email)}</a>`)}
          ${metaRow('Setor', h(x.setor))}
          ${metaRow('Enviada em', h(fmtInst(x.enviado_em)))}
          ${metaRow('Origem', h(origem(x)))}
          ${x.data_atividade ? metaRow(x.tipo === 'realizada' ? 'Data em que aconteceu' : 'Data da atividade', `${h(formatDateBR(x.data_atividade))}${x.hora_atividade ? ` às ${h(String(x.hora_atividade).slice(0, 5))}` : ''}`) : ''}
          ${x.local ? metaRow('Local', h(x.local)) : ''}
        </dl>
        ${x.responsavel_id ? `<div class="rounded-2xl border border-sky-200 bg-sky-50 dark:bg-sky-500/10 dark:border-sky-500/30 p-4 text-sm">
          <p class="font-bold text-cohab-graphite"><i class="fa-solid fa-share mr-1.5 text-sky-600"></i>Encaminhada para ${h(profName(x.responsavel_id))}</p>
          ${x.orientacao ? `<p class="mt-1 text-cohab-graphite whitespace-pre-wrap break-words">${h(x.orientacao)}</p>` : ''}</div>` : ''}
        ${x.pauta_id ? `<div class="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm flex flex-wrap items-center justify-between gap-2">
          <span class="font-bold text-emerald-800"><i class="fa-solid fa-calendar-check mr-1.5"></i>Convertida em pauta${pauta ? `: ${h(pauta.titulo)} (${h(formatDateBR(pauta.data))})` : ''}</span>
          ${pauta ? `<button type="button" class="rs-btn" onclick="AscomInbox.closeModal(); openPautaModal('${pauta.id}')"><i class="fa-regular fa-folder-open"></i> Abrir pauta</button>` : ''}</div>` : ''}
        <section>
          <h4 class="label-caps mb-2">Respostas</h4>
          <div class="space-y-3">${campos.map((c) => `<div class="rounded-xl border border-cohab-border p-3.5">
            <p class="text-[11px] font-bold text-cohab-medium uppercase tracking-wide">${h(c.pergunta)}</p>
            <p class="mt-1 text-sm text-cohab-graphite whitespace-pre-wrap break-words">${linkify(c.resposta)}</p></div>`).join('') || '<p class="text-sm text-cohab-medium">Sem respostas detalhadas.</p>'}</div>
        </section>
        ${links.length ? `<section><h4 class="label-caps mb-2">Links informados</h4><ul class="space-y-1">${links.map((u) => `<li class="text-sm break-all"><i class="fa-solid fa-link text-cohab-medium mr-1.5"></i><a class="rs-link" href="${h(u)}" target="_blank" rel="noopener noreferrer nofollow">${h(u)}</a></li>`).join('')}</ul>
          <p class="text-[11px] text-cohab-medium mt-1">Links enviados por terceiros: confira o endereço antes de abrir.</p></section>` : ''}
        ${x.status === 'sugestao' ? `<div class="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-bold text-emerald-800"><i class="fa-solid fa-lightbulb mr-1.5"></i>Virou sugestão no Banco de ideias.</div>` : ''}
        <section>
          <h4 class="label-caps mb-2">Histórico e anotações internas <span class="normal-case font-semibold text-cohab-medium">(nunca aparecem no formulário)</span></h4>
          <ol class="rs-timeline">${(ev.data || []).map((e) => `<li><p class="text-xs"><strong class="text-cohab-graphite">${h(EVENTO[e.acao] || e.acao)}</strong> · ${h(e.actor_nome || 'Sistema')} · <span class="text-cohab-medium">${h(fmtInst(e.created_at))}</span></p>
            ${e.metadados?.de && e.metadados?.para ? `<p class="text-xs text-cohab-medium">${h(STATUS[e.metadados.de]?.label || e.metadados.de)} → ${h(STATUS[e.metadados.para]?.label || e.metadados.para)}</p>` : ''}
            ${e.detalhe ? `<p class="text-sm text-cohab-graphite whitespace-pre-wrap break-words mt-0.5">${linkify(e.detalhe)}</p>` : ''}</li>`).join('')}</ol>
          ${admin ? `<div class="mt-3 flex flex-col sm:flex-row gap-2">
            <label for="rsNota" class="sr-only">Nova anotação interna</label>
            <textarea id="rsNota" rows="2" maxlength="2000" data-autogrow class="input-base textarea-base flex-1" placeholder="Anotação interna (visível só para a equipe)"></textarea>
            <button type="button" class="rs-btn self-start" onclick="AscomInbox.addNote('${x.id}')"><i class="fa-regular fa-note-sticky"></i> Anotar</button>
          </div>` : ''}
        </section>
        <div id="rsActionPanel"></div>
      </div>
      ${admin ? `<div class="p-4 border-t border-cohab-border flex flex-wrap gap-2 justify-end shrink-0">
        <button type="button" class="rs-btn rs-btn-danger mr-auto" onclick="AscomInbox.remove('${x.id}', this)"><i class="fa-regular fa-trash-can"></i> Excluir</button>
        ${locked ? '' : `
        ${x.status !== 'arquivada' ? `<button type="button" class="rs-btn" onclick="AscomInbox.setStatus('${x.id}','arquivada', this)"><i class="fa-solid fa-box-archive"></i> Arquivar</button>`
          : `<button type="button" class="rs-btn" onclick="AscomInbox.setStatus('${x.id}','nova', this)"><i class="fa-solid fa-box-open"></i> Desarquivar</button>`}
        <button type="button" class="rs-btn" onclick="AscomInbox.toSuggestion('${x.id}', this)"><i class="fa-regular fa-lightbulb"></i> Tornar sugestão</button>
        <button type="button" class="btn-primary h-9 px-3.5 text-xs" onclick="AscomInbox.convert('${x.id}')"><i class="fa-regular fa-calendar-plus"></i> Converter em pauta</button>`}
      </div>` : ''}`;
    $('ascomModal').dataset.kind = 'resposta';
    M.current = x;
    M.activeProfiles = activeProfiles;
    if (keepScroll && !$('ascomModal').classList.contains('hidden')) {
      box.innerHTML = html; const b = box.querySelector('.rs-body'); if (b) b.scrollTop = scroll || 0;
    } else openM(html);
  }

  function panel(id, kind) {
    const x = M.current; if (!x) return;
    const el = $('rsActionPanel');
    if (kind === 'encaminhar') {
      el.innerHTML = `<div class="rounded-2xl border border-cohab-border p-4 bg-cohab-bg/50 space-y-3">
        <h4 class="font-extrabold text-sm text-cohab-graphite">Encaminhar para um usuário do sistema</h4>
        <div><label for="rsResp" class="label-caps">Responsável *</label>
          <select id="rsResp" class="input-base bg-surface cursor-pointer"><option value="">Selecione…</option>${M.activeProfiles.map((p) => `<option value="${p.id}" ${p.id === x.responsavel_id ? 'selected' : ''}>${h(p.nome)}</option>`).join('')}</select></div>
        <div><label for="rsOri" class="label-caps">Orientação interna</label>
          <textarea id="rsOri" rows="3" maxlength="2000" data-autogrow class="input-base bg-surface textarea-base" placeholder="O que a pessoa deve fazer com esta pauta?">${h(x.orientacao || '')}</textarea></div>
        <p class="text-[11px] text-cohab-medium">A pessoa passa a ver esta resposta e a orientação (não vê o histórico nem as anotações internas).</p>
        <div class="flex justify-end gap-2"><button type="button" class="rs-btn" onclick="$('rsActionPanel').innerHTML=''">Cancelar</button>
          <button type="button" class="btn-primary h-9 px-3.5 text-xs" onclick="AscomInbox.forward('${id}', this)"><i class="fa-solid fa-share"></i> Encaminhar</button></div></div>`;
    } else {
      el.innerHTML = `<div class="rounded-2xl border border-cohab-border p-4 bg-cohab-bg/50 space-y-3">
        <h4 class="font-extrabold text-sm text-cohab-graphite">Solicitar complemento</h4>
        <div><label for="rsComp" class="label-caps">O que falta? *</label>
          <textarea id="rsComp" rows="3" maxlength="1500" data-autogrow class="input-base bg-surface textarea-base" placeholder="Ex.: Pode enviar o horário e o nome do porta-voz?"></textarea></div>
        <p class="text-[11px] text-cohab-medium">O pedido fica registrado no histórico e o seu programa de e-mail abre uma mensagem para ${h(x.email)}. O sistema não envia esta mensagem por conta própria.</p>
        <div class="flex justify-end gap-2"><button type="button" class="rs-btn" onclick="$('rsActionPanel').innerHTML=''">Cancelar</button>
          <button type="button" class="btn-primary h-9 px-3.5 text-xs" onclick="AscomInbox.requestMore('${id}', this)"><i class="fa-regular fa-envelope"></i> Registrar e abrir e-mail</button></div></div>`;
    }
    el.querySelectorAll('textarea[data-autogrow]').forEach((t) => autoGrow(t));
    el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    el.querySelector('select, textarea')?.focus();
  }

  async function setStatus(id, status, btn) {
    if (btn) setButtonLoading(btn, true, 'Salvando…');
    const res = await dbRun(sb.rpc('pauta_recebida_status', { p_id: id, p_status: status === 'nova' ? 'em_analise' : status, p_nota: null }),
      status === 'arquivada' ? 'Resposta arquivada.' : status === 'nova' ? 'Resposta desarquivada.' : 'Marcada como em análise.');
    if (btn) setButtonLoading(btn, false);
    if (res.ok) { await loadRespostas(true); openResposta(id, true); }
  }
  function remove(id, btn) {
    const x = M.current; if (!x) return;
    const extra = x.status === 'convertida' ? ' A pauta criada a partir dela continua no calendário.' : x.status === 'sugestao' ? ' A sugestão criada a partir dela continua no Banco de ideias.' : '';
    openConfirmModal('Excluir resposta', `A resposta "${x.titulo}", enviada por ${x.nome || 'não informado'}, sai da lista de Formulários para toda a equipe. A exclusão fica registrada no histórico.${extra}`, async () => {
      if (btn) setButtonLoading(btn, true, 'Excluindo…');
      const res = await dbRun(sb.rpc('pauta_recebida_excluir', { p_id: id }), 'Resposta excluída.');
      if (btn) setButtonLoading(btn, false);
      if (!res.ok) return;
      closeM();
      await loadRespostas(true);
    }, 'Excluir');
  }
  function toSuggestion(id, btn) {
    const x = M.current; if (!x) return;
    openConfirmModal('Tornar sugestão', `"${x.titulo}" vai para o Banco de ideias com o conteúdo da resposta. A resposta fica registrada como "Virou sugestão" e não pode mais ser convertida em pauta por aqui.`, async () => {
      setButtonLoading(btn, true, 'Criando…');
      const res = await dbRun(sb.rpc('pauta_recebida_sugestao', { p_id: id }), 'Resposta transformada em sugestão.');
      setButtonLoading(btn, false);
      if (!res.ok) return;
      await Promise.all([loadRespostas(true), typeof loadAll === 'function' ? loadAll() : null]);
      openResposta(id, true);
    }, 'Tornar sugestão');
  }
  async function addNote(id) {
    const t = $('rsNota').value.trim(); if (!t) { $('rsNota').focus(); return; }
    const res = await dbRun(sb.rpc('pauta_recebida_nota', { p_id: id, p_texto: t, p_acao: 'nota' }), 'Anotação registrada.');
    if (res.ok) openResposta(id, true);
  }
  async function forward(id, btn) {
    const resp = $('rsResp').value; if (!resp) { showToast('Escolha o responsável.', 'error'); $('rsResp').focus(); return; }
    setButtonLoading(btn, true, 'Encaminhando…');
    const res = await dbRun(sb.rpc('pauta_recebida_encaminhar', { p_id: id, p_responsavel: resp, p_orientacao: $('rsOri').value.trim() || null }), 'Resposta encaminhada.');
    setButtonLoading(btn, false);
    if (res.ok) { await loadRespostas(true); openResposta(id, true); }
  }
  async function requestMore(id, btn) {
    const t = $('rsComp').value.trim(); if (!t) { $('rsComp').focus(); return; }
    const x = M.current;
    setButtonLoading(btn, true, 'Registrando…');
    const res = await dbRun(sb.rpc('pauta_recebida_nota', { p_id: id, p_texto: t, p_acao: 'complemento_solicitado' }), 'Pedido de complemento registrado.');
    setButtonLoading(btn, false);
    if (!res.ok) return;
    if (x.status === 'nova') await sb.rpc('pauta_recebida_status', { p_id: id, p_status: 'em_analise', p_nota: null });
    const subject = `Complemento da pauta: ${x.titulo}`.slice(0, 180);
    const body = `Olá, ${x.nome.split(' ')[0]}!\n\nRecebemos sua pauta "${x.titulo}". Para avaliarmos melhor, pode nos enviar:\n\n${t}\n\nObrigado!\nAssessoria de Comunicação Social | Cohab Minas`;
    const cc = (M.cfg?.cc || []).filter((e) => e && e !== String(x.email).toLowerCase()).join(',');
    window.location.href = `mailto:${encodeURIComponent(x.email)}?${cc ? `cc=${encodeURIComponent(cc)}&` : ''}subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    await loadRespostas(true); openResposta(id, true);
  }

  async function convert(id) {
    const { data: x, error } = await sb.from('pautas_recebidas').select('*').eq('id', id).maybeSingle();
    if (error || !x) { showToast('Resposta não encontrada.', 'error'); return; }
    if (x.pauta_id) { showToast('Esta resposta já foi convertida em pauta.', 'error'); return; }
    closeM();
    openPautaModal(null, x.data_atividade || todayISO());
    $('modalTitle').textContent = 'Converter resposta em pauta';
    $('modalSubtitle').textContent = 'Revise o canal, a data, a editoria e o responsável. A resposta original continua em Sugestões › Formulários.';
    $('fromRespostaId').value = x.id;
    $('pautaTitulo').value = x.titulo.slice(0, 200);
    const campos = Object.values(x.respostas?.campos || {});
    const links = (x.respostas?.links || []).map(safeUrl).filter(Boolean);
    const linhas = [
      `Origem: Portal de pautas (${TIPO[x.tipo]?.label || 'Pauta'}) — ${origem(x)}`,
      `Enviada por: ${x.nome} (${x.setor}) — ${x.email} em ${fmtInst(x.enviado_em)}`,
      x.data_atividade ? `Data${x.tipo === 'realizada' ? ' em que aconteceu' : ' da atividade'}: ${formatDateBR(x.data_atividade)}${x.hora_atividade ? ` às ${String(x.hora_atividade).slice(0, 5)}` : ''}` : '',
      x.local ? `Local: ${x.local}` : '',
      '',
      ...campos.map((c) => `${c.pergunta}: ${c.resposta}`),
      links.length ? `\nLinks:\n${links.map((u) => `- ${u}`).join('\n')}` : '',
    ].filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== ''));
    $('pautaDescricao').value = linhas.join('\n').slice(0, 4990);
    setModalPriority('media'); // nunca urgente automaticamente
    const fria = document.querySelector('input[name="pautaTipo"][value="FRIA"]'); if (fria) fria.checked = true;
    if (x.responsavel_id) { const n = profName(x.responsavel_id); if (n && n !== '—') { modalAssignees = [n]; renderModalAssigneesList(); } }
    requestAnimationFrame(() => autoGrow($('pautaDescricao')));
  }
  function afterConvert() { loadRespostas(true); }

  function copyPortal(token) {
    const url = portalUrl(token);
    (navigator.clipboard?.writeText(url) || Promise.reject()).then(() => showToast('Link do formulário copiado.'))
      .catch(() => { window.prompt('Copie o link do formulário:', url); });
  }

  // ================================================================== ENVIOS
  async function loadEnvios(silent) {
    if (!can.adminRole()) return;
    const [c, ct, g, gm, d, st, ex, cfgR] = await Promise.all([
      sb.from('campanhas').select('*').order('created_at', { ascending: false }),
      sb.from('contatos').select('*').order('nome'),
      sb.from('contato_grupos').select('*').order('nome'),
      sb.from('contato_grupo_membros').select('*'),
      sb.from('campanha_destinatarios').select('*'),
      sb.from('setores').select('*').order('nome'),
      sb.from('campanha_execucoes').select('campanha_id,status,tipo,created_at').neq('tipo', 'teste').order('created_at', { ascending: false }).limit(300),
      sb.from('config_envio').select('*').eq('id', 1).maybeSingle(),
    ]);
    const err = [c, ct, g, gm, d, st, ex].find((r) => r.error)?.error;
    if (err) { if (!silent) showToast(translateError(err), 'error'); if (!M.loadedEnvios) renderEnviosError(err); return; }
    M.camp = c.data || []; M.contatos = ct.data || []; M.grupos = g.data || []; M.membros = gm.data || [];
    M.dest = d.data || []; M.setores = st.data || [];
    if (!cfgR.error && cfgR.data) M.cfg = cfgR.data;
    M.lastExec = {};
    (ex.data || []).forEach((e) => { if (!M.lastExec[e.campanha_id]) M.lastExec[e.campanha_id] = e; });
    M.campNames = Object.fromEntries(M.camp.map((x) => [x.id, x.nome]));
    M.loadedEnvios = true;
    ensureProvider();
    if (M.pane === 'envios' && currentTab === 'suggestions') renderEnvios();
    loadNotifs();
  }
  function renderEnviosError(err) {
    const pane = $('sugPane-envios');
    pane.innerHTML = `<div class="bg-surface rounded-2xl border border-cohab-border">${emptyState('fa-lock', 'Não foi possível abrir os envios.', translateError(err))}</div>`;
  }

  function audience(campId) {
    const d = M.dest.filter((x) => x.campanha_id === campId);
    const ids = new Set(d.filter((x) => x.contato_id).map((x) => x.contato_id));
    const gids = d.filter((x) => x.grupo_id).map((x) => x.grupo_id);
    M.membros.filter((m) => gids.includes(m.grupo_id)).forEach((m) => ids.add(m.contato_id));
    const ativos = [...ids].filter((id) => M.contatos.find((c) => c.id === id)?.ativo);
    return { total: ativos.length, grupos: gids.map((g) => M.grupos.find((x) => x.id === g)?.nome).filter(Boolean), diretos: d.filter((x) => x.contato_id).length };
  }

  function providerBanner() {
    const p = M.provider;
    if (!p) return '<div class="rs-banner"><i class="fa-solid fa-circle-notch fa-spin"></i><span>Verificando o serviço de e-mail…</span></div>';
    if (p.configurado) {
      return `<div class="rs-banner is-ok"><i class="fa-solid fa-circle-check"></i><span>Serviço de e-mail configurado (${h(p.provedor)}) · Remetente: <strong>${h(p.remetente)}</strong>. “Aceito” significa que o provedor recebeu a mensagem — não confirma a entrega na caixa de entrada.</span></div>`;
    }
    return `<div class="rs-banner is-warn"><i class="fa-solid fa-triangle-exclamation"></i><div><strong>Falta conectar a conta que envia os e-mails.</strong>
      Você já pode escrever o e-mail, colar a lista e programar; o envio começa assim que a conta de envio for conectada (passo a passo em “Disparos de e-mail” no README). Até lá, nada é enviado.</div></div>`;
  }

  function renderEnvios() {
    if (!['campanhas', 'setores', 'config'].includes(M.enviosSub)) M.enviosSub = 'campanhas';
    const pane = $('sugPane-envios');
    if (!pane) return;
    const nSug = M.setores.filter((x) => x.sugerido).length;
    const subs = [['campanhas', 'fa-envelope', 'E-mail e agendamento'], ['setores', 'fa-sitemap', `Gerências do formulário${nSug ? ` (${nSug} para aprovar)` : ''}`], ['config', 'fa-gear', 'Configurações de envio']];
    pane.innerHTML = `<div class="bg-surface rounded-2xl shadow-2xs border border-cohab-border p-5">
      <div class="pb-4 border-b border-cohab-border flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0">
          <h2 class="text-base sm:text-lg font-extrabold text-cohab-graphite flex items-center gap-2"><i class="fa-solid fa-paper-plane text-cohab-terracotta"></i> Envios e agendamentos</h2>
          <p class="text-xs text-cohab-medium mt-0.5">Escreva o e-mail padrão, cole a lista de e-mails e escolha quando enviar. Horário de Brasília; o servidor envia mesmo com todos os computadores desligados.</p>
        </div>
        ${M.enviosSub === 'campanhas' ? `<button type="button" class="btn-primary h-9 px-3.5 text-xs" onclick="AscomInbox.editCampanha()"><i class="fa-solid fa-plus"></i> Novo e-mail</button>` : ''}
      </div>
      ${M.provider && !M.provider.configurado ? `<div class="mt-4">${providerBanner()}</div>` : ''}
      ${!can.admin() ? '<div class="rs-banner is-warn mt-3"><i class="fa-solid fa-shield-halved"></i><span>Para alterar envios, entre com a verificação em 2 etapas (ou em um dispositivo confiável).</span></div>' : ''}
      <div class="mt-4 flex flex-wrap gap-1.5" role="tablist" aria-label="Seções de envios">
        ${subs.map(([k, i, l]) => `<button type="button" role="tab" aria-selected="${M.enviosSub === k}" class="rs-subtab ${M.enviosSub === k ? 'active' : ''}" onclick="AscomInbox.sub('${k}')"><i class="fa-solid ${i}"></i> ${l}</button>`).join('')}
      </div>
      <div id="envBody" class="mt-4"></div>
    </div>`;
    ({ campanhas: renderCampanhas, contatos: renderContatos, grupos: renderGrupos, setores: renderSetores, config: renderConfig })[M.enviosSub]();
  }

  function campStatus(c) {
    const last = M.lastExec[c.id];
    if (c.status === 'erro' || (c.status !== 'cancelada' && last?.status === 'erro')) return CAMP_STATUS.erro;
    return CAMP_STATUS[c.status] || CAMP_STATUS.rascunho;
  }

  function renderCampanhas() {
    const body = $('envBody');
    if (!M.camp.length) {
      body.innerHTML = `<div class="bg-cohab-bg/50 rounded-2xl border border-dashed border-cohab-border">${emptyState('fa-envelope', 'Nenhum e-mail programado.', 'Clique em “Novo e-mail”, cole os e-mails e escolha, por exemplo, toda segunda-feira às 7h.')}</div>`;
      return;
    }
    const edit = can.admin();
    body.innerHTML = `<div class="grid grid-cols-1 lg:grid-cols-2 gap-3">${M.camp.map((c) => {
      const s = campStatus(c); const a = audience(c.id);
      const canAct = edit && !['cancelada'].includes(c.status);
      return `<article class="rounded-2xl border border-cohab-border p-4 flex flex-col gap-3 bg-surface">
        <div class="flex items-start justify-between gap-2">
          <h3 class="font-extrabold text-sm text-cohab-graphiteDark break-words min-w-0">${h(c.assunto)}</h3>${chip(s.label, s.cls)}
        </div>
        <dl class="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
          <div class="col-span-2"><dt class="text-cohab-medium font-semibold">Para</dt><dd class="text-cohab-graphite">${a.total} e-mail(s)</dd></div>
          <div class="col-span-2"><dt class="text-cohab-medium font-semibold">Frequência</dt><dd class="text-cohab-graphite">${h(A().describe(c))}</dd></div>
          <div><dt class="text-cohab-medium font-semibold">Próxima execução</dt><dd class="text-cohab-graphite">${c.status === 'ativa' && c.next_run_at ? h(fmtInst(c.next_run_at)) : '—'}</dd></div>
          <div><dt class="text-cohab-medium font-semibold">Último envio</dt><dd class="text-cohab-graphite">${c.last_run_at ? h(fmtInst(c.last_run_at)) : '—'}</dd></div>
        </dl>
        ${c.aviso ? `<p class="rs-banner is-warn !text-xs"><i class="fa-solid fa-circle-info"></i><span>${h(c.aviso)}</span></p>` : ''}
        <div class="flex flex-wrap gap-1.5 pt-2 border-t border-cohab-border">
          ${canAct ? `<button type="button" class="rs-btn" onclick="AscomInbox.editCampanha('${c.id}')"><i class="fa-solid fa-pen"></i> Editar</button>` : ''}
          ${canAct && c.tipo_agenda !== 'agora' && ['rascunho', 'pausada', 'erro'].includes(c.status) ? `<button type="button" class="rs-btn" onclick="AscomInbox.activate('${c.id}')"><i class="fa-solid fa-play"></i> ${c.status === 'pausada' ? 'Retomar' : 'Ativar'}</button>` : ''}
          ${canAct && c.status === 'ativa' ? `<button type="button" class="rs-btn" onclick="AscomInbox.pause('${c.id}')"><i class="fa-solid fa-pause"></i> Pausar</button>` : ''}
          ${canAct ? `<button type="button" class="rs-btn" onclick="AscomInbox.sendNow('${c.id}')"><i class="fa-solid fa-paper-plane"></i> Enviar agora</button>` : ''}
          <button type="button" class="rs-btn" onclick="AscomInbox.history('${c.id}')"><i class="fa-solid fa-clock-rotate-left"></i> Histórico</button>
          ${edit ? `<button type="button" class="rs-btn" onclick="AscomInbox.duplicate('${c.id}')"><i class="fa-regular fa-copy"></i> Duplicar</button>` : ''}
          ${canAct && c.status !== 'concluida' ? `<button type="button" class="rs-btn rs-btn-danger" onclick="AscomInbox.cancel('${c.id}')"><i class="fa-solid fa-ban"></i> Cancelar</button>` : ''}
          ${edit && c.status === 'rascunho' ? `<button type="button" class="rs-btn rs-btn-danger" onclick="AscomInbox.removeCampanha('${c.id}')" aria-label="Excluir rascunho"><i class="fa-regular fa-trash-can"></i></button>` : ''}
        </div>
      </article>`;
    }).join('')}</div>`;
  }

  // ---------------------------------------------------------------- editor de campanha
  function parseEmails(text) {
    const parts = String(text || '').split(/[\s,;]+/).map((s) => s.trim().replace(/^<|>$/g, '').toLowerCase()).filter(Boolean);
    const valid = []; const invalid = []; const seen = new Set(); let dup = 0;
    parts.forEach((e) => {
      if (!EMAIL_RE.test(e) || e.length > 254) { invalid.push(e); return; }
      if (seen.has(e)) { dup++; return; }
      seen.add(e); valid.push(e);
    });
    return { valid, invalid, dup };
  }

  const e0grupos = (d) => d.filter((x) => x.grupo_id).map((x) => x.grupo_id);

  function editCampanha(id) {
    if (!can.admin()) { showToast('Entre com a verificação em 2 etapas para editar campanhas.', 'error'); return; }
    const c = id ? M.camp.find((x) => x.id === id) : null;
    const d = c ? M.dest.filter((x) => x.campanha_id === c.id) : [];
    M.ed = {
      id: c?.id || null, status: c?.status || 'rascunho', public_token: c?.public_token || null,
      nome: c?.nome || '', assunto: c?.assunto || DEFAULT_ASSUNTO, corpo: c?.corpo || DEFAULT_CORPO,
      tipo_agenda: c?.tipo_agenda || 'semanal', hora: (c?.hora || '07:00').slice(0, 5), dias_semana: c?.dias_semana?.length ? [...c.dias_semana] : [1],
      data_unica: c?.data_unica || '', dia_mes: c?.dia_mes || 1, regra_mes_curto: c?.regra_mes_curto || 'ultimo_dia',
      data_inicio: c?.data_inicio || todayISO(), fuso: c?.fuso || TZ,
      grupos: new Set(d.filter((x) => x.grupo_id).map((x) => x.grupo_id)),
      contatos: new Set(d.filter((x) => x.contato_id).map((x) => x.contato_id)),
      colar: '', cq: '',
    };
    { // e-mails atuais (diretos + grupos antigos), um por linha
      const ids = new Set(d.filter((x) => x.contato_id).map((x) => x.contato_id));
      M.membros.filter((m) => e0grupos(d).includes(m.grupo_id)).forEach((m) => ids.add(m.contato_id));
      M.ed.colar = [...ids].map((id) => M.contatos.find((ct) => ct.id === id)).filter((ct) => ct?.ativo).map((ct) => ct.email).join('\n');
    }
    const e = M.ed;
    const sp = splitCorpo(e.corpo);
    const dias = A().DIAS_CURTOS;
    openM(`${modalHead(c ? 'Editar e-mail' : 'Novo e-mail', c ? 'Alterações valem para os próximos envios; o histórico não muda.' : 'O e-mail leva o botão com o link do formulário de pautas.')}
      <form id="campForm" class="p-5 overflow-y-auto space-y-5" novalidate>
        <section class="grid grid-cols-1 gap-3">
          <div><label for="cpAssunto" class="label-caps">Assunto do e-mail *</label><input id="cpAssunto" maxlength="200" class="input-base" value="${h(e.assunto)}" /></div>
          <div><label for="cpCorpo" class="label-caps">Mensagem *</label>
            <textarea id="cpCorpo" rows="7" maxlength="3400" data-autogrow class="input-base textarea-base">${h(sp.antes)}</textarea></div>
          <div class="rounded-xl border border-dashed border-cohab-border bg-cohab-bg/50 p-3">
            <label for="cpBotao" class="label-caps">Botão com o link do formulário</label>
            <div class="flex flex-col sm:flex-row sm:items-center gap-3 mt-1">
              <input id="cpBotao" maxlength="60" class="input-base sm:max-w-xs" value="${h(sp.botao)}" placeholder="${h(DEFAULT_BOTAO)}" />
              <span id="cpBotaoPrev" class="email-btn-preview" aria-hidden="true">${h(sp.botao || DEFAULT_BOTAO)}</span>
            </div>
            <p class="text-[11px] text-cohab-medium mt-1.5">O botão já leva para o formulário. Só escolha o texto que aparece nele.</p></div>
          <div><label for="cpRodape" class="label-caps">Depois do botão <span class="normal-case font-normal">(opcional)</span></label>
            <textarea id="cpRodape" rows="4" maxlength="1500" data-autogrow class="input-base textarea-base">${h(sp.depois)}</textarea></div>
        </section>

        <section class="rounded-2xl border border-cohab-border p-4 space-y-2">
          <h4 class="font-extrabold text-sm text-cohab-graphite">Para quem <span id="cpCount" class="ml-1 rs-chip rs-tipo"></span></h4>
          <label for="cpColar" class="sr-only">E-mails</label>
          <textarea id="cpColar" rows="5" class="input-base textarea-base" data-autogrow placeholder="Cole os e-mails aqui, separados por vírgula, ponto e vírgula ou um por linha">${h(e.colar)}</textarea>
          <p id="cpColarInfo" class="text-[11px] text-cohab-medium"></p>
          <p class="text-[11px] text-cohab-medium">${h(modoTexto())}</p>
        </section>

        <section class="rounded-2xl border border-cohab-border p-4 space-y-3">
          <h4 class="font-extrabold text-sm text-cohab-graphite">Quando enviar</h4>
          <div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Tipo de programação">
            ${[['agora', 'Enviar agora'], ['unica', 'Agendar uma vez'], ['semanal', 'Semanal'], ['quinzenal', 'Quinzenal'], ['mensal', 'Mensal']].map(([k, l]) => `<label class="rs-check"><input type="radio" name="cpTipo" value="${k}" ${e.tipo_agenda === k ? 'checked' : ''}/> ${l}</label>`).join('')}
          </div>
          <div id="cpAgenda" class="grid grid-cols-1 sm:grid-cols-2 gap-3"></div>
          <div class="rounded-xl bg-cohab-bg/60 border border-cohab-border p-3">
            <p class="text-[11px] font-bold text-cohab-medium uppercase tracking-wide">Próximas ocorrências · Horário de Brasília (America/Sao_Paulo)</p>
            <ul id="cpPreview" class="mt-1 text-sm text-cohab-graphite space-y-0.5"></ul>
          </div>
        </section>

        ${e.public_token ? `<section class="rounded-2xl border border-cohab-border p-4 space-y-2">
          <h4 class="font-extrabold text-sm text-cohab-graphite">Link do formulário que vai neste e-mail</h4>
          <p class="text-xs break-all"><a class="rs-link" target="_blank" rel="noopener" href="${h(portalUrl(e.public_token))}">${h(portalUrl(e.public_token))}</a></p>
          <p class="text-[11px] text-cohab-medium">O código no final do link só mostra de qual e-mail a resposta veio; não identifica a pessoa.</p>
        </section>` : ''}

        <section class="rounded-2xl border border-cohab-border p-4 space-y-3">
          <h4 class="font-extrabold text-sm text-cohab-graphite">Pré-visualizar e testar</h4>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="rs-btn" onclick="AscomInbox.preview()"><i class="fa-regular fa-eye"></i> Pré-visualizar e-mail</button>
            <a class="rs-btn" target="_blank" rel="noopener" href="${h(portalUrl(e.public_token))}"><i class="fa-solid fa-arrow-up-right-from-square"></i> Ver formulário</a>
          </div>
          <div id="cpPrev"></div>
          <div class="flex flex-col sm:flex-row gap-2">
            <label for="cpTeste" class="sr-only">E-mail para teste</label>
            <input id="cpTeste" type="email" class="input-base flex-1" placeholder="E-mail para receber um teste" value="${h(state.profile?.email || '')}" />
            <button type="button" class="rs-btn" onclick="AscomInbox.sendTest(this)"><i class="fa-solid fa-vial"></i> Enviar teste</button>
          </div>
          <p class="text-[11px] text-cohab-medium">O teste é enviado só para o endereço indicado e salva a campanha antes.</p>
        </section>
      </form>
      <div class="p-4 border-t border-cohab-border flex flex-wrap gap-2 justify-end shrink-0">
        <button type="button" class="rs-btn" onclick="AscomInbox.closeModal()">Fechar</button>
        <button type="button" class="rs-btn" onclick="AscomInbox.saveCampanha('rascunho', this)"><i class="fa-regular fa-floppy-disk"></i> ${e.status === 'rascunho' ? 'Salvar rascunho' : 'Salvar'}</button>
        <button type="button" id="cpMainBtn" class="btn-primary h-9 px-3.5 text-xs" onclick="AscomInbox.saveCampanha('principal', this)"></button>
      </div>`, true);
    const form = $('campForm');
    form.addEventListener('input', () => { readForm(); updateAgendaPreview(); updateCount(); });
    form.addEventListener('change', (ev) => {
      if (ev.target.name === 'cpTipo') { readForm(); renderAgendaFields(); }
      if (ev.target.dataset.grupo) { ev.target.checked ? e.grupos.add(ev.target.dataset.grupo) : e.grupos.delete(ev.target.dataset.grupo); }
      if (ev.target.dataset.contato) { ev.target.checked ? e.contatos.add(ev.target.dataset.contato) : e.contatos.delete(ev.target.dataset.contato); }
      if (ev.target.dataset.dia !== undefined) { const n = +ev.target.dataset.dia; e.dias_semana = ev.target.checked ? [...new Set([...e.dias_semana, n])].sort() : e.dias_semana.filter((x) => x !== n); }
      readForm(); updateAgendaPreview(); updateCount();
    });
    renderAgendaFields(); updateCount();
    M.edDias = dias;
  }

  function readForm() {
    const e = M.ed; if (!e || !$('campForm')) return;
    e.assunto = $('cpAssunto').value; e.corpo = joinCorpo($('cpCorpo').value, $('cpBotao').value, $('cpRodape').value);
    if ($('cpBotaoPrev')) $('cpBotaoPrev').textContent = $('cpBotao').value.trim() || DEFAULT_BOTAO; e.nome = (e.assunto || 'E-mail padrão').slice(0, 120);
    e.tipo_agenda = document.querySelector('input[name="cpTipo"]:checked')?.value || 'semanal';
    if ($('cpHora')) e.hora = $('cpHora').value;
    if ($('cpData')) e.data_unica = $('cpData').value;
    if ($('cpDiaMes')) e.dia_mes = +$('cpDiaMes').value;
    if ($('cpInicio')) e.data_inicio = $('cpInicio').value;
    const regra = document.querySelector('input[name="cpRegra"]:checked'); if (regra) e.regra_mes_curto = regra.value;
    e.colar = $('cpColar').value;
  }

  function renderPicker() {
    const e = M.ed; const q = stripAccents((e.cq || '').toLowerCase());
    const list = M.contatos.filter((c) => !q || stripAccents(`${c.nome} ${c.email} ${c.setor || ''}`.toLowerCase()).includes(q));
    $('cpContatos').innerHTML = list.length ? list.map((c) => `<label class="flex items-center gap-2 text-xs px-2 py-1.5 rounded-lg hover:bg-cohab-bg cursor-pointer ${c.ativo ? '' : 'opacity-60'}">
      <input type="checkbox" data-contato="${c.id}" ${e.contatos.has(c.id) ? 'checked' : ''}/> <span class="font-bold text-cohab-graphite">${h(c.nome)}</span>
      <span class="text-cohab-medium truncate">${h(c.email)}${c.setor ? ` · ${h(c.setor)}` : ''}${c.ativo ? '' : ' · inativo'}</span></label>`).join('')
      : '<p class="text-xs text-cohab-medium p-2">Nenhum contato. Cadastre em “Destinatários” ou cole e-mails abaixo.</p>';
  }

  function updateCount() {
    const e = M.ed; if (!e) return;
    const p = parseEmails(e.colar);
    $('cpCount').textContent = `${p.valid.length} e-mail(s)`;
    $('cpColarInfo').textContent = e.colar.trim()
      ? `${p.valid.length} válido(s)${p.dup ? ` · ${p.dup} repetido(s) ignorado(s)` : ''}${p.invalid.length ? ` · ${p.invalid.length} inválido(s): ${p.invalid.slice(0, 3).join(', ')}${p.invalid.length > 3 ? '…' : ''}` : ''}`
      : 'Nenhum e-mail ainda.';
    e.totalValidos = p.valid.length;
  }

  function renderAgendaFields() {
    const e = M.ed; const el = $('cpAgenda'); const t = e.tipo_agenda;
    const hora = `<div><label for="cpHora" class="label-caps">Horário *</label><input id="cpHora" type="time" class="input-base" value="${h(e.hora)}" /></div>`;
    const dias = `<div class="sm:col-span-2"><p class="label-caps">Dias da semana *</p><div class="flex flex-wrap gap-1.5">${A().DIAS_CURTOS.map((d, i) => `<label class="rs-check"><input type="checkbox" data-dia="${i}" ${e.dias_semana.includes(i) ? 'checked' : ''}/> ${d}</label>`).join('')}</div></div>`;
    let html = '';
    if (t === 'agora') html = '<p class="sm:col-span-2 text-xs text-cohab-medium">O envio começa quando você confirmar, depois de salvar.</p>';
    if (t === 'unica') html = `<div><label for="cpData" class="label-caps">Data *</label><input id="cpData" type="date" class="input-base" value="${h(e.data_unica)}" min="${todayISO()}" /></div>${hora}`;
    if (t === 'semanal') html = dias + hora;
    if (t === 'quinzenal') html = `${dias}<div><label for="cpInicio" class="label-caps">Começar na semana de *</label><input id="cpInicio" type="date" class="input-base" value="${h(e.data_inicio)}" /></div>${hora}`;
    if (t === 'mensal') {
      html = `<div><label for="cpDiaMes" class="label-caps">Dia do mês *</label><select id="cpDiaMes" class="input-base cursor-pointer">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}" ${+e.dia_mes === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></div>${hora}
      <div class="sm:col-span-2"><p class="label-caps">Em meses que não têm esse dia (ex.: 31 em abril, 29–31 em fevereiro)</p>
        <div class="flex flex-wrap gap-1.5"><label class="rs-check"><input type="radio" name="cpRegra" value="ultimo_dia" ${e.regra_mes_curto !== 'pular' ? 'checked' : ''}/> Enviar no último dia do mês</label>
        <label class="rs-check"><input type="radio" name="cpRegra" value="pular" ${e.regra_mes_curto === 'pular' ? 'checked' : ''}/> Pular aquele mês</label></div></div>`;
    }
    el.innerHTML = html;
    $('cpMainBtn').innerHTML = t === 'agora' ? '<i class="fa-solid fa-paper-plane"></i> Salvar e enviar agora' : `<i class="fa-solid fa-play"></i> ${e.status === 'ativa' ? 'Salvar e reprogramar' : 'Salvar e ativar'}`;
    updateAgendaPreview();
  }

  function agendaObj(e) {
    return { tipo_agenda: e.tipo_agenda, hora: e.hora, dias_semana: e.dias_semana, data_unica: e.data_unica || null, dia_mes: e.dia_mes, regra_mes_curto: e.regra_mes_curto, data_inicio: e.data_inicio || null, fuso: e.fuso };
  }
  function updateAgendaPreview() {
    const e = M.ed; const ul = $('cpPreview'); if (!ul) return;
    if (e.tipo_agenda === 'agora') { ul.innerHTML = '<li>Imediatamente, após a confirmação.</li>'; return; }
    const occ = A().nextOccurrences(agendaObj(e), Date.now(), 5);
    ul.innerHTML = occ.length ? `<li class="text-xs text-cohab-medium mb-1">${h(A().describe(agendaObj(e)))}</li>${occ.map((ms) => `<li><i class="fa-regular fa-clock text-cohab-medium mr-1.5"></i>${h(A().formatInstant(ms, TZ))}</li>`).join('')}`
      : '<li class="text-red-600 font-semibold">Nenhuma ocorrência futura: confira data, horário e dias.</li>';
  }

  function validateCampanha(e) {
    if (!e.assunto.trim()) return ['cpAssunto', 'Informe o assunto.'];
    if (!$('cpCorpo').value.trim()) return ['cpCorpo', 'Escreva a mensagem do e-mail.'];
    if (e.tipo_agenda !== 'agora') {
      if (!/^\d{2}:\d{2}$/.test(e.hora || '')) return ['cpHora', 'Informe o horário.'];
      if (['semanal', 'quinzenal'].includes(e.tipo_agenda) && !e.dias_semana.length) return [null, 'Escolha ao menos um dia da semana.'];
      if (e.tipo_agenda === 'unica' && !e.data_unica) return ['cpData', 'Informe a data.'];
      if (e.tipo_agenda === 'quinzenal' && !e.data_inicio) return ['cpInicio', 'Informe a semana de início.'];
    }
    return null;
  }

  // grava campanha + destinatários; devolve a campanha salva
  async function persistCampanha() {
    readForm(); const e = M.ed;
    const err = validateCampanha(e);
    if (err) { showToast(err[1], 'error'); if (err[0]) $(err[0])?.focus(); return null; }
    const p = parseEmails(e.colar);
    if (p.invalid.length) { showToast(`Corrija ou apague o(s) e-mail(s) inválido(s): ${p.invalid.slice(0, 3).join(', ')}`, 'error'); $('cpColar').focus(); return null; }
    e.contatos = new Set(); e.grupos = new Set();
    if (p.valid.length) {
      const existentes = new Set(M.contatos.map((c) => c.email));
      const novos = p.valid.filter((x) => !existentes.has(x)).map((email) => ({ nome: email.split('@')[0].replace(/[._-]+/g, ' ').trim() || email, email }));
      if (novos.length) {
        const ins = await dbRun(sb.from('contatos').upsert(novos, { onConflict: 'email', ignoreDuplicates: true }));
        if (!ins.ok) return null;
      }
      const all = await sb.from('contatos').select('*').in('email', p.valid);
      if (all.error) { showToast(translateError(all.error), 'error'); return null; }
      const inativos = (all.data || []).filter((c) => !c.ativo).map((c) => c.id);
      if (inativos.length) await sb.from('contatos').update({ ativo: true }).in('id', inativos);
      (all.data || []).forEach((c) => { e.contatos.add(c.id); if (!M.contatos.find((x) => x.id === c.id)) M.contatos.push({ ...c, ativo: true }); });
    }
    const row = {
      nome: e.nome.trim(), assunto: e.assunto.trim(), corpo: e.corpo.trim(), tipo_agenda: e.tipo_agenda, fuso: e.fuso,
      hora: e.tipo_agenda === 'agora' ? null : e.hora, dias_semana: ['semanal', 'quinzenal'].includes(e.tipo_agenda) ? e.dias_semana : [],
      data_unica: e.tipo_agenda === 'unica' ? e.data_unica : null, dia_mes: e.tipo_agenda === 'mensal' ? e.dia_mes : null,
      regra_mes_curto: e.regra_mes_curto, data_inicio: e.tipo_agenda === 'quinzenal' ? e.data_inicio : null,
    };
    const res = e.id
      ? await dbRun(sb.from('campanhas').update(row).eq('id', e.id).select().single())
      : await dbRun(sb.from('campanhas').insert({ ...row, status: 'rascunho' }).select().single());
    if (!res.ok) return null;
    const camp = res.data; e.id = camp.id; e.public_token = camp.public_token; e.status = camp.status;
    const del = await dbRun(sb.from('campanha_destinatarios').delete().eq('campanha_id', camp.id));
    if (!del.ok) return null;
    const rows = [...[...e.grupos].map((g) => ({ campanha_id: camp.id, grupo_id: g })), ...[...e.contatos].map((c) => ({ campanha_id: camp.id, contato_id: c }))];
    if (rows.length) { const ins = await dbRun(sb.from('campanha_destinatarios').insert(rows)); if (!ins.ok) return null; }
    return camp;
  }

  async function saveCampanha(mode, btn) {
    setButtonLoading(btn, true, 'Salvando…');
    const camp = await persistCampanha();
    setButtonLoading(btn, false);
    if (!camp) return;
    const e = M.ed;
    if (mode === 'rascunho') {
      if (camp.status === 'ativa') await callDisparos('schedule', { campanha_id: camp.id }); // reprograma a partir da edição
      showToast('Campanha salva.');
      await loadEnvios(true); closeM(); return;
    }
    await loadEnvios(true);
    if (e.tipo_agenda === 'agora') { closeM(); sendNow(camp.id); return; }
    closeM(); activate(camp.id);
  }

  function activate(id) {
    const c = M.camp.find((x) => x.id === id); if (!c) return;
    const a = audience(id);
    if (!a.total) { showToast('Cole ao menos um e-mail antes de ativar.', 'error'); return; }
    const next = A().nextOccurrence(c, Date.now());
    if (!next) { showToast('Não há próxima ocorrência para esta programação.', 'error'); return; }
    openConfirmModal(c.status === 'pausada' ? 'Retomar envio programado' : 'Ativar envio programado',
      `${A().describe(c)}.\nPróximo envio: ${A().formatInstant(next, TZ)} (horário de Brasília).\n\n${resumoDestinatarios(id)}${M.provider && !M.provider.configurado ? '\n\nAtenção: o serviço de e-mail ainda não está configurado no servidor; nada será enviado até a configuração.' : ''}`,
      async () => {
        closeConfirmModal();
        const r = await callDisparos('schedule', { campanha_id: id });
        if (r.ok) { showToast(`Programado. Próximo envio: ${fmtInst(r.data.next_run_at)}.`); loadEnvios(true); }
      }, c.status === 'pausada' ? 'Retomar' : 'Ativar');
  }

  async function pause(id) {
    const r = await dbRun(sb.from('campanhas').update({ status: 'pausada' }).eq('id', id).select('id'), 'Campanha pausada. Nenhum envio automático até retomar.');
    if (r.ok) { await sb.rpc('log_event', { p_acao: 'SUGESTÃO', p_detalhe: `Campanha de e-mail "${M.campNames[id] || ''}" pausada.` }).then(() => {}, () => {}); loadEnvios(true); }
  }

  function cancel(id) {
    const c = M.camp.find((x) => x.id === id);
    openConfirmModal('Cancelar envio programado', `Cancelar "${c?.assunto}"? Os envios futuros deixam de acontecer. O histórico é mantido. Para usar de novo, duplique.`, async () => {
      closeConfirmModal();
      const r = await dbRun(sb.from('campanhas').update({ status: 'cancelada', next_run_at: null }).eq('id', id).select('id'), 'Campanha cancelada.');
      if (r.ok) loadEnvios(true);
    }, 'Cancelar envios');
  }

  function removeCampanha(id) {
    const c = M.camp.find((x) => x.id === id);
    openConfirmModal('Excluir rascunho', `Excluir o rascunho "${c?.assunto}"? Esta ação não pode ser desfeita.`, async () => {
      closeConfirmModal();
      const r = await dbRun(sb.from('campanhas').delete().eq('id', id).eq('status', 'rascunho').select('id'), 'Rascunho excluído.');
      if (r.ok) loadEnvios(true);
    }, 'Excluir');
  }

  async function duplicate(id) {
    const c = M.camp.find((x) => x.id === id); if (!c) return;
    const { id: _i, public_token: _t, created_at: _c, updated_at: _u, next_run_at: _n, last_run_at: _l, aviso: _a, created_by: _b, status: _s, ...rest } = c;
    const ins = await dbRun(sb.from('campanhas').insert({ ...rest, nome: `${c.nome} (cópia)`.slice(0, 120), status: 'rascunho' }).select().single(), 'Duplicado como rascunho.');
    if (!ins.ok) return;
    const rows = M.dest.filter((d) => d.campanha_id === id).map((d) => ({ campanha_id: ins.data.id, contato_id: d.contato_id, grupo_id: d.grupo_id }));
    if (rows.length) await dbRun(sb.from('campanha_destinatarios').insert(rows));
    await loadEnvios(true);
    editCampanha(ins.data.id);
  }

  function sendNow(id) {
    const c = M.camp.find((x) => x.id === id); if (!c) return;
    const a = audience(id);
    if (!a.total) { showToast('Cole ao menos um e-mail antes de enviar.', 'error'); return; }
    if (M.provider && !M.provider.configurado) { showToast('O serviço de e-mail ainda não foi configurado no servidor. Nenhum e-mail foi enviado.', 'error'); return; }
    openConfirmModal('Enviar agora', `Enviar "${c.assunto}" agora? Esta ação dispara e-mails reais.\n\n${resumoDestinatarios(id)}`, async () => {
      const btn = $('confirmAcceptBtn'); setButtonLoading(btn, true, 'Enviando…');
      const r = await callDisparos('send_now', { campanha_id: id, confirm: true });
      setButtonLoading(btn, false); closeConfirmModal();
      if (r.ok) {
        const d = r.data;
        showToast(`${d.aceitos || 0} de ${d.total || 0} aceito(s) pelo provedor${d.falhas ? ` · ${d.falhas} com falha (veja o histórico)` : ''}.`, d.falhas ? 'error' : 'success');
        loadEnvios(true);
      }
    }, 'Enviar agora');
  }

  async function preview() {
    readForm(); const e = M.ed;
    const r = await callDisparos('preview', { assunto: e.assunto, corpo: e.corpo, campanha_id: e.id || undefined });
    if (!r.ok) return;
    const box = $('cpPrev');
    box.innerHTML = `<p class="text-[11px] text-cohab-medium mb-1">Assunto: <strong class="text-cohab-graphite">${h(e.assunto)}</strong></p>
      <iframe title="Pré-visualização do e-mail" sandbox="" class="w-full h-[460px] rounded-xl border border-cohab-border bg-white"></iframe>
      <details class="mt-2"><summary class="text-xs font-bold cursor-pointer text-cohab-graphite">Versão em texto simples</summary><pre class="mt-1 text-xs whitespace-pre-wrap break-words bg-cohab-bg p-3 rounded-xl">${h(r.data.text)}</pre></details>`;
    box.querySelector('iframe').srcdoc = r.data.html;
  }

  async function sendTest(btn) {
    const email = $('cpTeste').value.trim();
    if (!EMAIL_RE.test(email)) { showToast('Informe um e-mail de teste válido.', 'error'); $('cpTeste').focus(); return; }
    setButtonLoading(btn, true, 'Salvando…');
    const camp = await persistCampanha();
    if (!camp) { setButtonLoading(btn, false); return; }
    setButtonLoading(btn, true, 'Enviando teste…');
    const r = await callDisparos('send_test', { campanha_id: camp.id, email });
    setButtonLoading(btn, false);
    if (r.ok) showToast(r.data.ok ? `Teste aceito pelo provedor para ${email}. Confira a caixa de entrada (e o spam).` : `Teste não enviado: ${r.data.erro || r.data.status}`, r.data.ok ? 'success' : 'error');
    loadEnvios(true);
  }

  // ---------------------------------------------------------------- histórico
  async function history(id) {
    const c = M.camp.find((x) => x.id === id);
    const { data, error } = await sb.from('campanha_execucoes').select('*').eq('campanha_id', id).order('created_at', { ascending: false }).limit(50);
    if (error) { showToast(translateError(error), 'error'); return; }
    openM(`${modalHead(`Histórico · ${h(c?.assunto || '')}`, '“Aceito pelo provedor” confirma que o serviço de e-mail recebeu a mensagem, não que ela chegou à caixa de entrada.')}
      <div class="p-5 overflow-y-auto space-y-3">${(data || []).length ? data.map((x) => `<details class="rounded-2xl border border-cohab-border" data-exec="${x.id}">
        <summary class="p-3.5 cursor-pointer flex flex-wrap items-center justify-between gap-2">
          <span class="text-sm font-bold text-cohab-graphite">${h(fmtInst(x.agendada_para))} <span class="text-xs font-semibold text-cohab-medium">· ${x.tipo === 'teste' ? 'Teste' : x.tipo === 'manual' ? 'Envio manual' : 'Agendado'}</span></span>
          <span class="text-xs text-cohab-medium">${h(EXEC_STATUS[x.status] || x.status)} · ${x.aceitos}/${x.total} aceito(s)${x.falhas ? ` · ${x.falhas} falha(s)` : ''}</span>
        </summary>
        <div class="px-3.5 pb-3.5">${x.modo ? `<p class="text-xs text-cohab-medium mb-2">${x.modo === 'coletivo' ? 'Um único e-mail para todos' : 'Um e-mail para cada pessoa'}${(x.cc || []).length ? ` · Cc: ${h(x.cc.join(', '))}` : ''}${x.reply_to ? ` · Responder para: ${h(x.reply_to)}` : ''}</p>` : ''}${x.erro ? `<p class="text-xs text-cohab-medium mb-2">${h(x.erro)}</p>` : ''}<div class="rs-envios text-xs text-cohab-medium">Carregando…</div></div>
      </details>`).join('') : emptyState('fa-clock-rotate-left', 'Nenhum envio ainda.')}</div>`, true);
    $('ascomModalBox').querySelectorAll('details[data-exec]').forEach((d) => d.addEventListener('toggle', () => { if (d.open) loadEnviosExec(d); }, { once: true }));
  }

  async function loadEnviosExec(det) {
    const id = det.dataset.exec;
    const { data, error } = await sb.from('envios').select('email,nome,status,tentativas,erro,enviado_em,updated_at').eq('execucao_id', id).order('email');
    const box = det.querySelector('.rs-envios');
    if (error) { box.textContent = translateError(error); return; }
    const falhas = (data || []).filter((e) => ['falha', 'falha_definitiva'].includes(e.status)).length;
    const incertos = (data || []).filter((e) => e.status === 'incerto').length;
    box.innerHTML = `<div class="overflow-x-auto"><table class="w-full text-left text-xs"><thead><tr class="text-cohab-medium"><th class="py-1.5 pr-3">Destinatário</th><th class="py-1.5 pr-3">Situação</th><th class="py-1.5 pr-3">Tentativas</th><th class="py-1.5">Detalhe</th></tr></thead>
      <tbody>${(data || []).map((e) => { const s = ENVIO_STATUS[e.status] || { label: e.status, cls: '' }; return `<tr class="border-t border-cohab-border align-top">
        <td class="py-1.5 pr-3 text-cohab-graphite break-all">${h(e.email)}</td><td class="py-1.5 pr-3">${chip(s.label, s.cls)}</td><td class="py-1.5 pr-3">${e.tentativas}</td>
        <td class="py-1.5 text-cohab-medium break-words">${e.enviado_em ? h(fmtInst(e.enviado_em)) : ''}${e.erro ? ` ${h(e.erro)}` : ''}</td></tr>`; }).join('')}</tbody></table></div>
      ${(falhas || incertos) && can.admin() ? `<div class="mt-3 flex flex-wrap items-center gap-3">
        ${incertos ? `<label class="text-xs text-cohab-graphite flex items-center gap-1.5"><input type="checkbox" id="rsIncl_${id}" /> Incluir ${incertos} incerto(s) (pode duplicar se o provedor já tiver recebido)</label>` : ''}
        <button type="button" class="rs-btn" onclick="AscomInbox.retry('${id}', ${falhas}, ${incertos})"><i class="fa-solid fa-rotate-right"></i> Reenviar só as falhas</button></div>` : ''}`;
  }

  function retry(execId, falhas, incertos) {
    const incl = incertos && $(`rsIncl_${execId}`)?.checked;
    const n = falhas + (incl ? incertos : 0);
    if (!n) { showToast('Nada a reenviar com as opções escolhidas.', 'error'); return; }
    openConfirmModal('Reenviar falhas', `Reenviar para ${n} destinatário(s) com falha? Quem já teve o e-mail aceito não recebe de novo.`, async () => {
      const btn = $('confirmAcceptBtn'); setButtonLoading(btn, true, 'Reenviando…');
      const r = await callDisparos('retry_failed', { execucao_id: execId, confirm: true, incluir_incertos: !!incl });
      setButtonLoading(btn, false); closeConfirmModal();
      if (r.ok) { showToast(`${r.data.aceitos || 0} aceito(s) no reenvio${r.data.falhas ? ` · ${r.data.falhas} ainda com falha` : ''}.`, r.data.falhas ? 'error' : 'success'); loadEnvios(true); closeM(); }
    }, 'Reenviar');
  }

  // ---------------------------------------------------------------- destinatários
  function renderContatos() {
    const body = $('envBody'); const edit = can.admin();
    const q = stripAccents(M.contatoQ.toLowerCase());
    const list = M.contatos.filter((c) => !q || stripAccents(`${c.nome} ${c.email} ${c.setor || ''}`.toLowerCase()).includes(q));
    const gruposDe = (id) => M.membros.filter((m) => m.contato_id === id).map((m) => M.grupos.find((g) => g.id === m.grupo_id)?.nome).filter(Boolean);
    body.innerHTML = `${edit ? `<form id="ctForm" class="grid grid-cols-1 md:grid-cols-12 gap-2.5 bg-cohab-bg p-4 rounded-2xl border border-cohab-border" novalidate>
        <div class="md:col-span-4"><label for="ctNome" class="label-caps">Nome *</label><input id="ctNome" maxlength="120" class="input-base bg-surface" /></div>
        <div class="md:col-span-4"><label for="ctEmail" class="label-caps">E-mail institucional *</label><input id="ctEmail" type="email" maxlength="254" class="input-base bg-surface" placeholder="nome@cohab.mg.gov.br" /></div>
        <div class="md:col-span-3"><label for="ctSetor" class="label-caps">Setor</label><input id="ctSetor" maxlength="120" class="input-base bg-surface" list="ctSetoresList" /><datalist id="ctSetoresList">${M.setores.map((s) => `<option value="${h(s.nome)}">`).join('')}</datalist></div>
        <div class="md:col-span-1 flex items-end"><button type="submit" class="btn-primary h-10 w-full text-xs"><i class="fa-solid fa-plus"></i><span class="md:sr-only">Adicionar</span></button></div>
      </form>
      <details class="mt-3 rounded-2xl border border-cohab-border p-4"><summary class="text-sm font-bold cursor-pointer text-cohab-graphite"><i class="fa-solid fa-paste mr-1.5"></i>Colar vários e-mails</summary>
        <textarea id="ctColar" rows="3" class="input-base textarea-base mt-3" data-autogrow placeholder="Separe por vírgula, ponto e vírgula ou linha"></textarea>
        <div class="mt-2 flex flex-wrap items-center justify-between gap-2"><p id="ctColarInfo" class="text-xs text-cohab-medium"></p>
        <button type="button" class="rs-btn" onclick="AscomInbox.importContatos(this)"><i class="fa-solid fa-file-import"></i> Adicionar</button></div></details>` : ''}
      <div class="mt-4 relative"><label for="ctQ" class="sr-only">Pesquisar destinatários</label><i class="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-cohab-medium text-xs"></i>
        <input id="ctQ" type="search" value="${h(M.contatoQ)}" class="input-base pl-8" placeholder="Pesquisar por nome, e-mail ou setor" /></div>
      <p class="text-xs text-cohab-medium mt-2">${M.contatos.length} destinatário(s) · ${M.contatos.filter((c) => c.ativo).length} ativo(s). Destinatários não recebem conta no sistema.</p>
      <div class="mt-2 overflow-x-auto"><table class="w-full text-left text-xs min-w-[640px]"><thead><tr class="text-cohab-medium"><th class="py-2 pr-3">Nome</th><th class="py-2 pr-3">E-mail</th><th class="py-2 pr-3">Setor</th><th class="py-2 pr-3">Grupos</th><th class="py-2 pr-3">Situação</th><th class="py-2 text-right">Ações</th></tr></thead>
      <tbody>${list.map((c) => `<tr class="border-t border-cohab-border align-middle ${c.ativo ? '' : 'opacity-60'}">
        <td class="py-2 pr-3 font-bold text-cohab-graphite">${h(c.nome)}</td><td class="py-2 pr-3 break-all">${h(c.email)}</td><td class="py-2 pr-3">${h(c.setor || '—')}</td>
        <td class="py-2 pr-3">${h(gruposDe(c.id).join(', ') || '—')}</td>
        <td class="py-2 pr-3">${edit ? `<button type="button" class="rs-chip ${c.ativo ? 'cs-ativa' : 'cs-cancelada'}" onclick="AscomInbox.toggleContato('${c.id}')" aria-label="${c.ativo ? 'Desativar' : 'Ativar'} ${h(c.nome)}">${c.ativo ? 'Ativo' : 'Inativo'}</button>` : (c.ativo ? 'Ativo' : 'Inativo')}</td>
        <td class="py-2 text-right whitespace-nowrap">
          <button type="button" class="rs-icon" onclick="AscomInbox.contatoHist('${c.id}')" aria-label="Histórico de envios"><i class="fa-solid fa-clock-rotate-left"></i></button>
          ${edit ? `<button type="button" class="rs-icon" onclick="AscomInbox.editContato('${c.id}')" aria-label="Editar"><i class="fa-solid fa-pen"></i></button>
          <button type="button" class="rs-icon hover:!text-red-600" onclick="AscomInbox.removeContato('${c.id}')" aria-label="Remover"><i class="fa-regular fa-trash-can"></i></button>` : ''}</td></tr>`).join('') || `<tr><td colspan="6" class="py-6 text-center text-cohab-medium">${M.contatos.length ? 'Nenhum resultado.' : 'Nenhum destinatário cadastrado.'}</td></tr>`}</tbody></table></div>`;
    $('ctQ').addEventListener('input', (ev) => { M.contatoQ = ev.target.value; const pos = ev.target.selectionStart; renderContatos(); const n = $('ctQ'); n.focus(); n.setSelectionRange(pos, pos); });
    if (edit) {
      $('ctForm').addEventListener('submit', addContato);
      $('ctColar').addEventListener('input', (ev) => {
        const p = parseEmails(ev.target.value); const exist = new Set(M.contatos.map((c) => c.email));
        const novos = p.valid.filter((x) => !exist.has(x)).length;
        $('ctColarInfo').textContent = ev.target.value.trim() ? `${p.valid.length} válido(s) · ${novos} novo(s)${p.valid.length - novos ? ` · ${p.valid.length - novos} já cadastrado(s)` : ''}${p.dup ? ` · ${p.dup} repetido(s)` : ''}${p.invalid.length ? ` · ${p.invalid.length} inválido(s)` : ''}` : '';
      });
    }
  }

  async function addContato(ev) {
    ev.preventDefault();
    const nome = $('ctNome').value.trim(); const email = $('ctEmail').value.trim().toLowerCase(); const setor = $('ctSetor').value.trim();
    if (!nome) { showToast('Informe o nome.', 'error'); $('ctNome').focus(); return; }
    if (!EMAIL_RE.test(email)) { showToast('E-mail inválido.', 'error'); $('ctEmail').focus(); return; }
    const r = await dbRun(sb.from('contatos').insert({ nome, email, setor: setor || null }), 'Destinatário adicionado.');
    if (r.ok) await loadEnvios(true);
  }
  async function importContatos(btn) {
    const p = parseEmails($('ctColar').value); const exist = new Set(M.contatos.map((c) => c.email));
    const novos = p.valid.filter((x) => !exist.has(x)).map((email) => ({ nome: email.split('@')[0].replace(/[._-]+/g, ' ').trim() || email, email }));
    if (!novos.length) { showToast('Nenhum e-mail novo e válido para adicionar.', 'error'); return; }
    setButtonLoading(btn, true, 'Adicionando…');
    const r = await dbRun(sb.from('contatos').upsert(novos, { onConflict: 'email', ignoreDuplicates: true }), `${novos.length} destinatário(s) adicionado(s). Edite os nomes se quiser.`);
    setButtonLoading(btn, false);
    if (r.ok) await loadEnvios(true);
  }
  async function toggleContato(id) {
    const c = M.contatos.find((x) => x.id === id);
    const r = await dbRun(sb.from('contatos').update({ ativo: !c.ativo }).eq('id', id), c.ativo ? 'Destinatário desativado.' : 'Destinatário ativado.');
    if (r.ok) await loadEnvios(true);
  }
  function editContato(id) {
    const c = M.contatos.find((x) => x.id === id);
    openM(`${modalHead('Editar destinatário')}
      <form id="ctEdit" class="p-5 space-y-3" novalidate>
        <div><label for="ceNome" class="label-caps">Nome *</label><input id="ceNome" maxlength="120" class="input-base" value="${h(c.nome)}" /></div>
        <div><label for="ceEmail" class="label-caps">E-mail *</label><input id="ceEmail" type="email" maxlength="254" class="input-base" value="${h(c.email)}" /></div>
        <div><label for="ceSetor" class="label-caps">Setor</label><input id="ceSetor" maxlength="120" class="input-base" value="${h(c.setor || '')}" /></div>
        <div><p class="label-caps">Grupos</p><div class="flex flex-wrap gap-1.5">${M.grupos.map((g) => `<label class="rs-check"><input type="checkbox" data-g="${g.id}" ${M.membros.some((m) => m.grupo_id === g.id && m.contato_id === id) ? 'checked' : ''}/> ${h(g.nome)}</label>`).join('') || '<span class="text-xs text-cohab-medium">Nenhum grupo.</span>'}</div></div>
        <div class="flex justify-end gap-2 pt-2"><button type="button" class="rs-btn" onclick="AscomInbox.closeModal()">Cancelar</button><button type="submit" class="btn-primary h-9 px-3.5 text-xs">Salvar</button></div>
      </form>`);
    $('ctEdit').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const email = $('ceEmail').value.trim().toLowerCase();
      if (!$('ceNome').value.trim() || !EMAIL_RE.test(email)) { showToast('Confira nome e e-mail.', 'error'); return; }
      const r = await dbRun(sb.from('contatos').update({ nome: $('ceNome').value.trim(), email, setor: $('ceSetor').value.trim() || null }).eq('id', id));
      if (!r.ok) return;
      const want = new Set([...document.querySelectorAll('#ctEdit [data-g]')].filter((x) => x.checked).map((x) => x.dataset.g));
      const have = new Set(M.membros.filter((m) => m.contato_id === id).map((m) => m.grupo_id));
      const add = [...want].filter((g) => !have.has(g)).map((g) => ({ grupo_id: g, contato_id: id }));
      const rem = [...have].filter((g) => !want.has(g));
      if (add.length) await dbRun(sb.from('contato_grupo_membros').insert(add));
      if (rem.length) await dbRun(sb.from('contato_grupo_membros').delete().eq('contato_id', id).in('grupo_id', rem));
      showToast('Destinatário atualizado.'); closeM(); loadEnvios(true);
    });
  }
  function removeContato(id) {
    const c = M.contatos.find((x) => x.id === id);
    openConfirmModal('Remover destinatário', `Remover ${c.nome} (${c.email})? Ele sai de todos os grupos e campanhas. O histórico de envios é mantido. Se preferir, apenas desative.`, async () => {
      closeConfirmModal();
      const r = await dbRun(sb.from('contatos').delete().eq('id', id), 'Destinatário removido.');
      if (r.ok) loadEnvios(true);
    }, 'Remover');
  }
  async function contatoHist(id) {
    const c = M.contatos.find((x) => x.id === id);
    const { data, error } = await sb.from('envios').select('status,erro,enviado_em,tentativas,updated_at,campanha_execucoes(tipo,agendada_para,campanha_id)').eq('email', c.email).order('updated_at', { ascending: false }).limit(100);
    if (error) { showToast(translateError(error), 'error'); return; }
    openM(`${modalHead(`Envios para ${h(c.nome)}`, h(c.email))}
      <div class="p-5 overflow-y-auto">${(data || []).length ? `<table class="w-full text-left text-xs"><thead><tr class="text-cohab-medium"><th class="py-1.5 pr-3">Campanha</th><th class="py-1.5 pr-3">Programado para</th><th class="py-1.5 pr-3">Situação</th><th class="py-1.5">Detalhe</th></tr></thead><tbody>
        ${data.map((e) => { const s = ENVIO_STATUS[e.status] || { label: e.status, cls: '' }; const x = e.campanha_execucoes || {}; return `<tr class="border-t border-cohab-border align-top"><td class="py-1.5 pr-3 text-cohab-graphite">${h(M.campNames[x.campanha_id] || '—')}${x.tipo === 'teste' ? ' (teste)' : ''}</td>
          <td class="py-1.5 pr-3">${h(fmtInst(x.agendada_para))}</td><td class="py-1.5 pr-3">${chip(s.label, s.cls)}</td><td class="py-1.5 text-cohab-medium break-words">${h(e.erro || '')}</td></tr>`; }).join('')}</tbody></table>` : emptyState('fa-envelope', 'Nenhum envio para este destinatário.')}</div>`);
  }

  // ---------------------------------------------------------------- grupos
  function renderGrupos() {
    const body = $('envBody'); const edit = can.admin();
    body.innerHTML = `${edit ? `<form id="gpForm" class="flex flex-col sm:flex-row gap-2.5 bg-cohab-bg p-4 rounded-2xl border border-cohab-border" novalidate>
        <div class="flex-1"><label for="gpNome" class="label-caps">Novo grupo *</label><input id="gpNome" maxlength="80" class="input-base bg-surface" placeholder="Ex.: Gerências, Diretorias, Todos os setores" /></div>
        <div class="flex-1"><label for="gpDesc" class="label-caps">Descrição</label><input id="gpDesc" maxlength="300" class="input-base bg-surface" /></div>
        <div class="flex items-end"><button class="btn-primary h-10 px-4 text-xs" type="submit"><i class="fa-solid fa-plus"></i> Criar grupo</button></div></form>` : ''}
      <div class="mt-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">${M.grupos.map((g) => {
        const n = M.membros.filter((m) => m.grupo_id === g.id).length;
        return `<article class="rounded-2xl border border-cohab-border p-4 flex flex-col gap-2"><div class="flex items-start justify-between gap-2"><h3 class="font-extrabold text-sm text-cohab-graphiteDark break-words">${h(g.nome)}</h3><span class="rs-chip rs-tipo">${n} membro(s)</span></div>
          ${g.descricao ? `<p class="text-xs text-cohab-medium">${h(g.descricao)}</p>` : ''}
          ${edit ? `<div class="flex flex-wrap gap-1.5 pt-2 border-t border-cohab-border mt-auto"><button type="button" class="rs-btn" onclick="AscomInbox.groupMembers('${g.id}')"><i class="fa-solid fa-user-plus"></i> Membros</button>
          <button type="button" class="rs-btn rs-btn-danger" onclick="AscomInbox.removeGroup('${g.id}')"><i class="fa-regular fa-trash-can"></i> Excluir</button></div>` : ''}</article>`;
      }).join('') || `<div class="col-span-full bg-cohab-bg/50 rounded-2xl border border-dashed border-cohab-border">${emptyState('fa-users', 'Nenhum grupo criado.', 'Grupos facilitam escolher o público de uma campanha.')}</div>`}</div>`;
    if (edit) $('gpForm').addEventListener('submit', async (ev) => {
      ev.preventDefault(); const nome = $('gpNome').value.trim(); if (!nome) { $('gpNome').focus(); return; }
      const r = await dbRun(sb.from('contato_grupos').insert({ nome, descricao: $('gpDesc').value.trim() || null }), 'Grupo criado.');
      if (r.ok) loadEnvios(true);
    });
  }
  function groupMembers(gid) {
    const g = M.grupos.find((x) => x.id === gid);
    const sel = new Set(M.membros.filter((m) => m.grupo_id === gid).map((m) => m.contato_id));
    openM(`${modalHead(`Membros · ${h(g.nome)}`, 'Marque quem faz parte deste grupo.')}
      <div class="p-5 overflow-y-auto space-y-2"><input id="gmQ" type="search" class="input-base" placeholder="Filtrar…" aria-label="Filtrar contatos" />
      <div id="gmList" class="space-y-0.5"></div></div>
      <div class="p-4 border-t border-cohab-border flex justify-end gap-2 shrink-0"><button type="button" class="rs-btn" onclick="AscomInbox.closeModal()">Cancelar</button><button type="button" id="gmSave" class="btn-primary h-9 px-3.5 text-xs">Salvar membros</button></div>`);
    const draw = () => {
      const q = stripAccents($('gmQ').value.toLowerCase());
      $('gmList').innerHTML = M.contatos.filter((c) => !q || stripAccents(`${c.nome} ${c.email} ${c.setor || ''}`.toLowerCase()).includes(q)).map((c) => `<label class="flex items-center gap-2 text-xs px-2 py-1.5 rounded-lg hover:bg-cohab-bg cursor-pointer"><input type="checkbox" data-c="${c.id}" ${sel.has(c.id) ? 'checked' : ''}/> <strong class="text-cohab-graphite">${h(c.nome)}</strong> <span class="text-cohab-medium truncate">${h(c.email)}</span></label>`).join('') || '<p class="text-xs text-cohab-medium">Nenhum destinatário cadastrado.</p>';
    };
    draw();
    $('gmQ').addEventListener('input', draw);
    $('gmList').addEventListener('change', (ev) => { const id = ev.target.dataset.c; if (id) ev.target.checked ? sel.add(id) : sel.delete(id); });
    $('gmSave').addEventListener('click', async () => {
      const have = new Set(M.membros.filter((m) => m.grupo_id === gid).map((m) => m.contato_id));
      const add = [...sel].filter((c) => !have.has(c)).map((c) => ({ grupo_id: gid, contato_id: c }));
      const rem = [...have].filter((c) => !sel.has(c));
      if (add.length) { const r = await dbRun(sb.from('contato_grupo_membros').insert(add)); if (!r.ok) return; }
      if (rem.length) { const r = await dbRun(sb.from('contato_grupo_membros').delete().eq('grupo_id', gid).in('contato_id', rem)); if (!r.ok) return; }
      showToast('Membros atualizados.'); closeM(); loadEnvios(true);
    });
  }
  function removeGroup(gid) {
    const g = M.grupos.find((x) => x.id === gid);
    openConfirmModal('Excluir grupo', `Excluir o grupo "${g.nome}"? Os destinatários continuam cadastrados; campanhas que usavam o grupo deixam de incluí-lo.`, async () => {
      closeConfirmModal(); const r = await dbRun(sb.from('contato_grupos').delete().eq('id', gid), 'Grupo excluído.'); if (r.ok) loadEnvios(true);
    }, 'Excluir');
  }

  // ---------------------------------------------------------------- setores
  // ---------------------------------------------------------------- configurações de envio
  function modoTexto() {
    const c = M.cfg || {};
    if (c.coletivo === false) return 'Cada pessoa recebe o e-mail separadamente; ninguém vê os outros endereços.';
    return `Vai um único e-mail para todos: os destinatários veem os endereços uns dos outros${(c.cc || []).length ? `, com cópia para ${c.cc.join(', ')}` : ''}.`;
  }
  function audienceEmails(campId) {
    const d = M.dest.filter((x) => x.campanha_id === campId);
    const ids = new Set(d.filter((x) => x.contato_id).map((x) => x.contato_id));
    const gids = new Set(d.filter((x) => x.grupo_id).map((x) => x.grupo_id));
    M.membros.filter((m) => gids.has(m.grupo_id)).forEach((m) => ids.add(m.contato_id));
    return [...new Set([...ids].map((id) => M.contatos.find((c) => c.id === id)).filter((c) => c?.ativo).map((c) => String(c.email).toLowerCase()))].sort();
  }
  function resumoDestinatarios(campId) {
    const c = M.cfg || {}; const list = audienceEmails(campId);
    const mostra = list.slice(0, 15).join(', ') + (list.length > 15 ? ` e mais ${list.length - 15}` : '');
    const cc = c.coletivo === false ? [] : (c.cc || []).filter((e) => !list.includes(e));
    return [
      c.coletivo === false ? `Modo: um e-mail separado para cada pessoa (${list.length} mensagens).`
        : `Modo: um único e-mail para todos${list.length > 90 ? ` (dividido em ${Math.ceil(list.length / 90)} mensagens de até 90 pessoas)` : ''}.`,
      `Para (${list.length}): ${mostra || '—'}`,
      cc.length ? `Cc: ${cc.join(', ')}` : '',
      c.reply_to ? `Responder para: ${c.reply_to}` : '',
    ].filter(Boolean).join('\n');
  }
  function renderConfig() {
    const body = $('envBody'); const edit = can.admin(); const c = M.cfg || {};
    const remet = M.provider?.remetente || 'conta de envio';
    body.innerHTML = `<form id="cfgForm" class="space-y-4" novalidate>
      <p class="text-xs text-cohab-medium">Vale para todos os envios: agendados, recorrentes, “Enviar agora” e testes. O e-mail continua saindo pela conta do Google; a cópia e as respostas vão para o e-mail institucional (Outlook).</p>
      <section class="rounded-2xl border border-cohab-border p-4 space-y-3">
        <label class="flex items-start gap-3 cursor-pointer">
          <input type="checkbox" id="cfgColetivo" class="mt-1 w-4 h-4 accent-[#B84231] shrink-0" ${c.coletivo !== false ? 'checked' : ''} ${edit ? '' : 'disabled'} />
          <span><span class="font-extrabold text-sm text-cohab-graphite block">Envio coletivo: um único e-mail para todos</span>
          <span class="text-xs text-cohab-medium">Todos os endereços da lista vão juntos no campo “Para”, e a cópia (Cc) entra uma vez só. Quem recebe pode usar “Responder a todos” e manter todo mundo na conversa.</span></span>
        </label>
        <p class="rs-banner is-warn !text-xs"><i class="fa-solid fa-user-shield"></i><span>No envio coletivo, todos veem os endereços uns dos outros. Desligue se a lista tiver pessoas que não devem se ver: aí cada uma recebe separado e a cópia não é usada (para não gerar uma cópia por pessoa).</span></p>
      </section>
      <section class="rounded-2xl border border-cohab-border p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
        <div><label for="cfgCc" class="label-caps">Em cópia (Cc)</label>
          <textarea id="cfgCc" rows="3" class="input-base textarea-base" placeholder="Um e-mail por linha" ${edit ? '' : 'disabled'}>${h((c.cc || []).join('\n'))}</textarea>
          <p class="text-[11px] text-cohab-medium mt-1">Até 10 endereços. Padrão: acs@cohab.mg.gov.br.</p></div>
        <div><label for="cfgReply" class="label-caps">Responder para (Reply-To)</label>
          <input id="cfgReply" type="email" class="input-base" value="${h(c.reply_to || '')}" placeholder="acs@cohab.mg.gov.br" ${edit ? '' : 'disabled'} />
          <p class="text-[11px] text-cohab-medium mt-1">Quando alguém clica em “Responder”, a resposta vai para este endereço, mesmo o e-mail tendo saído pela conta do Google.</p></div>
      </section>
      <section class="rounded-xl bg-cohab-bg/60 border border-cohab-border p-3">
        <p class="text-[11px] font-bold text-cohab-medium uppercase tracking-wide mb-1">Como o e-mail sai</p>
        <pre id="cfgPrev" class="text-xs text-cohab-graphite whitespace-pre-wrap break-words font-sans"></pre>
      </section>
      ${edit ? '<div class="flex justify-end"><button type="submit" class="btn-primary h-9 px-4 text-xs"><i class="fa-regular fa-floppy-disk"></i> Salvar configurações</button></div>'
        : '<p class="rs-banner is-warn !text-xs"><i class="fa-solid fa-shield-halved"></i><span>Para alterar, entre com a verificação em 2 etapas.</span></p>'}
    </form>`;
    const read = () => ({
      coletivo: $('cfgColetivo').checked,
      cc: [...new Set($('cfgCc').value.split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))],
      reply_to: $('cfgReply').value.trim().toLowerCase(),
    });
    const prev = () => {
      const v = read();
      $('cfgPrev').textContent = [`De: ${remet}`,
        v.coletivo ? 'Para: todos os e-mails da lista, juntos (até 90 por mensagem)' : 'Para: uma pessoa por mensagem',
        v.coletivo ? `Cc: ${v.cc.join(', ') || '(nenhum)'}` : 'Cc: não é usado no envio separado',
        `Responder para: ${v.reply_to || '(o próprio remetente)'}`].join('\n');
    };
    prev();
    const form = $('cfgForm');
    form.addEventListener('input', prev); form.addEventListener('change', prev);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault(); if (!edit) return;
      const v = read();
      const bad = v.cc.filter((x) => !EMAIL_RE.test(x));
      if (bad.length) { showToast(`E-mail inválido em cópia: ${bad.join(', ')}`, 'error'); $('cfgCc').focus(); return; }
      if (v.cc.length > 10) { showToast('Use no máximo 10 endereços em cópia.', 'error'); $('cfgCc').focus(); return; }
      if (v.reply_to && !EMAIL_RE.test(v.reply_to)) { showToast('E-mail de resposta inválido.', 'error'); $('cfgReply').focus(); return; }
      const btn = form.querySelector('button[type="submit"]'); setButtonLoading(btn, true, 'Salvando…');
      const r = await dbRun(sb.from('config_envio').update({ coletivo: v.coletivo, cc: v.cc, reply_to: v.reply_to || null }).eq('id', 1).select().single(), 'Configurações de envio salvas.');
      setButtonLoading(btn, false);
      if (r.ok) {
        M.cfg = r.data;
        sb.rpc('log_event', { p_acao: 'SUGESTÃO', p_detalhe: `Configurações de envio: ${v.coletivo ? 'coletivo' : 'individual'}; Cc: ${v.cc.join(', ') || '—'}; Responder para: ${v.reply_to || '—'}.` }).then(() => {}, () => {});
        renderConfig();
      }
    });
  }

  function renderSetores() {
    const body = $('envBody'); const edit = can.admin();
    const sugeridos = M.setores.filter((s) => s.sugerido);
    body.innerHTML = `<p class="text-xs text-cohab-medium mb-3">Lista que aparece no formulário: a pessoa digita e escolhe a sua. Se não encontrar, ela pode adicionar o nome, que chega aqui para você aprovar ou recusar.</p>
      ${edit ? `<form id="stForm" class="flex flex-col sm:flex-row gap-2.5 bg-cohab-bg p-4 rounded-2xl border border-cohab-border" novalidate>
        <div class="flex-1"><label for="stNome" class="label-caps">Setor</label><textarea id="stNome" rows="1" data-autogrow class="input-base bg-surface textarea-base" placeholder="Um por linha para adicionar vários"></textarea></div>
        <div class="flex items-end"><button class="btn-primary h-10 px-4 text-xs" type="submit"><i class="fa-solid fa-plus"></i> Adicionar</button></div></form>` : ''}
      ${sugeridos.length ? `<div class="mt-4 rounded-2xl border border-amber-300 bg-amber-50 p-4">
        <h4 class="font-extrabold text-sm text-cohab-graphite"><i class="fa-solid fa-circle-plus mr-1.5 text-amber-600"></i>Sugeridos por quem preencheu o formulário</h4>
        <p class="text-[11px] text-cohab-medium mt-0.5 mb-3">Aprove para aparecer na lista, ou recuse para não aparecer. A resposta da pessoa já chegou normalmente.</p>
        <ul class="space-y-2">${sugeridos.map((s) => `<li class="flex flex-wrap items-center justify-between gap-2 bg-surface rounded-xl border border-cohab-border px-3 py-2"><span class="text-sm font-semibold text-cohab-graphite break-words">${h(s.nome)}</span>
          ${edit ? `<span class="flex gap-1.5"><button type="button" class="rs-btn" onclick="AscomInbox.aprovarSetor('${s.id}', true)"><i class="fa-solid fa-check"></i> Aprovar</button><button type="button" class="rs-btn rs-btn-danger" onclick="AscomInbox.aprovarSetor('${s.id}', false)"><i class="fa-solid fa-xmark"></i> Recusar</button></span>` : ''}</li>`).join('')}</ul>
      </div>` : ''}
      <ul class="mt-4 flex flex-wrap gap-2">${M.setores.filter((s) => !s.sugerido).map((s) => `<li class="rs-setor ${s.ativo ? '' : 'opacity-60'}"><span>${h(s.nome)}</span>
        ${edit ? `<button type="button" onclick="AscomInbox.toggleSetor('${s.id}')" class="rs-icon" aria-label="${s.ativo ? 'Ocultar do formulário' : 'Mostrar no formulário'}" title="${s.ativo ? 'Ocultar do formulário' : 'Mostrar no formulário'}"><i class="fa-regular ${s.ativo ? 'fa-eye' : 'fa-eye-slash'}"></i></button>
        <button type="button" onclick="AscomInbox.removeSetor('${s.id}')" class="rs-icon hover:!text-red-600" aria-label="Remover"><i class="fa-solid fa-xmark"></i></button>` : ''}</li>`).join('') || '<li class="text-xs text-cohab-medium">Nenhum setor cadastrado.</li>'}</ul>`;
    if (edit) $('stForm').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const exist = new Set(M.setores.map((s) => s.nome.toLowerCase()));
      const nomes = [...new Set($('stNome').value.split('\n').map((x) => x.trim()).filter((x) => x.length >= 2 && x.length <= 120 && x.toLowerCase() !== 'outro'))].filter((x) => !exist.has(x.toLowerCase()));
      if (!nomes.length) { showToast('Informe setores novos (mín. 2 caracteres).', 'error'); return; }
      const r = await dbRun(sb.from('setores').insert(nomes.map((nome) => ({ nome }))), `${nomes.length} setor(es) adicionado(s).`);
      if (r.ok) loadEnvios(true);
    });
  }
  async function aprovarSetor(id, ok) {
    const r = await dbRun(sb.from('setores').update({ sugerido: false, ativo: !!ok }).eq('id', id), ok ? 'Setor aprovado: já aparece no formulário.' : 'Sugestão recusada.');
    if (r.ok) loadEnvios(true);
  }
  async function toggleSetor(id) { const s = M.setores.find((x) => x.id === id); const r = await dbRun(sb.from('setores').update({ ativo: !s.ativo }).eq('id', id)); if (r.ok) loadEnvios(true); }
  function removeSetor(id) {
    const s = M.setores.find((x) => x.id === id);
    openConfirmModal('Remover setor', `Remover "${s.nome}" da lista do formulário? Respostas antigas continuam com o nome informado.`, async () => {
      closeConfirmModal(); const r = await dbRun(sb.from('setores').delete().eq('id', id), 'Setor removido.'); if (r.ok) loadEnvios(true);
    }, 'Remover');
  }

  window.AscomInbox = {
    setPane, renderShell, onReload, afterConvert, closeModal: closeM,
    refresh: () => { loadRespostas(); if (M.pane === 'envios') loadEnvios(); },
    open: (id) => openResposta(id), panel, setStatus, addNote, forward, requestMore, convert, copyPortal, toSuggestion, remove,
    sub: (k) => { M.enviosSub = k; renderEnvios(); },
    toggleNotifs, notifGo,
    editCampanha, saveCampanha, activate, pause, cancel, duplicate, removeCampanha, sendNow, preview, sendTest, history, retry,
    aprovarSetor, importContatos, toggleContato, editContato, removeContato, contatoHist, groupMembers, removeGroup, toggleSetor, removeSetor,
    _parseEmails: parseEmails, _resumo: resumoDestinatarios,
  };
})();
