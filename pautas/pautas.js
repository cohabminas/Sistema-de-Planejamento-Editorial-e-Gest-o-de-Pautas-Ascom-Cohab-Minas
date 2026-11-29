/* =============================================================================
 * Portal público de pautas • Ascom Cohab Minas
 * Sem login. Envia somente para a Edge Function "pautas-publicas", que valida
 * tudo de novo no servidor e grava com permissões restritas. Nenhuma chave
 * secreta existe aqui; nenhuma resposta de terceiros é lida por esta página.
 * ============================================================================= */
(function () {
  'use strict';

  const CFG = window.COHAB_CONFIG || {};
  const ENDPOINT = `${String(CFG.SUPABASE_URL || '').replace(/\/$/, '')}/functions/v1/${CFG.PUBLIC_FUNCTION || 'pautas-publicas'}`;
  const DRAFT_KEY = 'cohab-pauta-rascunho';
  const params = new URLSearchParams(location.search);
  const CAMPANHA = /^[0-9a-f]{24}$/.test(params.get('c') || '') ? params.get('c') : null;

  // ------------------------------------------------------------------ perguntas
  const TIPOS = {
    agenda: { titulo: 'Agenda ou atividade futura', desc: 'Reunião, evento, entrega, visita técnica ou outra atividade que ainda vai acontecer.', icon: 'fa-regular fa-calendar' },
    realizada: { titulo: 'Ação já realizada', desc: 'Algo que já aconteceu e ainda não foi divulgado.', icon: 'fa-regular fa-circle-check' },
    outra: { titulo: 'Outra pauta ou informação', desc: 'Projeto, dado, história ou sugestão relevante para a Companhia.', icon: 'fa-regular fa-lightbulb' },
  };

  const Q = {
    q05: { label: 'Qual é o nome ou título da atividade?', kind: 'curto', req: true, hint: 'Ex.: Entrega de títulos no bairro Jardim Vitória' },
    q06: { label: 'O que será realizado?', kind: 'longo', req: true, hint: 'Conte em poucas linhas: reunião, entrega de títulos, visita técnica, lançamento de projeto, evento…' },
    q07: { label: 'Quem estará envolvido?', kind: 'longo', req: true, hint: 'Equipes, autoridades, parceiros, moradores ou público previsto.' },
    q08: { label: 'Qual é a data prevista?', kind: 'data', req: true, hint: 'Se possível, envie com pelo menos uma semana de antecedência.' },
    q09: { label: 'Qual é o horário previsto?', kind: 'hora', req: false },
    q10: { label: 'Onde será realizada a atividade?', kind: 'local', req: true, hint: 'Local e município. Ex.: Centro Comunitário, Contagem' },
    q11: { label: 'Como será realizada a atividade e qual é seu objetivo?', kind: 'longo', req: true },
    q12: { label: 'Quem é o responsável pela atividade? Informe o contato.', kind: 'curto', req: true, hint: 'Nome e telefone ou e-mail.' },
    q13: { label: 'Existem informações complementares, documentos ou links relevantes?', kind: 'longo', req: false, hint: 'Pode colar vários links, um por linha.' },
    q14: { label: 'Qual atividade ou ação foi realizada?', kind: 'curto', req: true, hint: 'Ex.: Visita técnica às obras do conjunto habitacional' },
    q15: { label: 'Quando aconteceu?', kind: 'data', req: true },
    q16: { label: 'Onde aconteceu?', kind: 'local', req: true, hint: 'Local e município.' },
    q17: { label: 'Quem participou da atividade?', kind: 'longo', req: true },
    q18: { label: 'Como aconteceu a ação e quais foram seus resultados?', kind: 'longo', req: true },
    q19: { label: 'Existem registros fotográficos, vídeos, documentos ou links?', kind: 'longo', req: false, hint: 'Cole links de pastas ou arquivos compartilhados, um por linha. Anexos não são obrigatórios.' },
    q20: { label: 'Quem é o responsável pela ação? Informe o contato.', kind: 'curto', req: true, hint: 'Nome e telefone ou e-mail.' },
    q21: { label: 'Qual é o assunto ou a sugestão de pauta?', kind: 'curto', req: true },
    q22: { label: 'Descreva a informação e sua relevância para a Companhia.', kind: 'longo', req: true },
    q23: { label: 'Informe contatos, materiais de apoio, documentos ou links complementares.', kind: 'longo', req: false, hint: 'Pode colar vários links, um por linha.' },
  };
  const MAX = { curto: 200, longo: 4000, local: 300, data: 10, hora: 5 };

  // Etapas de cada caminho (perguntas curtas por tela)
  const PATH_STEPS = {
    agenda: [{ t: 'Sobre a atividade', q: ['q05', 'q06', 'q07'] }, { t: 'Quando e onde', q: ['q08', 'q09', 'q10'] }, { t: 'Detalhes e contato', q: ['q11', 'q12', 'q13'] }],
    realizada: [{ t: 'Sobre a ação', q: ['q14', 'q15', 'q16'] }, { t: 'Como foi', q: ['q17', 'q18', 'q19', 'q20'] }],
    outra: [{ t: 'Sua pauta', q: ['q21', 'q22', 'q23'] }],
  };

  // ------------------------------------------------------------------ estado
  const blank = () => ({ step: 'intro', nome: '', setor: '', setor_outro: '', email: '', tipo: '', r: {}, key: null, startedAt: Date.now() });
  let S = load();
  let setores = [];
  let sending = false;

  function load() {
    try { const d = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); if (d && typeof d === 'object') return { ...blank(), ...d, step: d.step === 'done' ? 'intro' : d.step }; } catch (e) { /* ignore */ }
    return blank();
  }
  function save() { try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify(S)); } catch (e) { /* ignore */ } }

  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = crypto.getRandomValues(new Uint8Array(1))[0] % 16; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  }));
  const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;

  // ordem das telas para o caminho atual
  function flow() {
    const steps = ['intro', 'ident', 'tipo'];
    (PATH_STEPS[S.tipo] || []).forEach((_, i) => steps.push(`p${i}`));
    steps.push('revisao');
    return steps;
  }

  // ------------------------------------------------------------------ render
  function progress() {
    const f = flow();
    const i = S.step === 'done' ? f.length : Math.max(0, f.indexOf(S.step));
    const total = S.tipo ? f.length : 6; // antes de escolher o caminho, estima
    $('#portalProgressBar').style.width = `${Math.round((i / total) * 100)}%`;
  }

  function stepLabel() {
    const f = flow().filter((s) => s !== 'intro');
    const i = f.indexOf(S.step);
    return i >= 0 ? `Etapa ${i + 1} de ${S.tipo ? f.length : '…'}` : '';
  }

  function field(key, value) {
    const q = Q[key];
    const id = `f_${key}`;
    const req = q.req ? '<span class="portal-req" aria-hidden="true">obrigatório</span>' : '<span class="portal-opt">opcional</span>';
    const hint = q.hint ? `<p id="${id}_h" class="portal-hint">${esc(q.hint)}</p>` : '';
    const describedBy = `${q.hint ? `${id}_h ` : ''}${id}_e`;
    let input;
    if (q.kind === 'longo') input = `<textarea id="${id}" name="${key}" rows="4" maxlength="${MAX.longo}" class="portal-input portal-textarea" aria-describedby="${describedBy}" ${q.req ? 'aria-required="true"' : ''}>${esc(value)}</textarea>`;
    else if (q.kind === 'data') input = `<input id="${id}" name="${key}" type="date" min="2000-01-01" max="2100-12-31" value="${esc(value)}" class="portal-input portal-input-short" aria-describedby="${describedBy}" ${q.req ? 'aria-required="true"' : ''} />`;
    else if (q.kind === 'hora') input = `<input id="${id}" name="${key}" type="time" value="${esc(value)}" class="portal-input portal-input-short" aria-describedby="${describedBy}" />`;
    else input = `<input id="${id}" name="${key}" type="text" maxlength="${MAX[q.kind]}" value="${esc(value)}" class="portal-input" aria-describedby="${describedBy}" ${q.req ? 'aria-required="true"' : ''} autocomplete="off" />`;
    return `<div class="portal-field" data-field="${key}">
      <label for="${id}" class="portal-label">${esc(q.label)} ${req}</label>${hint}${input}
      <p id="${id}_e" class="portal-error" role="alert" hidden></p></div>`;
  }

  function nav(backLabel = 'Voltar', nextLabel = 'Continuar', nextIcon = 'fa-arrow-right') {
    return `<div class="portal-nav">
      <button type="button" class="portal-btn-ghost" data-act="back"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i> ${esc(backLabel)}</button>
      <button type="submit" class="portal-btn-primary">${esc(nextLabel)} <i class="fa-solid ${nextIcon}" aria-hidden="true"></i></button></div>`;
  }

  function render(focus = true) {
    const app = $('#portalApp');
    progress();
    let html = '';
    const st = S.step;

    if (st === 'intro') {
      html = `<section class="portal-card portal-intro">
        <p class="portal-eyebrow">Assessoria de Comunicação Social | Cohab Minas</p>
        <h1 class="portal-title">Compartilhamento de agendas e pautas</h1>
        <p class="portal-lead">Compartilhe com a ASCOM informações sobre agendas, eventos, projetos, ações e sugestões de pauta. Sempre que possível, encaminhe atividades futuras com pelo menos uma semana de antecedência. Você também pode informar ações já realizadas que ainda não foram divulgadas. O preenchimento leva cerca de 3 a 5 minutos.</p>
        <ul class="portal-points">
          <li><i class="fa-solid fa-lock-open" aria-hidden="true"></i> Não precisa de login nem senha.</li>
          <li><i class="fa-regular fa-clock" aria-hidden="true"></i> Suas respostas ficam guardadas nesta aba enquanto você preenche.</li>
        </ul>
        <button type="button" class="portal-btn-primary portal-btn-lg" data-act="start">Começar <i class="fa-solid fa-arrow-right" aria-hidden="true"></i></button>
      </section>`;
    } else if (st === 'ident') {
      html = `<form class="portal-card" novalidate data-form="ident">
        <p class="portal-step">${stepLabel()}</p>
        <h2 class="portal-h2">Identificação</h2>
        <div class="portal-field" data-field="nome">
          <label for="f_nome" class="portal-label">Nome completo <span class="portal-req" aria-hidden="true">obrigatório</span></label>
          <input id="f_nome" name="nome" type="text" maxlength="120" autocomplete="name" value="${esc(S.nome)}" class="portal-input" aria-required="true" aria-describedby="f_nome_e" />
          <p id="f_nome_e" class="portal-error" role="alert" hidden></p>
        </div>
        ${setorField()}
        <div class="portal-field" data-field="email">
          <label for="f_email" class="portal-label">E-mail institucional <span class="portal-req" aria-hidden="true">obrigatório</span></label>
          <input id="f_email" name="email" type="email" inputmode="email" maxlength="254" autocomplete="email" value="${esc(S.email)}" class="portal-input" aria-required="true" aria-describedby="f_email_e" placeholder="nome@cohab.mg.gov.br" />
          <p id="f_email_e" class="portal-error" role="alert" hidden></p>
        </div>
        <div class="portal-privacy"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i>
          <p>Usamos seu nome, setor e e-mail apenas para que a ASCOM possa avaliar a pauta e falar com você, se precisar de mais informações. Não publicamos esses dados.</p></div>
        <div class="portal-hp" aria-hidden="true"><label>Não preencha este campo <input name="website" tabindex="-1" autocomplete="off" /></label></div>
        ${nav()}
      </form>`;
    } else if (st === 'tipo') {
      html = `<form class="portal-card" novalidate data-form="tipo">
        <p class="portal-step">${stepLabel()}</p>
        <h2 class="portal-h2" id="tipoTitle">Qual informação deseja compartilhar?</h2>
        <div class="portal-choices" role="radiogroup" aria-labelledby="tipoTitle" aria-describedby="f_tipo_e">
          ${Object.entries(TIPOS).map(([k, t]) => `
          <label class="portal-choice">
            <input type="radio" name="tipo" value="${k}" class="sr-only" ${S.tipo === k ? 'checked' : ''} />
            <span class="portal-choice-icon" aria-hidden="true"><i class="${t.icon}"></i></span>
            <span class="portal-choice-text"><span class="portal-choice-title">${esc(t.titulo)}</span><span class="portal-choice-desc">${esc(t.desc)}</span></span>
            <span class="portal-choice-check" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
          </label>`).join('')}
        </div>
        <p id="f_tipo_e" class="portal-error" role="alert" hidden></p>
        ${nav()}
      </form>`;
    } else if (/^p\d$/.test(st)) {
      const idx = +st.slice(1);
      const def = PATH_STEPS[S.tipo][idx];
      html = `<form class="portal-card" novalidate data-form="path" data-idx="${idx}">
        <p class="portal-step">${stepLabel()} · ${esc(TIPOS[S.tipo].titulo)}</p>
        <h2 class="portal-h2">${esc(def.t)}</h2>
        ${def.q.map((k) => field(k, S.r[k] || '')).join('')}
        ${nav()}
      </form>`;
    } else if (st === 'revisao') {
      html = reviewHTML();
    } else if (st === 'done') {
      html = `<section class="portal-card portal-done" tabindex="-1">
        <span class="portal-done-icon" aria-hidden="true"><i class="fa-solid fa-check"></i></span>
        <h2 class="portal-h2">Pauta enviada</h2>
        <p class="portal-lead">Obrigado por compartilhar essas informações com a ASCOM. Sua pauta foi recebida e será avaliada pela equipe de comunicação.</p>
        <button type="button" class="portal-btn-primary portal-btn-lg" data-act="again"><i class="fa-solid fa-plus" aria-hidden="true"></i> Enviar outra pauta</button>
      </section>`;
    }
    app.innerHTML = html;
    bind();
    if (focus) {
      const first = app.querySelector('h1, h2');
      if (first) { first.setAttribute('tabindex', '-1'); first.focus({ preventScroll: true }); }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }

  function setorField() {
    const isOutro = S.setor === 'Outro';
    if (!setores.length) {
      return `<div class="portal-field" data-field="setor">
        <label for="f_setor" class="portal-label">Gerência, assessoria ou setor <span class="portal-req" aria-hidden="true">obrigatório</span></label>
        <input id="f_setor" name="setor" type="text" maxlength="120" value="${esc(S.setor === 'Outro' ? S.setor_outro : S.setor)}" class="portal-input" aria-required="true" aria-describedby="f_setor_e" autocomplete="organization-title" />
        <p id="f_setor_e" class="portal-error" role="alert" hidden></p></div>`;
    }
    return `<div class="portal-field" data-field="setor">
      <label for="f_setor" class="portal-label" id="f_setor_l">Gerência, assessoria ou setor <span class="portal-req" aria-hidden="true">obrigatório</span></label>
      <p id="f_setor_h" class="portal-hint">Comece a digitar e escolha na lista. Se não encontrar, adicione o seu.</p>
      <div class="portal-combo">
        <input id="f_setor" name="setor" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="f_setor_list"
          aria-describedby="f_setor_h f_setor_e" aria-required="true" autocomplete="off" maxlength="120" value="${esc(S.setor)}" class="portal-input" />
        <i class="fa-solid fa-magnifying-glass portal-combo-icon" aria-hidden="true"></i>
        <ul id="f_setor_list" role="listbox" aria-labelledby="f_setor_l" class="portal-listbox" hidden></ul>
      </div>
      <p id="f_setor_e" class="portal-error" role="alert" hidden></p>
      <div class="portal-field portal-sub" data-field="setor_outro" ${isOutro ? '' : 'hidden'}>
        <label for="f_setor_outro" class="portal-label">Qual é o seu setor? <span class="portal-req" aria-hidden="true">obrigatório</span></label>
        <p class="portal-hint">Escreva o nome completo. A ASCOM confere e inclui na lista.</p>
        <input id="f_setor_outro" name="setor_outro" type="text" maxlength="120" value="${esc(S.setor_outro)}" class="portal-input" aria-describedby="f_setor_outro_e" />
        <p id="f_setor_outro_e" class="portal-error" role="alert" hidden></p>
      </div></div>`;
  }

  function fmtDate(iso) { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : iso; }

  function reviewHTML() {
    const setor = S.setor === 'Outro' ? S.setor_outro : S.setor;
    const row = (label, val) => `<div class="portal-review-row"><dt>${esc(label)}</dt><dd>${val ? esc(val).replace(/\n/g, '<br>') : '<span class="text-cohab-medium">—</span>'}</dd></div>`;
    const steps = PATH_STEPS[S.tipo] || [];
    return `<section class="portal-card" data-form="revisao">
      <p class="portal-step">${stepLabel()}</p>
      <h2 class="portal-h2">Revise antes de enviar</h2>
      <p class="portal-hint mb-4">Confira as respostas. Use “Editar” para corrigir qualquer parte.</p>
      <div class="portal-review">
        <div class="portal-review-head"><h3>Identificação</h3><button type="button" class="portal-link" data-goto="ident"><i class="fa-solid fa-pen" aria-hidden="true"></i> Editar</button></div>
        <dl>${row('Nome', S.nome)}${row('Setor', setor)}${row('E-mail', S.email)}</dl>
      </div>
      <div class="portal-review">
        <div class="portal-review-head"><h3>Tipo de informação</h3><button type="button" class="portal-link" data-goto="tipo"><i class="fa-solid fa-pen" aria-hidden="true"></i> Editar</button></div>
        <dl>${row('Tipo', TIPOS[S.tipo]?.titulo)}</dl>
      </div>
      ${steps.map((d, i) => `<div class="portal-review">
        <div class="portal-review-head"><h3>${esc(d.t)}</h3><button type="button" class="portal-link" data-goto="p${i}"><i class="fa-solid fa-pen" aria-hidden="true"></i> Editar</button></div>
        <dl>${d.q.map((k) => row(Q[k].label, Q[k].kind === 'data' ? fmtDate(S.r[k]) : S.r[k])).join('')}</dl>
      </div>`).join('')}
      <div id="sendError" class="portal-alert" role="alert" hidden></div>
      <div class="portal-nav">
        <button type="button" class="portal-btn-ghost" data-act="back"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i> Voltar</button>
        <button type="button" class="portal-btn-primary" data-act="send" id="sendBtn"><i class="fa-solid fa-paper-plane" aria-hidden="true"></i> Enviar pauta</button>
      </div>
    </section>`;
  }

  // ------------------------------------------------------------------ validação
  function setError(key, msg) {
    const el = $(`#f_${key}_e`);
    const input = $(`#f_${key}`) || document.querySelector(`[data-field="${key}"] input`);
    if (el) { el.textContent = msg || ''; el.hidden = !msg; }
    if (input) input.setAttribute('aria-invalid', msg ? 'true' : 'false');
    const wrap = document.querySelector(`[data-field="${key}"]`);
    if (wrap) wrap.classList.toggle('has-error', !!msg);
  }

  function validDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(`${s}T12:00:00Z`);
    return !isNaN(d) && d.toISOString().slice(0, 10) === s && d.getUTCFullYear() >= 2000 && d.getUTCFullYear() <= 2100;
  }

  function collect(form) {
    const kind = form.dataset.form;
    const errs = [];
    if (kind === 'ident') {
      S.nome = form.nome.value.trim();
      S.email = form.email.value.trim();
      if (setores.length) {
        const v = form.setor.value.trim();
        const match = setores.find((s) => s.toLowerCase() === v.toLowerCase());
        S.setor = v.toLowerCase() === 'outro' ? 'Outro' : (match || v);
        S.setor_outro = form.setor_outro ? form.setor_outro.value.trim() : '';
        if (!S.setor) errs.push(['setor', 'Escolha sua gerência, assessoria ou setor.']);
        else if (S.setor !== 'Outro' && !match) errs.push(['setor', 'Escolha uma opção da lista ou “Outro”.']);
        else if (S.setor === 'Outro' && S.setor_outro.length < 2) errs.push(['setor_outro', 'Informe o nome do seu setor.']);
      } else {
        S.setor = 'Outro'; S.setor_outro = form.setor.value.trim();
        if (S.setor_outro.length < 2) errs.push(['setor', 'Informe sua gerência, assessoria ou setor.']);
      }
      if (S.nome.length < 3) errs.unshift(['nome', 'Informe seu nome completo.']);
      if (!EMAIL_RE.test(S.email)) errs.push(['email', 'Informe um e-mail válido, por exemplo nome@cohab.mg.gov.br.']);
      if (form.website && form.website.value) S.hp = form.website.value;
    } else if (kind === 'tipo') {
      const v = (form.querySelector('input[name="tipo"]:checked') || {}).value;
      if (!v) errs.push(['tipo', 'Escolha uma das opções para continuar.']);
      else S.tipo = v;
    } else if (kind === 'path') {
      const def = PATH_STEPS[S.tipo][+form.dataset.idx];
      for (const k of def.q) {
        const el = form.elements[k];
        const v = el.value.trim();
        S.r[k] = v;
        const q = Q[k];
        if (q.req && !v) errs.push([k, q.kind === 'data' ? 'Informe a data.' : 'Esta resposta é obrigatória.']);
        else if (v && q.kind === 'data' && !validDate(v)) errs.push([k, 'Data inválida.']);
        else if (v && q.kind === 'hora' && !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) errs.push([k, 'Horário inválido.']);
      }
    }
    save();
    form.querySelectorAll('[data-field]').forEach((w) => setError(w.dataset.field, ''));
    setError('tipo', '');
    errs.forEach(([k, m]) => setError(k, m));
    if (errs.length) {
      const first = $(`#f_${errs[0][0]}`) || form.querySelector('input[name="tipo"]');
      if (first) first.focus();
    }
    return !errs.length;
  }

  function go(step) { S.step = step; save(); render(); }
  function next() { const f = flow(); go(f[Math.min(f.indexOf(S.step) + 1, f.length - 1)]); }
  function back() { const f = flow(); go(f[Math.max(f.indexOf(S.step) - 1, 0)]); }

  // ------------------------------------------------------------------ eventos
  function bind() {
    const app = $('#portalApp');
    app.querySelectorAll('[data-act="start"]').forEach((b) => b.addEventListener('click', () => { if (!S.startedAt) S.startedAt = Date.now(); go('ident'); }));
    app.querySelectorAll('[data-act="back"]').forEach((b) => b.addEventListener('click', () => {
      const form = b.closest('form');
      if (form) { // guarda o que já foi digitado, sem validar
        if (form.dataset.form === 'path') PATH_STEPS[S.tipo][+form.dataset.idx].q.forEach((k) => { S.r[k] = form.elements[k].value.trim(); });
        if (form.dataset.form === 'ident') { S.nome = form.nome.value.trim(); S.email = form.email.value.trim(); }
      }
      back();
    }));
    app.querySelectorAll('[data-goto]').forEach((b) => b.addEventListener('click', () => go(b.dataset.goto)));
    app.querySelectorAll('[data-act="again"]').forEach((b) => b.addEventListener('click', () => {
      const keep = { nome: S.nome, setor: S.setor, setor_outro: S.setor_outro, email: S.email };
      S = { ...blank(), ...keep, step: 'tipo', startedAt: Date.now() }; save(); render();
    }));
    const sendBtn = $('#sendBtn');
    if (sendBtn) sendBtn.addEventListener('click', send);

    const form = app.querySelector('form');
    if (form) {
      form.addEventListener('submit', (e) => { e.preventDefault(); if (collect(form)) next(); });
      // salva o rascunho enquanto digita
      form.addEventListener('input', (e) => {
        const t = e.target;
        if (form.dataset.form === 'path' && Q[t.name]) { S.r[t.name] = t.value; save(); }
        if (t.closest('[data-field]')) setError(t.closest('[data-field]').dataset.field, '');
      });
      form.querySelectorAll('input[name="tipo"]').forEach((r) => r.addEventListener('change', () => { S.tipo = r.value; save(); setError('tipo', ''); }));
      const combo = $('#f_setor');
      if (combo && combo.getAttribute('role') === 'combobox') bindCombo(combo);
    }
  }

  function bindCombo(input) {
    const list = $('#f_setor_list');
    const outroWrap = document.querySelector('[data-field="setor_outro"]');
    let active = -1;
    const options = () => {
      const q = input.value.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
      const items = setores.filter((s) => !q || s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(q)).slice(0, 50);
      items.push('Outro');
      return items;
    };
    const open = () => {
      const items = options();
      active = -1;
      list.innerHTML = items.map((s, i) => `<li role="option" id="opt_${i}" data-v="${esc(s)}" class="portal-option${s === 'Outro' ? ' is-outro' : ''}">${s === 'Outro' ? '<i class="fa-solid fa-plus" aria-hidden="true"></i> Não encontrei — adicionar meu setor' : esc(s)}</li>`).join('');
      list.hidden = false; input.setAttribute('aria-expanded', 'true');
    };
    const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
    const choose = (v) => {
      input.value = v; S.setor = v; save(); close();
      outroWrap.hidden = v !== 'Outro';
      setError('setor', '');
      if (v === 'Outro') $('#f_setor_outro').focus();
    };
    const highlight = (i) => {
      const opts = list.querySelectorAll('[role="option"]');
      if (!opts.length) return;
      active = (i + opts.length) % opts.length;
      opts.forEach((o, j) => o.setAttribute('aria-selected', j === active ? 'true' : 'false'));
      input.setAttribute('aria-activedescendant', opts[active].id);
      opts[active].scrollIntoView({ block: 'nearest' });
    };
    input.addEventListener('focus', open);
    input.addEventListener('input', () => { open(); outroWrap.hidden = input.value.trim().toLowerCase() !== 'outro'; });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (list.hidden) open(); highlight(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(active - 1); }
      else if (e.key === 'Enter' && !list.hidden && active >= 0) { e.preventDefault(); choose(list.querySelectorAll('[role="option"]')[active].dataset.v); }
      else if (e.key === 'Escape') close();
    });
    list.addEventListener('mousedown', (e) => { const li = e.target.closest('[role="option"]'); if (li) { e.preventDefault(); choose(li.dataset.v); } });
    input.addEventListener('blur', () => setTimeout(close, 120));
  }

  // ------------------------------------------------------------------ envio
  async function send() {
    if (sending) return; // proteção contra duplo clique
    const btn = $('#sendBtn');
    const errBox = $('#sendError');
    sending = true;
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Enviando…';
    errBox.hidden = true;
    if (!S.key) { S.key = uuid(); save(); } // mesma chave em novas tentativas = sem duplicar

    const fields = (PATH_STEPS[S.tipo] || []).flatMap((d) => d.q);
    const respostas = {};
    fields.forEach((k) => { if (S.r[k]) respostas[k] = S.r[k]; }); // só o caminho escolhido

    try {
      if (!CFG.SUPABASE_URL) throw new Error('config');
      const res = await fetch(ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', credentials: 'omit',
        body: JSON.stringify({
          action: 'submit', submission_key: S.key, c: CAMPANHA, tipo: S.tipo,
          nome: S.nome, email: S.email, setor: S.setor, setor_outro: S.setor_outro,
          respostas, website: S.hp || '', elapsed_ms: Date.now() - (S.startedAt || Date.now()),
        }),
      });
      let data = {};
      try { data = await res.json(); } catch (e) { /* vazio */ }
      if (!res.ok || !data.ok) {
        const msg = data.error || 'Não foi possível enviar agora.';
        const err = new Error(msg); err.field = data.field; throw err;
      }
      // confirmação SÓ depois da gravação confirmada pelo servidor
      const keep = { nome: S.nome, setor: S.setor, setor_outro: S.setor_outro, email: S.email };
      S = { ...blank(), ...keep, step: 'done' };
      try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ ...S, step: 'intro' })); } catch (e) { /* ignore */ }
      render();
    } catch (e) {
      const offline = e instanceof TypeError || !navigator.onLine;
      errBox.innerHTML = `<i class="fa-solid fa-circle-exclamation" aria-hidden="true"></i><div><strong>Sua pauta ainda não foi enviada.</strong><br>${esc(offline ? 'Verifique sua conexão com a internet e tente novamente. Suas respostas continuam aqui.' : e.message)}</div>`;
      errBox.hidden = false;
      btn.disabled = false;
      btn.innerHTML = '<i class="fa-solid fa-rotate-right" aria-hidden="true"></i> Tentar novamente';
      errBox.focus?.();
    } finally {
      sending = false;
    }
  }

  // ------------------------------------------------------------------ início
  async function init() {
    const contato = String(CFG.ASCOM_EMAIL || '').trim();
    if (/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(contato)) {
      $('#portalPrivacyFooter').innerHTML = `Os dados informados são usados apenas pela Assessoria de Comunicação Social da Cohab Minas para avaliar e planejar a divulgação institucional. Dúvidas sobre o tratamento dos seus dados: <a class="underline hover:text-cohab-terracotta" href="mailto:${esc(contato)}">${esc(contato)}</a>.`;
    }
    render(false);
    try {
      const res = await fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit', body: JSON.stringify({ action: 'config', c: CAMPANHA }) });
      const data = await res.json();
      if (data && Array.isArray(data.setores)) {
        setores = data.setores.filter((s) => typeof s === 'string').slice(0, 300);
        if (S.step === 'ident') render(false);
      }
    } catch (e) { /* sem lista: campo de texto livre */ }
  }

  init();
})();
