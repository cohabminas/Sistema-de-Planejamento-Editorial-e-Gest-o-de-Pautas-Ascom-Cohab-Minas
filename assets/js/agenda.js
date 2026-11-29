/* =============================================================================
 * Agenda de disparos — cálculo de recorrências (compartilhado)
 * Usado no painel (navegador) para pré-visualizar e na Edge Function "disparos"
 * (servidor), que é quem decide de verdade o próximo envio.
 * Instantes em UTC; regras calculadas no fuso da campanha (padrão America/Sao_Paulo).
 * ============================================================================= */
(function (root) {
  'use strict';

  const DEFAULT_TZ = 'America/Sao_Paulo';
  const DAY_MS = 86400000;

  // Diferença (ms) entre o horário local no fuso e o UTC, para um instante
  function tzOffsetMs(tz, instantMs) {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const p = {};
    for (const part of dtf.formatToParts(new Date(instantMs))) p[part.type] = part.value;
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return asUtc - Math.floor(instantMs / 1000) * 1000;
  }

  // Data/hora "de parede" no fuso -> instante UTC (ms)
  function zonedToUtc(y, m, d, hh, mm, tz) {
    const guess = Date.UTC(y, m - 1, d, hh, mm);
    let off = tzOffsetMs(tz, guess);
    let utc = guess - off;
    const off2 = tzOffsetMs(tz, utc);
    if (off2 !== off) utc = guess - off2; // ajuste em mudança de horário de verão
    return utc;
  }

  // Instante UTC -> partes da data no fuso
  function utcToZonedParts(instantMs, tz) {
    const local = new Date(instantMs + tzOffsetMs(tz, instantMs));
    return { y: local.getUTCFullYear(), m: local.getUTCMonth() + 1, d: local.getUTCDate(), dow: local.getUTCDay() };
  }

  const parseHora = (h) => {
    const mt = /^(\d{1,2}):(\d{2})/.exec(String(h || ''));
    if (!mt) return null;
    const hh = +mt[1], mm = +mt[2];
    return hh <= 23 && mm <= 59 ? [hh, mm] : null;
  };
  const parseData = (s) => {
    const mt = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
    return mt ? { y: +mt[1], m: +mt[2], d: +mt[3] } : null;
  };
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const dayNumber = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / DAY_MS);

  /**
   * Próxima ocorrência estritamente depois de `afterMs` (UTC, ms).
   * campanha: { tipo_agenda, hora, dias_semana[], data_unica, dia_mes, regra_mes_curto, data_inicio, fuso }
   * Retorna ms (UTC) ou null quando não há mais ocorrências.
   */
  function nextOccurrence(c, afterMs) {
    const tz = c.fuso || DEFAULT_TZ;
    const hm = parseHora(c.hora);
    const tipo = c.tipo_agenda;
    if (tipo === 'agora') return null;
    if (!hm) return null;

    if (tipo === 'unica') {
      const dt = parseData(c.data_unica);
      if (!dt) return null;
      const t = zonedToUtc(dt.y, dt.m, dt.d, hm[0], hm[1], tz);
      return t > afterMs ? t : null;
    }

    const inicio = parseData(c.data_inicio);
    const inicioDay = inicio ? dayNumber(inicio.y, inicio.m, inicio.d) : null;
    const dias = (Array.isArray(c.dias_semana) ? c.dias_semana : []).map(Number).filter(n => n >= 0 && n <= 6);
    if ((tipo === 'semanal' || tipo === 'quinzenal') && !dias.length) return null;
    if (tipo === 'quinzenal' && inicioDay === null) return null; // a quinzena precisa de uma data de referência
    const diaMes = Number(c.dia_mes);
    if (tipo === 'mensal' && !(diaMes >= 1 && diaMes <= 31)) return null;
    const regra = c.regra_mes_curto === 'pular' ? 'pular' : 'ultimo_dia';

    // semana de referência da quinzena: domingo da semana de início (ou da primeira data válida)
    const refSunday = inicioDay !== null ? inicioDay - new Date(inicioDay * DAY_MS).getUTCDay() : null;

    const start = utcToZonedParts(afterMs, tz);
    let cursor = dayNumber(start.y, start.m, start.d);
    for (let i = 0; i < 800; i++, cursor++) {
      if (inicioDay !== null && cursor < inicioDay) continue;
      const date = new Date(cursor * DAY_MS);
      const y = date.getUTCFullYear(), m = date.getUTCMonth() + 1, d = date.getUTCDate(), dow = date.getUTCDay();
      let ok = false;
      if (tipo === 'semanal') ok = dias.includes(dow);
      else if (tipo === 'quinzenal') {
        const weekIdx = Math.floor((cursor - refSunday) / 7);
        ok = dias.includes(dow) && weekIdx % 2 === 0;
      } else if (tipo === 'mensal') {
        const dim = daysInMonth(y, m);
        if (diaMes <= dim) ok = d === diaMes;
        else ok = regra === 'ultimo_dia' && d === dim;
      }
      if (!ok) continue;
      const t = zonedToUtc(y, m, d, hm[0], hm[1], tz);
      if (t > afterMs) return t;
    }
    return null;
  }

  function nextOccurrences(c, afterMs, n = 5) {
    const out = [];
    let t = afterMs;
    for (let i = 0; i < n; i++) {
      const nx = nextOccurrence(c, t);
      if (nx === null) break;
      out.push(nx);
      t = nx;
    }
    return out;
  }

  const DIAS = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
  const DIAS_CURTOS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

  function describe(c) {
    const hora = (parseHora(c.hora) || []).map(n => String(n).padStart(2, '0')).join(':');
    const lista = (arr) => arr.length <= 1 ? arr.join('') : arr.slice(0, -1).join(', ') + ' e ' + arr[arr.length - 1];
    const dias = (c.dias_semana || []).map(Number).sort();
    switch (c.tipo_agenda) {
      case 'agora': return 'Envio imediato';
      case 'unica': {
        const dt = parseData(c.data_unica);
        return dt ? `Uma vez, em ${String(dt.d).padStart(2, '0')}/${String(dt.m).padStart(2, '0')}/${dt.y} às ${hora}` : 'Uma vez';
      }
      case 'semanal': return dias.length === 1 ? `Toda ${DIAS[dias[0]]} às ${hora}` : `Toda semana (${lista(dias.map(d => DIAS_CURTOS[d]))}) às ${hora}`;
      case 'quinzenal': return `A cada 2 semanas (${lista(dias.map(d => DIAS_CURTOS[d]))}) às ${hora}`;
      case 'mensal': return `Todo dia ${c.dia_mes} do mês às ${hora}${Number(c.dia_mes) > 28 ? (c.regra_mes_curto === 'pular' ? ' (meses sem esse dia são pulados)' : ' (em meses mais curtos, no último dia)') : ''}`;
      default: return '';
    }
  }

  function formatInstant(ms, tz = DEFAULT_TZ) {
    return new Intl.DateTimeFormat('pt-BR', { timeZone: tz, weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ms));
  }

  const api = { DEFAULT_TZ, tzOffsetMs, zonedToUtc, nextOccurrence, nextOccurrences, describe, formatInstant, DIAS, DIAS_CURTOS };
  root.AgendaCohab = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
