/* =============================================================================
 * Ações rápidas nas caixas de demanda: Duplicar e Mover
 * Desktop: botão direito sobre a demanda. Celular: pressionar e segurar.
 * Abre um menu pequeno; cada opção abre um calendário compacto para escolher a data,
 * com Confirmar e Cancelar. O banco faz a operação (pauta_duplicar / pauta_mover),
 * confere a permissão e registra no histórico.
 * ========================================================================== */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHTML(String(t ?? ''));
  const SEMANA = ['D', 'S', 'T', 'Q', 'Q', 'S', 'S'];
  const DIAS = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const pad = (n) => String(n).padStart(2, '0');
  const isoDe = (y, m, d) => `${y}-${pad(m + 1)}-${pad(d)}`;

  let alvo = null;          // pauta do menu
  let abertoEm = 0;         // evita abrir duas vezes (toque longo + contextmenu do Android)
  let bloquearClique = 0;   // depois do toque longo, o "clique" não abre a pauta
  const picker = { acao: null, ano: 0, mes: 0, escolhido: null };

  function pautaDe(el) {
    const id = el?.closest?.('[data-pauta-card]')?.getAttribute('data-pauta-card');
    return id ? state.pautas.find(p => p.id === id) : null;
  }

  function posicionar(el, x, y) {
    const r = el.getBoundingClientRect(), m = 8;
    const left = Math.max(m, Math.min(x, window.innerWidth - r.width - m));
    const top = y + r.height + m > window.innerHeight ? Math.max(m, y - r.height) : y;
    el.style.left = `${left}px`;
    el.style.top = `${Math.max(m, Math.min(top, window.innerHeight - r.height - m))}px`;
  }

  // ---------------------------------------------------------------- menu
  function abrirMenu(pauta, x, y) {
    if (!pauta || !can.edit()) return false;
    if (Date.now() - abertoEm < 700) return true;
    abertoEm = Date.now();
    fecharPicker();
    closeAllDropdowns?.();
    alvo = pauta;
    const m = $('ctxMenu');
    m.innerHTML = `
      <p class="ctx-titulo" title="${esc(pauta.titulo)}">${esc(pauta.titulo)}</p>
      <button type="button" role="menuitem" class="ctx-item" data-ctx="duplicar"><i class="fa-regular fa-copy"></i><span>Duplicar</span><small>escolher a data da cópia</small></button>
      <button type="button" role="menuitem" class="ctx-item" data-ctx="mover"><i class="fa-regular fa-calendar"></i><span>Mover</span><small>escolher a nova data</small></button>`;
    m.classList.remove('hidden');
    m.style.left = '-9999px'; m.style.top = '0px';
    requestAnimationFrame(() => { posicionar(m, x, y); m.querySelector('.ctx-item')?.focus({ preventScroll: true }); });
    return true;
  }
  function fecharMenu() { $('ctxMenu')?.classList.add('hidden'); }

  // ---------------------------------------------------------------- calendário compacto
  function abrirPicker(acao) {
    if (!alvo) return;
    const m = $('ctxMenu'), r = m.getBoundingClientRect();
    fecharMenu();
    const [y, mo] = alvo.data.split('-').map(Number);
    Object.assign(picker, { acao, ano: y, mes: mo - 1, escolhido: null, x: r.left, y: r.top });
    renderPicker();
    const p = $('ctxPicker');
    p.classList.remove('hidden');
    if (window.matchMedia('(max-width: 639px)').matches) { p.style.left = ''; p.style.top = ''; p.classList.add('is-sheet'); }
    else { p.classList.remove('is-sheet'); p.style.left = '-9999px'; requestAnimationFrame(() => posicionar(p, picker.x, picker.y)); }
    $('ctxPickerVeu').classList.remove('hidden');
    setTimeout(() => p.querySelector('.ctxp-dia.is-orig, .ctxp-dia')?.focus({ preventScroll: true }), 60);
  }
  function fecharPicker() {
    $('ctxPicker')?.classList.add('hidden');
    $('ctxPickerVeu')?.classList.add('hidden');
  }

  function renderPicker() {
    const { acao, ano, mes, escolhido } = picker;
    const hoje = todayISO(), orig = alvo.data;
    const feriados = getHolidaysForYear(ano);
    const primeiro = new Date(ano, mes, 1).getDay(), dias = new Date(ano, mes + 1, 0).getDate();
    let cel = '';
    for (let i = 0; i < primeiro; i++) cel += '<span></span>';
    for (let d = 1; d <= dias; d++) {
      const iso = isoDe(ano, mes, d), fer = feriados[iso];
      const fds = [0, 6].includes(new Date(ano, mes, d).getDay());
      const cls = ['ctxp-dia', iso === hoje ? 'is-hoje' : '', iso === orig ? 'is-orig' : '', iso === escolhido ? 'is-sel' : '', fds ? 'is-fds' : '', fer ? 'is-feriado' : ''].filter(Boolean).join(' ');
      const dica = [iso === orig ? 'Data atual da demanda' : '', iso === hoje ? 'Hoje' : '', fer ? fer.nome : ''].filter(Boolean).join(' · ');
      cel += `<button type="button" class="${cls}" data-dia="${iso}" ${dica ? `data-tip="${esc(dica)}"` : ''} aria-label="${d} de ${MONTH_NAMES[mes]}${dica ? `, ${esc(dica)}` : ''}" aria-pressed="${iso === escolhido}">${d}</button>`;
    }
    const mesmo = acao === 'mover' && escolhido === orig;
    const dt = escolhido ? new Date(escolhido + 'T12:00:00') : null;
    $('ctxPicker').innerHTML = `
      <div class="ctxp-head">
        <span class="ctxp-ico"><i class="${acao === 'duplicar' ? 'fa-regular fa-copy' : 'fa-regular fa-calendar'}"></i></span>
        <div class="min-w-0">
          <p class="ctxp-acao">${acao === 'duplicar' ? 'Duplicar para' : 'Mover para'}</p>
          <p class="ctxp-pauta" title="${esc(alvo.titulo)}">${esc(alvo.titulo)}</p>
        </div>
      </div>
      <div class="ctxp-nav">
        <button type="button" data-nav="-1" aria-label="Mês anterior"><i class="fa-solid fa-chevron-left"></i></button>
        <strong>${MONTH_NAMES[mes]} ${ano}</strong>
        <button type="button" data-nav="1" aria-label="Próximo mês"><i class="fa-solid fa-chevron-right"></i></button>
      </div>
      <div class="ctxp-grade" role="grid">${SEMANA.map(s => `<span class="ctxp-sem">${s}</span>`).join('')}${cel}</div>
      <p class="ctxp-info">${escolhido ? (mesmo ? 'A demanda já está nesta data.' : `${acao === 'duplicar' ? 'Cópia em' : 'Nova data:'} <strong>${DIAS[dt.getDay()]}, ${formatDateBR(escolhido)}</strong>`) : `Escolha um dia. Data atual: <strong>${formatDateBR(orig)}</strong>`}</p>
      <div class="ctxp-foot">
        <button type="button" class="foot-btn" data-ctxp="cancelar">Cancelar</button>
        <button type="button" class="btn-primary foot-btn-primary" data-ctxp="confirmar" ${!escolhido || mesmo ? 'disabled' : ''}>${acao === 'duplicar' ? 'Duplicar' : 'Mover'}</button>
      </div>`;
  }

  async function confirmar(btn) {
    const { acao, escolhido } = picker;
    if (!alvo || !escolhido) return;
    const pauta = alvo;
    setButtonLoading(btn, true, acao === 'duplicar' ? 'Duplicando…' : 'Movendo…');
    const res = acao === 'duplicar'
      ? await dbRun(sb.rpc('pauta_duplicar', { p_id: pauta.id, p_data: escolhido }), `Cópia criada em ${formatDateBR(escolhido)}.`)
      : await dbRun(sb.rpc('pauta_mover', { p_id: pauta.id, p_data: escolhido }), `Demanda movida para ${formatDateBR(escolhido)}.`);
    setButtonLoading(btn, false);
    if (!res.ok) return;
    fecharPicker();
    if (acao === 'mover') { pauta.data = escolhido; pauta.nivel = calcNivel(pauta); renderAll(); }
    await loadAll();
  }

  // ---------------------------------------------------------------- eventos
  document.addEventListener('contextmenu', (e) => {
    if (e.target.closest('input, textarea, select, [contenteditable], .modal-wrap, [data-modal]')) return;
    const p = pautaDe(e.target);
    if (!p || !can.edit()) return;
    e.preventDefault();
    abrirMenu(p, e.clientX, e.clientY);
  });

  let toque = null;
  document.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1 || e.target.closest('input, textarea, select, button, [data-dropdown-root], [data-modal]')) return;
    const p = pautaDe(e.target);
    if (!p || !can.edit()) return;
    const t = e.touches[0];
    const card = e.target.closest('[data-pauta-card]');
    toque = { x: t.clientX, y: t.clientY, card, timer: setTimeout(() => {
      card.classList.add('ctx-segurando');
      setTimeout(() => card.classList.remove('ctx-segurando'), 250);
      navigator.vibrate?.(12);
      bloquearClique = Date.now();
      abrirMenu(p, toque.x, toque.y);
      toque = null;
    }, 500) };
  }, { passive: true });
  const cancelarToque = () => { if (toque) { clearTimeout(toque.timer); toque = null; } };
  document.addEventListener('touchmove', (e) => {
    if (!toque) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - toque.x, t.clientY - toque.y) > 10) cancelarToque();
  }, { passive: true });
  document.addEventListener('touchend', cancelarToque, { passive: true });
  document.addEventListener('touchcancel', cancelarToque, { passive: true });
  // o "clique" que vem logo depois do toque longo não abre a pauta
  document.addEventListener('click', (e) => {
    if (bloquearClique && Date.now() - bloquearClique < 800) {
      e.preventDefault(); e.stopPropagation(); bloquearClique = 0;
    }
  }, true);

  document.addEventListener('click', (e) => {
    const m = $('ctxMenu');
    if (m && !m.classList.contains('hidden')) {
      const item = e.target.closest('[data-ctx]');
      if (item) { abrirPicker(item.dataset.ctx); return; }
      if (!e.target.closest('#ctxMenu')) fecharMenu();
    }
    const p = $('ctxPicker');
    if (!p || p.classList.contains('hidden')) return;
    if (e.target.id === 'ctxPickerVeu') { fecharPicker(); return; }
    const dia = e.target.closest('[data-dia]');
    if (dia) { picker.escolhido = dia.dataset.dia; renderPicker(); p.querySelector(`[data-dia="${picker.escolhido}"]`)?.focus({ preventScroll: true }); return; }
    const nav = e.target.closest('[data-nav]');
    if (nav) { const d = new Date(picker.ano, picker.mes + Number(nav.dataset.nav), 1); picker.ano = d.getFullYear(); picker.mes = d.getMonth(); renderPicker(); return; }
    const b = e.target.closest('[data-ctxp]');
    if (b?.dataset.ctxp === 'cancelar') fecharPicker();
    if (b?.dataset.ctxp === 'confirmar' && !b.disabled) confirmar(b);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const p = $('ctxPicker'), m = $('ctxMenu');
    if (p && !p.classList.contains('hidden')) { e.stopPropagation(); fecharPicker(); }
    else if (m && !m.classList.contains('hidden')) { e.stopPropagation(); fecharMenu(); }
  }, true);
  window.addEventListener('resize', () => { fecharMenu(); });
  document.addEventListener('scroll', (e) => { if (!e.target.closest?.('#ctxMenu, #ctxPicker')) fecharMenu(); }, true);

  window.AcoesRapidas = { abrirMenu, abrirPicker, fecharMenu, fecharPicker };
})();
