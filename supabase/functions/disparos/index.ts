// =============================================================================
// Edge Function: disparos  (v2 — envio coletivo, CC e Reply-To)
// Envio de e-mails das campanhas de coleta de pautas • Ascom Cohab Minas
//
// Quem pode chamar:
//   • o agendador do banco (pg_cron + pg_net), com o cabeçalho x-cron-secret
//     conferido no Vault  → ação "tick";
//   • um administrador logado (JWT válido + public.is_admin(), que exige 2FA
//     ou dispositivo confiável) → ações do painel.
//
// Nunca simula envio: sem EMAIL_API_KEY/EMAIL_FROM configurados nos secrets,
// responde "não configurado" e nada é marcado como enviado.
// "aceito" = o provedor ACEITOU a mensagem; não significa entrega na caixa.
//
// Secrets (somente nomes):
//   EMAIL_PROVIDER   resend | brevo            (padrão: resend)
//   EMAIL_API_KEY    chave da API do provedor
//   EMAIL_FROM       remetente verificado, ex.: ascom@cohab.mg.gov.br
//   EMAIL_FROM_NAME  ex.: Assessoria de Comunicação Social | Cohab Minas
//   EMAIL_REPLY_TO   (opcional) usado só se a tabela config_envio não existir
//   PUBLIC_FORM_URL  URL HTTPS do portal (padrão: GitHub Pages /pautas/)
//   ALLOWED_ORIGINS  origens do painel (CORS)
//
// Envio coletivo (config_envio.coletivo = true, padrão): cada disparo vira UMA
// mensagem com todos os destinatários no "Para" (em blocos de até 90), a cópia
// (CC) configurada e o "Responder para" institucional. Desligado: uma
// mensagem por pessoa, sem CC (para não gerar uma cópia por destinatário).
// =============================================================================
import { createClient } from "jsr:@supabase/supabase-js@2";
import "./agenda.js";

// deno-lint-ignore no-explicit-any
const Agenda = (globalThis as any).AgendaCohab;

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);

const PROVIDER = (Deno.env.get("EMAIL_PROVIDER") ?? "resend").toLowerCase();
const API_KEY = Deno.env.get("EMAIL_API_KEY") ?? "";
const FROM = Deno.env.get("EMAIL_FROM") ?? "";
const FROM_NAME = Deno.env.get("EMAIL_FROM_NAME") ?? "Assessoria de Comunicação Social | Cohab Minas";
const REPLY_TO = Deno.env.get("EMAIL_REPLY_TO") ?? "";
const FORM_URL = (Deno.env.get("PUBLIC_FORM_URL") ??
  "https://cohabminas.github.io/Sistema-de-Planejamento-Editorial-e-Gest-o-de-Pautas-Ascom-Cohab-Minas/pautas/").trim();

const BATCH = 100;                 // limite do disparos_reivindicar
const MAX_DEST_MSG = 99;           // Brevo: até 99 destinatários por mensagem (Para + CC + CCO)
const MAX_TENTATIVAS = 3;
const MISSED_TOLERANCE_MS = 3 * 3600_000; // atraso maior que isso = ocorrência perdida (não dispara atrasado)
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CONFIGURED = Boolean(API_KEY && EMAIL_RE.test(FROM) && ["resend", "brevo"].includes(PROVIDER) && FORM_URL.startsWith("https://"));

class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}

const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

// ------------------------------------------------------------------ HTTP
function originAllowed(origin: string | null): boolean {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.length === 0) return true;
  return ALLOWED_ORIGINS.includes(origin.replace(/\/$/, ""));
}
function corsHeaders(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": originAllowed(origin) ? origin! : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version, x-region",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
}
function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(origin), "Content-Type": "application/json" } });
}
// deno-lint-ignore no-explicit-any
function must(res: { data: any; error: { message: string } | null }, ctx: string): any {
  if (res.error) { console.error(`[disparos] ${ctx}:`, res.error.message); throw new HttpError(500, `Falha no banco (${ctx}).`); }
  return res.data;
}

