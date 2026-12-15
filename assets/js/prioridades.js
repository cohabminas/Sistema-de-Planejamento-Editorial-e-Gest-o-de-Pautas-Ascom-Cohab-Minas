/* =============================================================================
 * Configuração de prioridades (somente administradores)
 * Níveis (nome, cor, ícone, descrição, dias), critérios (prazo, classificação,
 * escolha manual), precedência e restauração do padrão. Salva no banco pela função
 * prioridade_config_salvar, que valida tudo de novo, recalcula as pautas e registra
 * no histórico. A equipe recebe a mudança pela atualização em tempo real.
 * ========================================================================== */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (t) => escapeHTML(String(t ?? ''));
  const CRITERIOS = {
    manual: { nome: 'Escolha manual', icone: 'fa-solid fa-hand-pointer' },
    classificacao: { nome: 'Classificação editorial', icone: 'fa-solid fa-fire' },
    prazo: { nome: 'Prazo de entrega', icone: 'fa-regular fa-calendar' }
  };
  let rascunho = null;
  let somenteLeitura = false;

  const novoId = () => 'n-' + Math.random().toString(36).slice(2, 8);

  /** Mesmo desenho do ícone de prioridade, a partir de uma cor e um ícone quaisquer */
  function iconePrevia(cor, icone) {
    const st = `--prio:${cor};--prio-text:${prioTexto(cor)};--prio-tinta:${prioTinta(cor)}`;
    if (icone === 'alerta') return `<span class="prio-icon prio-icon-box" style="${st}">!</span>`;
    const b = /^barras-(\d)$/.exec(icone);
    if (b) return `<span class="prio-icon prio-bars" style="${st}">${[1, 2, 3].map(i => `<span class="${i <= +b[1] ? 'on' : ''}"></span>`).join('')}</span>`;
    return `<span class="prio-icon prio-icon-box prio-icon-fa" style="${st}"><i class="${(PRIO_ICONES[icone] || PRIO_ICONES.flag).fa}"></i></span>`;
  }

  // ---------------------------------------------------------------- render
  function render() {
    const r = rascunho, n = r.niveis.length, dis = somenteLeitura ? 'disabled' : '';
    const opcoesNivel = (sel, vazio) => `${vazio ? `<option value="">${vazio}</option>` : ''}${r.niveis.map(x => `<option value="${esc(x.id)}" ${sel === x.id ? 'selected' : ''}>${esc(x.nome || 'Sem nome')}</option>`).join('')}`;
    const ligados = ['manual', 'classificacao', 'prazo'].filter(k => r['usar_' + k]);
    const ordem = (r.ordem || ['manual', 'classificacao', 'prazo']).filter(k => ligados.includes(k));

    $('prioCfgBody').innerHTML = `
    ${somenteLeitura ? `<p class="pcfg-aviso"><i class="fa-solid fa-shield-halved"></i>Para salvar mudanças, ative a verificação em duas etapas no seu perfil. Você pode ver a configuração atual.</p>` : ''}

    <section class="pcfg-sec">
      <div class="pcfg-sec-head">
        <h4>Níveis de prioridade</h4>
        <p>Do mais urgente (no alto) ao menos urgente. ${r.usar_prazo ? 'Os dias contam até a data prevista; pauta atrasada entra no primeiro nível.' : ''}</p>
      </div>
      <ol class="pcfg-niveis">
        ${r.niveis.map((x, i) => `
        <li class="pcfg-nivel" data-i="${i}">
          <div class="pcfg-ordem">
            <button type="button" data-acao="subir" data-i="${i}" ${i === 0 || somenteLeitura ? 'disabled' : ''} aria-label="Subir ${esc(x.nome)}" data-tip="Mais urgente"><i class="fa-solid fa-chevron-up"></i></button>
            <button type="button" data-acao="descer" data-i="${i}" ${i === n - 1 || somenteLeitura ? 'disabled' : ''} aria-label="Descer ${esc(x.nome)}" data-tip="Menos urgente"><i class="fa-solid fa-chevron-down"></i></button>
          </div>
          <div class="pcfg-nivel-main">
            <div class="pcfg-linha">
              <label class="pcfg-cor" data-tip="Cor" style="--c:${esc(x.cor)}">
                <input type="color" value="${esc(x.cor)}" data-campo="cor" data-i="${i}" aria-label="Cor de ${esc(x.nome)}" ${dis} />
              </label>
              <span class="pcfg-previa" data-previa="${i}">${iconePrevia(x.cor, x.icone)}</span>
              <input type="text" class="input-base pcfg-nome" maxlength="30" value="${esc(x.nome)}" data-campo="nome" data-i="${i}" aria-label="Nome do nível" placeholder="Nome" ${dis} />
              <select class="input-base pcfg-icone" data-campo="icone" data-i="${i}" aria-label="Ícone de ${esc(x.nome)}" ${dis}>
                ${Object.entries(PRIO_ICONES).map(([k, v]) => `<option value="${k}" ${x.icone === k ? 'selected' : ''}>${v.nome}</option>`).join('')}
              </select>
              ${r.usar_prazo ? (i < n - 1 ? `
              <label class="pcfg-dias">até
                <input type="number" inputmode="numeric" min="0" max="365" step="1" class="input-base" value="${x.ate_dias ?? ''}" data-campo="ate_dias" data-i="${i}" aria-label="Até quantos dias (${esc(x.nome)})" ${dis} />
                dias</label>` : '<span class="pcfg-dias pcfg-dias-resto">demais prazos</span>') : ''}
              <button type="button" class="pcfg-del" data-acao="remover" data-i="${i}" ${n <= 2 || somenteLeitura ? 'disabled' : ''} aria-label="Excluir ${esc(x.nome)}" data-tip="Excluir nível"><i class="fa-regular fa-trash-can"></i></button>
            </div>
            <input type="text" class="input-base pcfg-desc" maxlength="200" value="${esc(x.descricao)}" data-campo="descricao" data-i="${i}" aria-label="Descrição de ${esc(x.nome)}" placeholder="Descrição (aparece na legenda e na pauta)" ${dis} />
            ${r.usar_prazo ? `<p class="pcfg-faixa" data-faixa="${i}"></p>` : ''}
          </div>
        </li>`).join('')}
      </ol>
      ${!somenteLeitura && n < 8 ? `<button type="button" class="pcfg-add" data-acao="adicionar"><i class="fa-solid fa-plus"></i> Adicionar nível</button>` : ''}
    </section>

    <section class="pcfg-sec">
      <div class="pcfg-sec-head">
        <h4>Como a prioridade é definida</h4>
        <p>Marque um critério ou combine mais de um.</p>
      </div>
      <div class="pcfg-crits">
        <label class="pcfg-crit">
          <input type="checkbox" data-campo="usar_prazo" ${r.usar_prazo ? 'checked' : ''} ${dis} />
          <span class="pcfg-crit-box"><i class="${CRITERIOS.prazo.icone}"></i><strong>Prazo de entrega</strong><small>Pelos dias até a data prevista (faixas acima).</small></span>
        </label>
        <label class="pcfg-crit">
          <input type="checkbox" data-campo="usar_classificacao" ${r.usar_classificacao ? 'checked' : ''} ${dis} />
          <span class="pcfg-crit-box"><i class="${CRITERIOS.classificacao.icone}"></i><strong>Classificação editorial</strong><small>Pauta quente ou fria recebe um nível fixo, independente do prazo.</small></span>
        </label>
        ${r.usar_classificacao ? `
        <div class="pcfg-sub">
          <label><span><i class="fa-solid fa-fire hot-icon"></i> Pauta quente</span>
            <select class="input-base" data-campo="quente_nivel" ${dis}>${opcoesNivel(r.quente_nivel, 'Não define')}</select></label>
          <label><span><i class="fa-regular fa-snowflake cold-icon"></i> Pauta fria</span>
            <select class="input-base" data-campo="fria_nivel" ${dis}>${opcoesNivel(r.fria_nivel, 'Não define')}</select></label>
        </div>` : ''}
        <label class="pcfg-crit">
          <input type="checkbox" data-campo="usar_manual" ${r.usar_manual ? 'checked' : ''} ${dis} />
          <span class="pcfg-crit-box"><i class="${CRITERIOS.manual.icone}"></i><strong>Escolha manual</strong><small>Quem edita a pauta pode fixar o nível (ou deixar "Automática").</small></span>
        </label>
      </div>
      <label class="pcfg-padrao"><span>Quando nenhum critério define, usar</span>
        <select class="input-base" data-campo="padrao" ${dis}>${opcoesNivel(r.padrao)}</select></label>
    </section>

    ${ligados.length > 1 ? `
    <section class="pcfg-sec">
      <div class="pcfg-sec-head">
        <h4>Quando mais de uma regra se aplicar</h4>
      </div>
      <div class="pcfg-prec">
        <label class="pcfg-radio"><input type="radio" name="pcfgPrec" value="mais_urgente" data-campo="precedencia" ${r.precedencia !== 'ordem' ? 'checked' : ''} ${dis} /><span>Vale a <strong>mais urgente</strong> entre elas</span></label>
        <label class="pcfg-radio"><input type="radio" name="pcfgPrec" value="ordem" data-campo="precedencia" ${r.precedencia === 'ordem' ? 'checked' : ''} ${dis} /><span>Seguir esta <strong>ordem</strong> (a primeira que se aplica vence)</span></label>
      </div>
      ${r.precedencia === 'ordem' ? `
      <ol class="pcfg-ordem-lista">
        ${ordem.map((k, i) => `
        <li><span class="pcfg-ordem-n">${i + 1}</span><i class="${CRITERIOS[k].icone}"></i><span class="flex-1">${CRITERIOS[k].nome}</span>
          <button type="button" data-acao="crit-subir" data-k="${k}" ${i === 0 || somenteLeitura ? 'disabled' : ''} aria-label="Subir ${CRITERIOS[k].nome}"><i class="fa-solid fa-chevron-up"></i></button>
          <button type="button" data-acao="crit-descer" data-k="${k}" ${i === ordem.length - 1 || somenteLeitura ? 'disabled' : ''} aria-label="Descer ${CRITERIOS[k].nome}"><i class="fa-solid fa-chevron-down"></i></button>
        </li>`).join('')}
      </ol>` : ''}
    </section>` : ''}

    <section class="pcfg-sec pcfg-exemplos" aria-live="polite">
      <div class="pcfg-sec-head"><h4>Prévia</h4></div>
      <div id="prioCfgPrevia" class="pcfg-previa-lista"></div>
    </section>`;
    atualizarDerivados();
  }

  // Faixas em texto e prévia de exemplos, sem redesenhar o formulário
  function atualizarDerivados() {
    const r = rascunho;
    r.niveis.forEach((x, i) => {
      const el = document.querySelector(`[data-faixa="${i}"]`);
      if (!el) return;
      const ate = x.ate_dias, antes = i > 0 ? r.niveis[i - 1].ate_dias : null, ult = i === r.niveis.length - 1;
      el.textContent = ult ? (antes === null || antes === undefined || antes === '' ? 'Qualquer prazo' : `Mais de ${antes} dia${+antes === 1 ? '' : 's'} de antecedência`)
        : i === 0 ? (+ate === 0 ? 'Prevista para hoje ou atrasada' : `De atrasada até ${ate} dia${+ate === 1 ? '' : 's'} de antecedência`)
        : (antes === '' || ate === '' ? '' : (+antes + 1 === +ate ? `${ate} dia${+ate === 1 ? '' : 's'} de antecedência` : `${+antes + 1} a ${ate} dias de antecedência`));
    });
    const box = $('prioCfgPrevia');
    if (!box) return;
    const salvo = prioRegras;
    try {
      prioRegras = normalizar(rascunho);   // calcula com o rascunho, sem gravar
      const hoje = new Date(), iso = (d) => { const t = new Date(hoje); t.setDate(t.getDate() + d); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
      const casos = [
        ['Fria, prevista para hoje', { data: iso(0), tipo: 'FRIA' }],
        ['Fria, daqui a 3 dias', { data: iso(3), tipo: 'FRIA' }],
        ['Fria, daqui a 10 dias', { data: iso(10), tipo: 'FRIA' }],
        ['Quente, daqui a 10 dias', { data: iso(10), tipo: 'QUENTE' }]
      ];
      const meta = Object.fromEntries(prioRegras.niveis.map(n => [n.id, n]));
      box.innerHTML = casos.map(([rot, p]) => { const k = calcNivel(p), n = meta[k]; return `
        <div class="pcfg-ex"><span>${rot}</span>${n ? `<span class="prio-tag prio-tag-sm prio-cor" style="--prio:${esc(n.cor)};--prio-text:${prioTexto(n.cor)}">${esc(n.nome || 'Sem nome')}</span>` : ''}</div>`; }).join('');
    } catch (_) { box.innerHTML = ''; }
    finally { prioRegras = salvo; }
  }

  function normalizar(r) {
    const n = r.niveis.length;
    // sem o critério de prazo os dias não aparecem: mantém uma sequência válida por baixo
    if (!r.usar_prazo) {
      let ant = -1;
      r.niveis.forEach((x, i) => {
        if (i === n - 1) return;
        const v = Number(x.ate_dias);
        x.ate_dias = Number.isInteger(v) && x.ate_dias !== '' && x.ate_dias !== null && v > ant && v <= 365 ? v : Math.min(ant + 1 + (i === 0 ? 1 : 2), 365);
        ant = x.ate_dias;
      });
    }
    return {
      ...r,
      niveis: r.niveis.map((x, i) => ({ id: x.id, nome: String(x.nome || '').trim(), cor: String(x.cor || '#64748B').toUpperCase(), icone: x.icone, descricao: String(x.descricao || '').trim(),
        ate_dias: i < n - 1 && x.ate_dias !== '' && x.ate_dias !== null && x.ate_dias !== undefined ? Number(x.ate_dias) : null })),
      quente_nivel: r.quente_nivel || null, fria_nivel: r.fria_nivel || null
    };
  }

  function validar(r) {
    const nomes = new Set();
    for (const [i, x] of r.niveis.entries()) {
      if (!x.nome) return 'Dê um nome a cada nível.';
      if (nomes.has(x.nome.toLowerCase())) return `O nome "${x.nome}" aparece mais de uma vez.`;
      nomes.add(x.nome.toLowerCase());
      if (i < r.niveis.length - 1) {
        if (!Number.isInteger(x.ate_dias) || x.ate_dias < 0 || x.ate_dias > 365) return `Informe os dias de "${x.nome}" (0 a 365).`;
        if (i > 0 && !(x.ate_dias > r.niveis[i - 1].ate_dias)) return `Os dias de "${x.nome}" precisam ser maiores que os de "${r.niveis[i - 1].nome}".`;
      }
    }
    if (!r.usar_prazo && !r.usar_classificacao && !r.usar_manual) return 'Escolha pelo menos um critério.';
    if (r.usar_classificacao && !r.quente_nivel && !r.fria_nivel) return 'Na classificação, escolha o nível da pauta quente ou da fria.';
    return null;
  }

  // ---------------------------------------------------------------- eventos
  function aoMudar(e) {
    const t = e.target, campo = t.dataset?.campo;
    if (!campo || somenteLeitura) return;
    const r = rascunho;
    if (t.dataset.i !== undefined) {
      const x = r.niveis[+t.dataset.i];
      x[campo] = campo === 'ate_dias' ? (t.value === '' ? '' : Number(t.value)) : t.value;
      if (campo === 'cor' || campo === 'icone') {
        const p = document.querySelector(`[data-previa="${t.dataset.i}"]`);
        if (p) p.innerHTML = iconePrevia(x.cor, x.icone);
        if (campo === 'cor') t.closest('.pcfg-cor')?.style.setProperty('--c', x.cor);
      }
      if (campo === 'nome' && e.type === 'change') { render(); return; }
      atualizarDerivados();
      return;
    }
    if (t.type === 'checkbox') { r[campo] = t.checked; render(); return; }
    if (campo === 'precedencia') { r.precedencia = t.value; render(); return; }
    r[campo] = t.value || null;
    atualizarDerivados();
  }
  function aoClicar(e) {
    const b = e.target.closest('[data-acao]');
    if (!b || b.disabled || somenteLeitura) return;
    const r = rascunho, i = +b.dataset.i, ns = r.niveis;
    const trocar = (a, c) => { [ns[a], ns[c]] = [ns[c], ns[a]]; };
    switch (b.dataset.acao) {
      case 'subir': trocar(i, i - 1); break;
      case 'descer': trocar(i, i + 1); break;
      case 'remover': {
        const [x] = ns.splice(i, 1);
        ['quente_nivel', 'fria_nivel'].forEach(k => { if (r[k] === x.id) r[k] = null; });
        if (r.padrao === x.id) r.padrao = ns[ns.length - 1].id;
        break;
      }
      case 'adicionar': {
        const ult = ns[ns.length - 1], pen = ns[ns.length - 2];
        const base = pen && Number.isInteger(pen.ate_dias) ? pen.ate_dias : 0;
        ult.ate_dias = ult.ate_dias ?? base + 7;
        ns.push({ id: novoId(), nome: 'Novo nível', cor: '#64748B', icone: 'circle', descricao: '', ate_dias: null });
        break;
      }
      case 'crit-subir': case 'crit-descer': {
        const ord = r.ordem, k = b.dataset.k, lig = ord.filter(c => r['usar_' + c]);
        const pos = lig.indexOf(k), alvo = lig[b.dataset.acao === 'crit-subir' ? pos - 1 : pos + 1];
        const a1 = ord.indexOf(k), a2 = ord.indexOf(alvo);
        [ord[a1], ord[a2]] = [ord[a2], ord[a1]];
        break;
      }
      default: return;
    }
    render();
    if (b.dataset.acao === 'adicionar') setTimeout(() => { const el = document.querySelector(`.pcfg-nivel[data-i="${rascunho.niveis.length - 1}"] .pcfg-nome`); el?.focus(); el?.select(); }, 30);
  }

  // ---------------------------------------------------------------- abrir / salvar / restaurar
  window.openPrioConfig = function () {
    if (!can.adminRole()) return;
    somenteLeitura = !can.admin();
    rascunho = clonePrio(prioRegras);
    rascunho.ordem = Array.isArray(rascunho.ordem) && rascunho.ordem.length === 3 ? rascunho.ordem : ['manual', 'classificacao', 'prazo'];
    render();
    $('prioCfgSave').classList.toggle('hidden', somenteLeitura);
    $('prioCfgReset').classList.toggle('hidden', somenteLeitura);
    openModal('prioConfigModal');
    $('prioCfgBody').scrollTop = 0;
  };
  window.closePrioConfig = () => closeModal('prioConfigModal');

  window.salvarPrioConfig = async function () {
    if (somenteLeitura) return;
    const r = normalizar(rascunho);
    const erro = validar(r);
    if (erro) { showToast(erro, 'error'); return; }
    const btn = $('prioCfgSave');
    setButtonLoading(btn, true, 'Salvando…');
    const res = await dbRun(sb.rpc('prioridade_config_salvar', { p_regras: r }), 'Prioridades atualizadas para toda a equipe.');
    setButtonLoading(btn, false);
    if (!res.ok) return;
    aplicarRegrasPrioridade(res.data || r);
    closeModal('prioConfigModal');
    renderAll();
    window.loadAll?.();
  };

  window.restaurarPrioConfig = function () {
    if (somenteLeitura) return;
    openConfirmModal('Restaurar prioridades', 'Voltar aos quatro níveis originais (Urgente, Alta, Média e Baixa), calculados só pelo prazo: até 1, 3 e 7 dias. As escolhas manuais deixam de valer.', async () => {
      const res = await dbRun(sb.rpc('prioridade_config_restaurar'), 'Configuração original restaurada.');
      if (!res.ok) return;
      aplicarRegrasPrioridade(null);
      closeModal('prioConfigModal');
      renderAll();
      window.loadAll?.();
    }, 'Restaurar');
  };

  document.addEventListener('DOMContentLoaded', () => {
    const body = $('prioCfgBody');
    if (!body) return;
    body.addEventListener('input', aoMudar);
    body.addEventListener('change', aoMudar);
    body.addEventListener('click', aoClicar);
  });
})();
