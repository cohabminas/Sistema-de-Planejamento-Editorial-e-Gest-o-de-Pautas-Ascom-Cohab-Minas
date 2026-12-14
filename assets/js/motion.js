/* =============================================================================
 * Movimento e microinterações (v3.3)
 * Camada única de animações: não muda layout nem regras do sistema.
 * - Curvas "spring" suaves (como no iOS), só com transform/opacity sempre que possível.
 * - Respeita "reduzir movimento" do sistema operacional.
 * ========================================================================== */
(function () {
  'use strict';
  const reduz = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ativo = () => !reduz.matches && !document.hidden;
  const temLinear = window.CSS && CSS.supports && CSS.supports('transition-timing-function', 'linear(0, 1)');
  // mola amortecida (≈4% de sobra) e mola mais viva (≈9%) para seleção de itens
  const SPRING = temLinear ? 'linear(0, 0.04, 0.138, 0.266, 0.403, 0.536, 0.657, 0.76, 0.844, 0.911, 0.96, 0.995, 1.017, 1.031, 1.037, 1.038, 1.036, 1.032, 1.027, 1.022, 1.017, 1.012, 1.009, 1.005, 1.003, 1.001, 1)' : 'cubic-bezier(.34, 1.3, .64, 1)';
  const OUT = 'cubic-bezier(.22, 1, .36, 1)';
  const $ = (id) => document.getElementById(id);

  /** Pequeno "pulo" elástico (seleção de chip, item novo). */
  function pop(el) {
    if (!el || !ativo()) return;
    el.classList.remove('mi-pop');
    void el.offsetWidth; // reinicia a animação
    el.classList.add('mi-pop');
    el.addEventListener('animationend', () => el.classList.remove('mi-pop'), { once: true });
  }

  /** Anima a altura de um elemento entre o antes e o depois de uma mudança (FLIP). */
  function altura(el, mudar, dur = 380) {
    if (!el || !ativo()) { mudar(); return; }
    const h0 = el.getBoundingClientRect().height;
    mudar();
    const h1 = el.getBoundingClientRect().height;
    if (!h0 || !h1 || Math.abs(h1 - h0) < 2) return;
    const antes = el.style.overflow;
    el.style.overflow = 'hidden';
    const a = el.animate([{ height: `${h0}px` }, { height: `${h1}px` }], { duration: dur, easing: SPRING });
    const fim = () => { el.style.overflow = antes; };
    a.onfinish = fim; a.oncancel = fim;
  }

  /** Entrada em cascata (fade + leve subida). */
  function entrar(els, { passo = 28, max = 12, dist = 6 } = {}) {
    if (!ativo()) return;
    [...els].slice(0, max).forEach((el, i) => {
      el.animate(
        [{ opacity: 0, transform: `translateY(${dist}px) scale(.985)` }, { opacity: 1, transform: 'none' }],
        { duration: 360, delay: i * passo, easing: SPRING, fill: 'backwards' }
      );
    });
  }

  window.Motion = { pop, altura, entrar, SPRING, OUT };

  // ---------------------------------------------------------------- seleção de chips (categorização, formatos, classificação…)
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (!(t instanceof HTMLInputElement) || (t.type !== 'checkbox' && t.type !== 'radio')) return;
    if (!t.closest('label')) return;
    pop(t.nextElementSibling);
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('.modal-status-btn, .seg-toggle button, .log-switch button, [data-sug-pane]');
    if (b) pop(b);
  });

  // ---------------------------------------------------------------- calendário
  // espera a função do sistema existir (o portal público não tem calendário: desiste em ~3 s)
  const aguardar = (nome, fn) => {
    let n = 0;
    const tentar = () => {
      if (typeof window[nome] === 'function') return fn(window[nome]);
      if (++n < 100) setTimeout(tentar, 30);
    };
    tentar();
  };

  // "Mostrar mais / menos": a semana cresce e encolhe com mola
  aguardar('toggleWeekExpand', (orig) => {
    window.toggleWeekExpand = function (iso) {
      const celulas = () => [...document.querySelectorAll(`#calendarGrid .cal-cell[data-week="${iso}"]`)];
      const h0 = celulas()[0]?.getBoundingClientRect().height || 0;
      orig(iso);
      const cs = celulas();
      if (!ativo() || !h0 || !cs.length) return;
      const h1 = cs[0].getBoundingClientRect().height;
      if (Math.abs(h1 - h0) < 2) return;
      cs.forEach((c) => {
        c.style.overflow = 'hidden';
        const a = c.animate([{ height: `${h0}px` }, { height: `${h1}px` }], { duration: 440, easing: SPRING });
        const fim = () => { c.style.overflow = ''; };
        a.onfinish = fim; a.oncancel = fim;
        if (h1 > h0) entrar([...c.querySelectorAll('.cal-full-card')].slice(1), { passo: 40, dist: -6 });
      });
    };
  });

  // Seleção do dia: o destaque "acende" no dia novo e "apaga" no anterior; a lista entra em cascata
  aguardar('selectCalendarDay', (orig) => {
    window.selectCalendarDay = function (iso) {
      const antes = document.querySelector('#calendarGrid .cal-cell[data-hl]')?.dataset.iso;
      const painel = $('calendarDayPanel');
      const h0 = painel?.getBoundingClientRect().height || 0;
      orig(iso);
      if (!ativo()) return;
      const agora = document.querySelector('#calendarGrid .cal-cell[data-hl]');
      if (agora && agora.dataset.iso !== antes) {
        agora.classList.add('mi-sel');
        const velho = antes && document.querySelector(`#calendarGrid .cal-cell[data-iso="${antes}"]`);
        velho?.classList.add('mi-unsel');
      }
      if (painel) {
        const h1 = painel.getBoundingClientRect().height;
        if (h0 && h1 && Math.abs(h1 - h0) > 2) {
          const a = painel.animate([{ height: `${h0}px` }, { height: `${h1}px` }], { duration: 420, easing: SPRING });
          painel.style.overflow = 'hidden';
          const fim = () => { painel.style.overflow = ''; };
          a.onfinish = fim; a.oncancel = fim;
        }
        entrar(painel.querySelectorAll('.day-panel-head, .day-panel-list > *'), { passo: 35 });
      }
    };
  });

  // Troca de mês / modo de exibição: desliza de leve na direção da navegação
  aguardar('renderCalendar', (orig) => {
    let ultimo = null;
    window.renderCalendar = function (...args) {
      const r = orig.apply(this, args);
      try {
        const chave = `${currentYear}-${String(currentMonth).padStart(2, '0')}-${typeof calView !== 'undefined' ? calView : ''}`;
        const grid = $('calendarGrid');
        if (ultimo && chave !== ultimo && grid && grid.offsetParent && ativo()) {
          const dir = chave.slice(0, 7) > ultimo.slice(0, 7) ? 1 : chave.slice(0, 7) < ultimo.slice(0, 7) ? -1 : 0;
          grid.animate(
            [{ opacity: 0, transform: `translateX(${dir * 14}px)` }, { opacity: 1, transform: 'none' }],
            { duration: 380, easing: SPRING }
          );
        }
        ultimo = chave;
      } catch (_) { /* nada */ }
      return r;
    };
  });

  // Categorização: abre e recolhe acompanhando a altura
  aguardar('collapseCatBox', (orig) => {
    window.collapseCatBox = function (fechar) {
      const box = $('catBox');
      if (!box || box.classList.contains('is-collapsed') === !!fechar || !box.offsetParent) return orig(fechar);
      altura(box, () => orig(fechar), 360);
      if (!fechar && ativo()) {
        $('catBody')?.animate([{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 300, easing: OUT });
      }
    };
  });

  // ---------------------------------------------------------------- listas: entrada, saída e reorganização suaves
  // Observa as listas do sistema: itens novos entram em cascata; os que continuam deslizam
  // até a nova posição (FLIP), inclusive quando algo é removido ou a ordem muda.
  const LISTAS = '#hierarchyList, #completedList, #suggestionsList, #logsContainer, #trashContainer, #rsList, #usersTableBody, #pautaFormatosBox, #pautaResponsaveisList, #pautaCanaisGroup, #sugCatContainer, #sugNotifPanel, #mfaFactorsList, #trustedDevicesList';
  const estado = new WeakMap(); // container -> { pos: Map(chave -> {x, y}), largura }
  const chaveDe = (el) => el.getAttribute('data-pauta-card') || el.dataset.id || el.dataset.key || el.querySelector?.('[data-pauta-card]')?.getAttribute('data-pauta-card')
    || el.querySelector?.('input[value]')?.value || (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const filhos = (c) => [...c.children].filter((el) => el.nodeType === 1 && !el.classList.contains('hidden'));
  function fotografar(c) {
    const base = c.getBoundingClientRect();
    const pos = new Map();
    filhos(c).forEach((el) => { const r = el.getBoundingClientRect(); pos.set(chaveDe(el), { x: r.left - base.left, y: r.top - base.top }); });
    estado.set(c, { pos, largura: Math.round(base.width) });
  }
  function aoMudar(c) {
    if (!c.isConnected) return;
    const visivel = !!c.offsetParent || c.getClientRects().length > 0;
    const antes = estado.get(c);
    if (!visivel || !ativo()) { estado.delete(c); return; }
    const base = c.getBoundingClientRect();
    const itens = filhos(c);
    if (!antes || antes.largura !== Math.round(base.width)) { fotografar(c); return; } // primeira vez (a troca de aba já anima)
    const novos = [];
    const mover = [];
    itens.forEach((el) => {
      const k = chaveDe(el);
      const p = antes.pos.get(k);
      if (!p) { novos.push(el); return; }
      const r = el.getBoundingClientRect();
      const dx = p.x - (r.left - base.left), dy = p.y - (r.top - base.top);
      if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) && Math.abs(dy) < 900) mover.push([el, dx, dy]);
    });
    if (novos.length > 14) {
      // troca grande (filtro, busca): o conteúdo inteiro aparece suave
      c.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 220, easing: OUT });
    } else {
      if (itens.length <= 80) mover.forEach(([el, dx, dy]) => el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 420, easing: SPRING }));
      entrar(novos, { passo: 32 });
    }
    fotografar(c);
  }
  const pendentes = new Set();
  let agendado = false;
  const mo = new MutationObserver((muts) => {
    muts.forEach((m) => {
      const alvo = m.target;
      if (alvo.nodeType !== 1) return;
      if (alvo.matches(LISTAS)) pendentes.add(alvo);
      else if (alvo.id === 'calendarDayPanel') return; // tratado na seleção do dia
    });
    if (pendentes.size && !agendado) {
      agendado = true;
      requestAnimationFrame(() => { agendado = false; const lista = [...pendentes]; pendentes.clear(); lista.forEach(aoMudar); });
    }
  });
  const iniciar = () => mo.observe(document.body, { childList: true, subtree: true });
  if (document.body) iniciar(); else document.addEventListener('DOMContentLoaded', iniciar);
  // ao trocar de aba ou redimensionar, a "foto" das listas é refeita sem animar
  window.addEventListener('resize', () => document.querySelectorAll(LISTAS).forEach((c) => estado.delete(c)));
})();