// ------------------------------------------------------------------ modelo de e-mail
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function formLink(token: string | null): string {
  const u = new URL(FORM_URL);
  if (token) u.searchParams.set("c", token);
  return u.toString();
}

// O corpo editável é TEXTO: é escapado.
export function renderEmail(assunto: string, corpo: string, token: string | null) {
  const link = formLink(token);
  const texto = corpo.replace(/\r\n?/g, "\n").trim();
  // [BOTAO] ou [BOTAO:Texto do botão] marca onde entra o botão (o painel monta isso sozinho)
  const m = texto.match(/\[BOTAO(?::([^\]\n]{1,60}))?\]/);
  const rotulo = (m?.[1] ?? "").trim() || "Compartilhar agenda ou pauta";
  const partes = m ? [texto.slice(0, m.index), texto.slice(m.index! + m[0].length)] : [texto, ""];
  const paras = (t: string) => t.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    .map((p) => `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#2B2B2B">${esc(p).replace(/\n/g, "<br>")}</p>`).join("");
  const botao = `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:8px 0 24px"><tr><td style="border-radius:10px;background:#B84231">
<a href="${esc(link)}" target="_blank" style="display:inline-block;padding:14px 26px;font-size:16px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:10px">${esc(rotulo)}</a></td></tr></table>`;
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(assunto)}</title></head>
<body style="margin:0;padding:0;background:#F4F1EE;font-family:Segoe UI,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#F4F1EE"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background:#FFFFFF;border-radius:14px;overflow:hidden;border:1px solid #E7E1DB">
<tr><td style="background:#B84231;height:6px;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="padding:28px 28px 8px">
<p style="margin:0 0 20px;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#963324;font-weight:700">Cohab Minas · ASCOM</p>
${paras(partes[0])}${botao}${paras(partes.slice(1).join(""))}
<p style="margin:0 0 8px;font-size:13px;line-height:1.5;color:#6B6B6B">Se o botão não abrir, copie e cole este endereço no navegador:<br><a href="${esc(link)}" style="color:#963324;word-break:break-all">${esc(link)}</a></p>
</td></tr>
<tr><td style="padding:16px 28px 24px;border-top:1px solid #EFEAE5;font-size:12px;line-height:1.5;color:#8A8A8A">Mensagem institucional da Assessoria de Comunicação Social da Cohab Minas.</td></tr>
</table></td></tr></table></body></html>`;
  const text = `${partes[0].trim()}\n\n${rotulo}: ${link}\n\n${partes.slice(1).join("").trim()}`.trim() +
    `\n\n--\nMensagem institucional da Assessoria de Comunicação Social | Cohab Minas`;
  return { html, text, link };
}

// ------------------------------------------------------------------ configuração de envio
type ConfigEnvio = { coletivo: boolean; cc: string[]; replyTo: string };
async function loadConfig(): Promise<ConfigEnvio> {
  const { data, error } = await db.from("config_envio").select("coletivo,cc,reply_to").eq("id", 1).maybeSingle();
  if (error) console.error("[disparos] config_envio:", error.message);
  const cc = ((data?.cc ?? ["acs@cohab.mg.gov.br"]) as string[]).map((e) => String(e).trim().toLowerCase()).filter((e) => EMAIL_RE.test(e));
  const replyTo = String(data ? (data.reply_to ?? "") : (REPLY_TO || "acs@cohab.mg.gov.br")).trim().toLowerCase();
  return { coletivo: data ? data.coletivo !== false : true, cc: [...new Set(cc)].slice(0, 10), replyTo: EMAIL_RE.test(replyTo) ? replyTo : "" };
}

// ------------------------------------------------------------------ provedor
type SendResult = { ok: true; id: string } | { ok: false; definitivo: boolean; incerto: boolean; erro: string };

async function sendEmail(to: string[], cc: string[], replyTo: string, assunto: string, html: string, text: string, idemKey: string): Promise<SendResult> {
  if (!CONFIGURED) return { ok: false, definitivo: false, incerto: false, erro: "Provedor de e-mail não configurado no servidor." };
  try {
    let res: Response;
    if (PROVIDER === "brevo") {
      res = await fetch("https://api.brevo.com/v3/smtp/email", {
        method: "POST", signal: AbortSignal.timeout(15000),
        headers: { "api-key": API_KEY, "Content-Type": "application/json", "Accept": "application/json" },
        body: JSON.stringify({
          sender: { email: FROM, name: FROM_NAME }, to: to.map((email) => ({ email })),
          ...(cc.length ? { cc: cc.map((email) => ({ email })) } : {}),
          subject: assunto, htmlContent: html, textContent: text, ...(replyTo ? { replyTo: { email: replyTo } } : {}),
          headers: { "X-Idempotency-Key": idemKey },
        }),
      });
    } else {
      res = await fetch("https://api.resend.com/emails", {
        method: "POST", signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${API_KEY}`, "Content-Type": "application/json", "Idempotency-Key": idemKey },
        body: JSON.stringify({
          from: `${FROM_NAME} <${FROM}>`, to, ...(cc.length ? { cc } : {}), subject: assunto, html, text, ...(replyTo ? { reply_to: replyTo } : {}),
        }),
      });
    }
    const raw = await res.text();
    // deno-lint-ignore no-explicit-any
    let data: any = {}; try { data = JSON.parse(raw); } catch { /* vazio */ }
    if (res.ok) return { ok: true, id: String(data.id ?? data.messageId ?? "aceito").slice(0, 200) };
    const msg = String(data.message ?? data.error ?? data.code ?? `HTTP ${res.status}`).slice(0, 300);
    const temporario = res.status === 429 || res.status >= 500 || res.status === 408;
    return { ok: false, definitivo: !temporario, incerto: false, erro: `${res.status}: ${msg}` };
  } catch (e) {
    // Timeout/rede: o provedor pode ter recebido. Resend usa Idempotency-Key, então repetir é seguro;
    // no Brevo marcamos como incerto para não reenviar às cegas.
    const erro = e instanceof Error && e.name === "TimeoutError" ? "Tempo esgotado aguardando o provedor." : "Falha de rede ao contatar o provedor.";
    return { ok: false, definitivo: false, incerto: PROVIDER === "brevo", erro };
  }
}

