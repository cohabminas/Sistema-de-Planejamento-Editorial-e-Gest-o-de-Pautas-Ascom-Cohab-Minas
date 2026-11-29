// =============================================================================
// Edge Function: pautas-publicas  (v1)
// Portal público de pautas • Ascom Cohab Minas
//
// Endpoint PÚBLICO (sem login, verify_jwt = false). Não é "sem proteção":
//   • só aceita POST de origens previstas (ALLOWED_ORIGINS) — CORS não substitui
//     as demais validações;
//   • valida o schema por tipo (agenda | realizada | outra), tamanhos, e-mail,
//     datas e URLs; IGNORA qualquer campo administrativo enviado pelo cliente
//     (status, responsável, pauta vinculada…) — ID e status nascem no servidor;
//   • anti-bot: campo-isca (honeypot) + tempo mínimo de preenchimento;
//   • rate limit por hash diário do IP (o IP em si não é guardado — LGPD);
//   • idempotência por submission_key (duplo clique / reenvio = mesma pauta);
//   • as tabelas continuam fechadas para anon (RLS); só esta função grava,
//     com a chave service_role, que existe apenas nos secrets do servidor.
//
// Ações:
//   config  → setores ativos + validação do token opaco da campanha
//   submit  → grava a pauta recebida
// =============================================================================
import { createClient } from "jsr:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);

const LIMIT_10_MIN = 5;
const LIMIT_1_HOUR = 20;
const MIN_FILL_MS = 4000;

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TOKEN_RE = /^[0-9a-f]{24}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

class HttpError extends Error {
  constructor(public status: number, message: string, public field?: string) { super(message); }
}

const db = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

// ------------------------------------------------------------------ utilitários
function originAllowed(origin: string | null): boolean {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.length === 0) return true;
  return ALLOWED_ORIGINS.includes(origin.replace(/\/$/, ""));
}

function corsHeaders(origin: string | null): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": originAllowed(origin) ? origin! : "null",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store",
  };
}

function json(body: unknown, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders(origin), "Content-Type": "application/json" } });
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// remove caracteres de controle (mantém \n e \t), normaliza espaços nas pontas.
// O conteúdo é sempre exibido como TEXTO no painel (escapeHTML) — nunca como HTML.
function clean(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  // deno-lint-ignore no-control-regex
  return v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").replace(/\r\n?/g, "\n").trim().slice(0, max);
}

function validDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const d = new Date(s + "T12:00:00Z");
  if (isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return false;
  const y = d.getUTCFullYear();
  return y >= 2000 && y <= 2100;
}

// extrai URLs http(s) de um texto livre (para exibir como links no painel)
function extractLinks(...texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts) {
    for (const m of t.matchAll(/https?:\/\/[^\s<>"']{3,500}/gi)) {
      try {
        const u = new URL(m[0].replace(/[),.;:!?]+$/, ""));
        if (u.protocol === "http:" || u.protocol === "https:") out.add(u.toString());
      } catch { /* ignora */ }
      if (out.size >= 20) break;
    }
  }
  return [...out];
}

type Field = { key: string; label: string; kind: "curto" | "longo" | "data" | "hora" | "local"; required: boolean };

// Roteiro condicional (perguntas 05–23 do documento da ASCOM)
const PATHS: Record<string, Field[]> = {
  agenda: [
    { key: "q05", label: "Nome ou título da atividade", kind: "curto", required: true },
    { key: "q06", label: "O que será realizado", kind: "longo", required: true },
    { key: "q07", label: "Quem estará envolvido", kind: "longo", required: true },
    { key: "q08", label: "Data prevista", kind: "data", required: true },
    { key: "q09", label: "Horário previsto", kind: "hora", required: false },
    { key: "q10", label: "Local e município", kind: "local", required: true },
    { key: "q11", label: "Como será realizada e qual é o objetivo", kind: "longo", required: true },
    { key: "q12", label: "Responsável pela atividade e contato", kind: "curto", required: true },
    { key: "q13", label: "Informações complementares, documentos ou links", kind: "longo", required: false },
  ],
  realizada: [
    { key: "q14", label: "Atividade ou ação realizada", kind: "curto", required: true },
    { key: "q15", label: "Quando aconteceu", kind: "data", required: true },
    { key: "q16", label: "Local e município", kind: "local", required: true },
    { key: "q17", label: "Quem participou", kind: "longo", required: true },
    { key: "q18", label: "Como aconteceu e quais foram os resultados", kind: "longo", required: true },
    { key: "q19", label: "Registros fotográficos, vídeos, documentos ou links", kind: "longo", required: false },
    { key: "q20", label: "Responsável pela ação e contato", kind: "curto", required: true },
  ],
  outra: [
    { key: "q21", label: "Assunto ou sugestão de pauta", kind: "curto", required: true },
    { key: "q22", label: "Descrição e relevância para a Companhia", kind: "longo", required: true },
    { key: "q23", label: "Contatos, materiais de apoio, documentos ou links", kind: "longo", required: false },
  ],
};

