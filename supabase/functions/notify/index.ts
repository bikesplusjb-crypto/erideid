// eRideID · notify (Supabase Edge Function).
// Sends one message that staff already queued with queue_message().
//   POST { message_id }  with the signed-in user's token → sends it, returns { ok, status, error? }
//   GET                  with the signed-in user's token → { sms: bool, email: bool } (is each channel switched on?)
//
// Secrets (Supabase → Edge Functions → Secrets; never in the app or the repo):
//   Texts:  TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN (or TWILIO_API_KEY_SID + TWILIO_API_KEY_SECRET)
//           and TWILIO_MESSAGING_SERVICE_SID (recommended) or TWILIO_FROM (+1… number)
//   Email:  RESEND_API_KEY and EMAIL_FROM (e.g. "eRideID <notify@erideid.com>", on a domain verified in Resend)
// Provided by Supabase: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY
import { createClient } from "jsr:@supabase/supabase-js@2";
import { cors, configured, twilioRequest, resendRequest, readResult, friendlyError } from "./logic.js";

Deno.serve(async (req: Request) => {
  const headers = { ...cors(req.headers.get("origin") || ""), "Content-Type": "application/json" };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });

  const env = Deno.env.toObject();
  const url = env.SUPABASE_URL!, anon = env.SUPABASE_ANON_KEY!, service = env.SUPABASE_SERVICE_ROLE_KEY!;
  const jwt = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!jwt) return reply(401, { error: "Please sign in." });
  const asUser = createClient(url, anon, { global: { headers: { Authorization: "Bearer " + jwt } }, auth: { persistSession: false } });
  const { data: who, error: whoErr } = await asUser.auth.getUser(jwt);
  if (whoErr || !who?.user) return reply(401, { error: "Please sign in again." });

  if (req.method === "GET") return reply(200, configured(env));
  if (req.method !== "POST") return reply(405, { error: "POST only" });

  let input: any = {};
  try { input = await req.json(); } catch { return reply(400, { error: "Bad request" }); }
  const id = String(input.message_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return reply(400, { error: "Bad message id" });

  const db = createClient(url, service, { auth: { persistSession: false } });
  const { data: msg } = await db.from("ticket_messages").select("*").eq("id", id).maybeSingle();
  // Only the person who queued it may send it, and only once.
  if (!msg || msg.created_by !== who.user.id) return reply(404, { error: "Message not found." });
  if (msg.status !== "queued") return reply(409, { error: "This message was already handled (" + msg.status + ")." });

  const on = configured(env);
  if ((msg.channel === "sms" && !on.sms) || (msg.channel === "email" && !on.email)) {
    await db.rpc("mark_message", { p_id: id, p_status: "failed", p_error: "not_configured" });
    return reply(200, { ok: false, status: "failed", error: msg.channel === "sms" ? "Texting isn't switched on for eRideID yet." : "Email isn't switched on for eRideID yet." });
  }

  await db.rpc("mark_message", { p_id: id, p_status: "sending" });
  const { data: shop } = await db.from("shops").select("name, reply_email").eq("id", msg.shop_id).maybeSingle();
  const r = msg.channel === "sms" ? twilioRequest(env, msg) : resendRequest(env, msg, shop);
  let result;
  try {
    const res = await fetch(r.url, r.init);
    let json = {};
    try { json = await res.json(); } catch { /* empty body */ }
    result = readResult(msg.channel, res.status, json);
  } catch (e) {
    result = { ok: false, error: "network: " + String(e).slice(0, 200) };
  }
  await db.rpc("mark_message", { p_id: id, p_status: result.ok ? "sent" : "failed", p_provider_id: result.id ?? null, p_error: result.ok ? null : result.error });
  return reply(200, result.ok ? { ok: true, status: "sent" } : { ok: false, status: "failed", error: friendlyError(result.error) });
});