// ------------------------------------------------------------------ fila
async function processQueue(execucao: string | null, budgetMs = 40_000) {
  const start = Date.now();
  const cfg = await loadConfig();
  const tocadas = new Set<string>();
  let aceitos = 0, falhas = 0, mensagens = 0;
  while (Date.now() - start < budgetMs) {
    const lote = must(await db.rpc("disparos_reivindicar", { p_limite: BATCH, p_execucao: execucao }), "reivindicar") ?? [];
    if (!lote.length) break;
    // agrupa por disparo (execução): no modo coletivo cada disparo vira uma mensagem só
    // deno-lint-ignore no-explicit-any
    const grupos = new Map<string, any[]>();
    for (const e of lote) { if (!grupos.has(e.execucao_id)) grupos.set(e.execucao_id, []); grupos.get(e.execucao_id)!.push(e); }
    for (const [execId, itens] of grupos) {
      if (!tocadas.has(execId)) {
        tocadas.add(execId);
        await db.from("campanha_execucoes").update({
          modo: cfg.coletivo ? "coletivo" : "individual", cc: cfg.coletivo ? cfg.cc : [], reply_to: cfg.replyTo || null,
        }).eq("id", execId).is("modo", null);
      }
      // sem repetidos: o mesmo endereço só entra uma vez por mensagem
      const vistos = new Set<string>();
      // deno-lint-ignore no-explicit-any
      const unicos: any[] = []; const repetidos: any[] = [];
      for (const e of itens) { const k = String(e.email).toLowerCase(); (vistos.has(k) ? repetidos : unicos).push(e); vistos.add(k); }
      for (const e of repetidos) await db.from("envios").update({ status: "aceito", erro: "Endereço repetido: incluído na mesma mensagem.", enviado_em: new Date().toISOString() }).eq("id", e.id);
      const ccMsg = cfg.coletivo ? cfg.cc.filter((c) => !vistos.has(c)) : [];
      const porMsg = cfg.coletivo ? Math.max(1, Math.min(90, MAX_DEST_MSG - ccMsg.length)) : 1;
      for (let i = 0; i < unicos.length; i += porMsg) {
        const bloco = unicos.slice(i, i + porMsg);
        const e0 = bloco[0];
        const { html, text } = renderEmail(e0.assunto ?? "", e0.corpo ?? "", e0.public_token ?? null);
        const r = await sendEmail(bloco.map((e) => e.email), ccMsg, cfg.replyTo, e0.assunto ?? "", html, text, e0.id);
        mensagens++;
        for (const e of bloco) {
          let patch: Record<string, unknown>;
          if (r.ok) { patch = { status: "aceito", provider_id: r.id, erro: null, enviado_em: new Date().toISOString() }; aceitos++; }
          else if (r.incerto) { patch = { status: "incerto", erro: r.erro }; falhas++; }
          else if (r.definitivo || e.tentativas >= MAX_TENTATIVAS) { patch = { status: "falha_definitiva", erro: r.erro }; falhas++; }
          else {
            const espera = 5 * 60_000 * 2 ** (e.tentativas - 1); // 5, 10, 20 min
            patch = { status: "falha", erro: r.erro, proxima_tentativa: new Date(Date.now() + espera).toISOString() }; falhas++;
          }
          const u = await db.from("envios").update(patch).eq("id", e.id);
          if (u.error) console.error("[disparos] gravar envio:", u.error.message);
        }
        await new Promise((res) => setTimeout(res, 150)); // ritmo abaixo do limite dos provedores
      }
    }
  }
  for (const id of tocadas) await db.rpc("disparos_finalizar", { p_execucao: id });
  if (execucao && !tocadas.has(execucao)) await db.rpc("disparos_finalizar", { p_execucao: execucao });
  return { aceitos, falhas, mensagens };
}