const MAX_LEN: Record<Field["kind"], number> = { curto: 200, longo: 4000, data: 10, hora: 5, local: 300 };

async function campanhaPorToken(token: unknown): Promise<string | null> {
  if (typeof token !== "string" || !TOKEN_RE.test(token)) return null;
  const { data } = await db.from("campanhas").select("id").eq("public_token", token).maybeSingle();
  return data?.id ?? null;
}

async function rateLimit(req: Request): Promise<void> {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim()
    || req.headers.get("cf-connecting-ip") || "desconhecido";
  const day = new Date().toISOString().slice(0, 10);
  // hash com "sal" diário derivado de segredo do servidor: não reversível e não rastreável entre dias
  const ipHash = (await sha256(`${SERVICE_KEY.slice(-16)}|${day}|${ip}`)).slice(0, 32);
  const now = Date.now();
  const { data, error } = await db.from("submissao_limites").select("created_at")
    .eq("ip_hash", ipHash).gte("created_at", new Date(now - 3600_000).toISOString());
  if (error) { console.error("[pautas-publicas] rate:", error.message); return; }
  const lastHour = data?.length ?? 0;
  const last10 = (data ?? []).filter((r: { created_at: string }) => new Date(r.created_at).getTime() > now - 600_000).length;
  if (last10 >= LIMIT_10_MIN || lastHour >= LIMIT_1_HOUR) {
    throw new HttpError(429, "Muitos envios em pouco tempo. Aguarde alguns minutos e tente de novo.");
  }
  await db.from("submissao_limites").insert({ ip_hash: ipHash });
  // limpeza oportunista (dados de controle com mais de 1 dia)
  if (Math.random() < 0.1) await db.from("submissao_limites").delete().lt("created_at", new Date(now - 86400_000).toISOString());
}