// deno-lint-ignore no-explicit-any
function proxima(c: any, afterMs: number): string | null {
  const ms = Agenda.nextOccurrence(c, afterMs);
  return ms == null ? null : new Date(ms).toISOString();
}

async function tick() {
  const incertos = must(await db.rpc("disparos_marcar_incertos"), "incertos");
  const now = Date.now();
  const vencidas = must(await db.from("campanhas").select("*").eq("status", "ativa")
    .lte("next_run_at", new Date(now).toISOString()).order("next_run_at").limit(20), "campanhas vencidas") ?? [];
  const resumo = { incertos, reservadas: 0, perdidas: 0, sem_provedor: 0 };
  for (const c of vencidas) {
    const agendada = new Date(c.next_run_at).getTime();
    if (now - agendada > MISSED_TOLERANCE_MS) {
      must(await db.rpc("disparos_registrar_perdida", { p_campanha: c.id, p_agendada: c.next_run_at, p_proxima: proxima(c, now) }), "perdida");
      resumo.perdidas++;
      continue;
    }
    if (!CONFIGURED) {
      await db.from("campanhas").update({ aviso: "Envio pendente: o provedor de e-mail ainda não foi configurado no servidor. Nada foi enviado." }).eq("id", c.id);
      resumo.sem_provedor++;
      continue;
    }
    const id = must(await db.rpc("disparos_reservar", {
      p_campanha: c.id, p_agendada: c.next_run_at, p_proxima: proxima(c, agendada), p_tipo: "agendada", p_criado_por: null,
    }), "reservar");
    if (id) resumo.reservadas++;
  }
  const fila = CONFIGURED ? await processQueue(null) : { aceitos: 0, falhas: 0 };
  return { ...resumo, ...fila };
}

// ------------------------------------------------------------------ handler
Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405, origin);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* corpo vazio */ }
  const action = String(body.action ?? "");

  try {
    // ---------------------------------------------- agendador (pg_cron)
    const cronSecret = req.headers.get("x-cron-secret");
    if (cronSecret) {
      const ok = must(await db.rpc("disparos_verificar_cron", { p_segredo: cronSecret }), "cron");
      if (!ok) return json({ error: "Não autorizado." }, 401, null);
      return json({ ok: true, configurado: CONFIGURED, ...(await tick()) }, 200, null);
    }

    // ---------------------------------------------- painel (admin)
    if (!originAllowed(origin)) return json({ error: "Origem não autorizada." }, 403, origin);
    const authHeader = req.headers.get("Authorization") ?? "";
    if (!authHeader.startsWith("Bearer ")) return json({ error: "Não autenticado." }, 401, origin);
    const userClient = createClient(SUPABASE_URL, ANON_KEY, {
      global: { headers: { Authorization: authHeader } }, auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: u, error: ue } = await userClient.auth.getUser();
    if (ue || !u?.user) return json({ error: "Sessão inválida ou expirada." }, 401, origin);
    const { data: isAdmin } = await userClient.rpc("is_admin");
    if (isAdmin !== true) return json({ error: "Somente administradores com verificação em 2 etapas podem gerenciar envios." }, 403, origin);
    const userId = u.user.id;
    const prof = must(await db.from("profiles").select("nome").eq("id", userId).maybeSingle(), "perfil");
    const log = async (detalhe: string) => {
      await db.from("logs").insert({ acao: "SUGESTÃO", detalhe: detalhe.slice(0, 1000), user_id: userId, user_nome: prof?.nome ?? "Administrador" });
    };

    const campanhaId = String(body.campanha_id ?? "");
    // deno-lint-ignore no-explicit-any
    const loadCampanha = async (): Promise<any> => {
      if (!UUID_RE.test(campanhaId)) throw new HttpError(400, "Campanha inválida.");
      const c = must(await db.from("campanhas").select("*").eq("id", campanhaId).maybeSingle(), "campanha");
      if (!c) throw new HttpError(404, "Campanha não encontrada.");
      return c;
    };
    const requireProvider = () => {
      if (!CONFIGURED) throw new HttpError(503, "O provedor de e-mail ainda não foi configurado no servidor. Nenhum e-mail foi enviado.", "not_configured");
    };

    if (action === "status") {
      return json({
        ok: true, configurado: CONFIGURED, provedor: CONFIGURED ? PROVIDER : null,
        remetente: CONFIGURED ? `${FROM_NAME} <${FROM}>` : null, form_url: FORM_URL, envio: await loadConfig(),
        faltando: [!API_KEY && "EMAIL_API_KEY", !EMAIL_RE.test(FROM) && "EMAIL_FROM",
          !["resend", "brevo"].includes(PROVIDER) && "EMAIL_PROVIDER"].filter(Boolean),
      }, 200, origin);
    }

    if (action === "preview") {
      const assunto = String(body.assunto ?? "").slice(0, 200);
      const corpo = String(body.corpo ?? "").slice(0, 5000);
      let token: string | null = null;
      if (UUID_RE.test(campanhaId)) token = (await loadCampanha()).public_token;
      return json({ ok: true, ...renderEmail(assunto, corpo, token) }, 200, origin);
    }

    // Ativar / retomar / reprogramar após edição: o SERVIDOR calcula a próxima ocorrência
    if (action === "schedule") {
      const c = await loadCampanha();
      if (c.status === "cancelada" || c.status === "concluida") throw new HttpError(400, "Esta campanha já foi encerrada. Duplique-a para usar de novo.");
      if (c.tipo_agenda === "agora") throw new HttpError(400, "Campanha de envio imediato: use “Enviar agora”.");
      const next = proxima(c, Date.now());
      if (!next) throw new HttpError(400, "Não há próxima ocorrência para esta programação (verifique data e horário).");
      must(await db.from("campanhas").update({ status: "ativa", next_run_at: next, aviso: null }).eq("id", c.id), "ativar");
      await log(`Campanha de e-mail "${c.nome}" ativada (${Agenda.describe(c)}).`);
      const proximas = Agenda.nextOccurrences(c, Date.now(), 5).map((ms: number) => new Date(ms).toISOString());
      return json({ ok: true, next_run_at: next, proximas, configurado: CONFIGURED }, 200, origin);
    }

    if (action === "send_now") {
      if (body.confirm !== true) throw new HttpError(400, "Confirme o envio.");
      requireProvider();
      const c = await loadCampanha();
      if (c.status === "cancelada") throw new HttpError(400, "Campanha cancelada.");
      const agora = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
      const exec = must(await db.rpc("disparos_reservar", {
        p_campanha: c.id, p_agendada: agora, p_proxima: null, p_tipo: "manual", p_criado_por: userId,
      }), "reservar");
      if (!exec) throw new HttpError(409, "Já existe um envio desta campanha em andamento. Aguarde alguns segundos.");
      await log(`Envio manual da campanha "${c.nome}" iniciado.`);
      const r = await processQueue(exec, 45_000);
      const x = must(await db.from("campanha_execucoes").select("status,total,aceitos,falhas,erro").eq("id", exec).single(), "execução");
      return json({ ok: true, execucao_id: exec, ...x, ...r }, 200, origin);
    }

    if (action === "send_test") {
      requireProvider();
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!EMAIL_RE.test(email) || email.length > 254) throw new HttpError(400, "Informe um e-mail de teste válido.");
      const c = await loadCampanha();
      const exec = must(await db.from("campanha_execucoes").insert({
        campanha_id: c.id, agendada_para: new Date().toISOString(), tipo: "teste", status: "processando", total: 1,
        criado_por: userId, assunto: `[TESTE] ${c.assunto}`.slice(0, 200), corpo: c.corpo, public_token: c.public_token,
      }).select("id").single(), "execução de teste");
      must(await db.from("envios").insert({ execucao_id: exec.id, email }), "envio de teste");
      await log(`E-mail de teste da campanha "${c.nome}" solicitado.`);
      const r = await processQueue(exec.id, 20_000);
      const e = must(await db.from("envios").select("status,erro").eq("execucao_id", exec.id).single(), "resultado");
      return json({ ok: e.status === "aceito", status: e.status, erro: e.erro, ...r }, 200, origin);
    }

    if (action === "retry_failed") {
      if (body.confirm !== true) throw new HttpError(400, "Confirme o reenvio.");
      requireProvider();
      const execId = String(body.execucao_id ?? "");
      if (!UUID_RE.test(execId)) throw new HttpError(400, "Execução inválida.");
      const n = must(await db.rpc("disparos_reabrir_falhas", { p_execucao: execId, p_incluir_incertos: body.incluir_incertos === true }), "reabrir");
      if (!n) return json({ ok: true, reabertos: 0 }, 200, origin);
      await log(`Reenvio de ${n} destinatário(s) com falha solicitado.`);
      const r = await processQueue(execId, 45_000);
      return json({ ok: true, reabertos: n, ...r }, 200, origin);
    }

    if (action === "run_queue") { // processa a fila agora (sem esperar o próximo ciclo do agendador)
      requireProvider();
      return json({ ok: true, ...(await processQueue(null, 30_000)) }, 200, origin);
    }

    return json({ error: "Ação desconhecida." }, 400, origin);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, code: e.code }, e.status, origin);
    console.error("[disparos] erro inesperado:", e instanceof Error ? e.message : e);
    return json({ error: "Não foi possível concluir agora." }, 500, origin);
  }
});