// ------------------------------------------------------------------ handler
Deno.serve(async (req) => {
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(origin) });
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405, origin);
  if (!originAllowed(origin)) return json({ error: "Origem não autorizada." }, 403, origin);

  const raw = await req.text();
  if (raw.length > 80_000) return json({ error: "Conteúdo grande demais." }, 413, origin);
  let body: Record<string, unknown>;
  try { body = JSON.parse(raw); } catch { return json({ error: "Requisição inválida." }, 400, origin); }
  if (!body || typeof body !== "object") return json({ error: "Requisição inválida." }, 400, origin);
  const action = String(body.action ?? "");

  try {
    // ------------------------------------------------------------- config
    if (action === "config") {
      const { data: setores, error } = await db.from("setores").select("nome").eq("ativo", true).order("nome");
      if (error) throw new HttpError(500, "Não foi possível carregar o formulário.");
      const campanhaOk = body.c ? Boolean(await campanhaPorToken(body.c)) : false;
      return json({ ok: true, setores: (setores ?? []).map((s: { nome: string }) => s.nome), campanha: campanhaOk }, 200, origin);
    }

    // ------------------------------------------------------------- submit
    if (action === "submit") {
      // Anti-bot: campo-isca preenchido ou envio rápido demais → resposta neutra, nada gravado
      if (clean(body.website, 200) !== "") return json({ ok: true }, 200, origin);
      const elapsed = Number(body.elapsed_ms ?? 0);
      if (!Number.isFinite(elapsed) || elapsed < MIN_FILL_MS) {
        throw new HttpError(400, "Revise as respostas e envie novamente.");
      }

      const key = String(body.submission_key ?? "");
      if (!UUID_RE.test(key)) throw new HttpError(400, "Requisição inválida.");

      // Idempotência: mesma chave = mesma pauta (duplo clique, rede instável)
      const { data: existing } = await db.from("pautas_recebidas").select("id").eq("submission_key", key).maybeSingle();
      if (existing) return json({ ok: true, id: existing.id, repetido: true }, 200, origin);

      const tipo = String(body.tipo ?? "");
      const fields = PATHS[tipo];
      if (!fields) throw new HttpError(400, "Escolha o tipo de informação.", "tipo");

      const nome = clean(body.nome, 120);
      const email = clean(body.email, 254).toLowerCase();
      let setor = clean(body.setor, 120);
      if (setor === "Outro") setor = clean(body.setor_outro, 120);
      if (nome.length < 3) throw new HttpError(400, "Informe seu nome completo.", "nome");
      if (setor.length < 2) throw new HttpError(400, "Informe a gerência, assessoria ou setor.", "setor");
      if (!EMAIL_RE.test(email)) throw new HttpError(400, "Informe um e-mail válido.", "email");

      // Só os campos do caminho escolhido (ignora tudo o mais que vier do cliente)
      const input = (body.respostas && typeof body.respostas === "object") ? body.respostas as Record<string, unknown> : {};
      const respostas: Record<string, { pergunta: string; resposta: string }> = {};
      for (const f of fields) {
        const v = clean(input[f.key], MAX_LEN[f.kind]);
        if (f.required && !v) throw new HttpError(400, `Preencha: ${f.label}.`, f.key);
        if (v && f.kind === "data" && !validDate(v)) throw new HttpError(400, `Data inválida: ${f.label}.`, f.key);
        if (v && f.kind === "hora" && !TIME_RE.test(v)) throw new HttpError(400, `Horário inválido: ${f.label}.`, f.key);
        if (v) respostas[f.key] = { pergunta: f.label, resposta: v };
      }

      await rateLimit(req);

      const titulo = (respostas.q05 ?? respostas.q14 ?? respostas.q21).resposta;
      const data = respostas.q08?.resposta ?? respostas.q15?.resposta ?? null;
      const hora = respostas.q09?.resposta ?? null;
      const local = respostas.q10?.resposta ?? respostas.q16?.resposta ?? null;
      const links = extractLinks(...Object.values(respostas).map((r) => r.resposta));
      const campanhaId = await campanhaPorToken(body.c);

      const ins = await db.from("pautas_recebidas").insert({
        tipo, titulo, nome, setor, email,
        data_atividade: data, hora_atividade: hora, local,
        respostas: { versao: 1, campos: respostas, links },
        campanha_id: campanhaId,
        submission_key: key,
        // status, responsável, orientação e vínculo NUNCA vêm do cliente
      }).select("id").single();

      if (ins.error) {
        if (ins.error.code === "23505") {
          const again = await db.from("pautas_recebidas").select("id").eq("submission_key", key).maybeSingle();
          if (again.data) return json({ ok: true, id: again.data.id, repetido: true }, 200, origin);
        }
        console.error("[pautas-publicas] insert:", ins.error.code);
        throw new HttpError(500, "Não foi possível registrar agora. Tente novamente em instantes.");
      }

      // Setor digitado em "Outro": entra como sugestão para a ASCOM aprovar (não aparece no formulário até lá)
      if (clean(body.setor, 120) === "Outro") {
        const { data: ja } = await db.from("setores").select("id").ilike("nome", setor.replace(/[%_\\]/g, "\\$&")).maybeSingle();
        if (!ja) await db.from("setores").insert({ nome: setor, ativo: false, sugerido: true });
      }

      await db.from("pauta_recebida_eventos").insert({
        pauta_recebida_id: ins.data.id, actor_nome: "Portal público", acao: "recebida",
        detalhe: campanhaId ? "Recebida pelo link de uma campanha de e-mail." : "Recebida pelo portal público.",
      });
      return json({ ok: true, id: ins.data.id }, 200, origin);
    }

    return json({ error: "Ação desconhecida." }, 400, origin);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, field: e.field }, e.status, origin);
    console.error("[pautas-publicas] erro inesperado");
    return json({ error: "Não foi possível concluir agora. Tente novamente." }, 500, origin);
  }
});
