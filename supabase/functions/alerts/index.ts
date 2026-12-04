// eRideID · alerts (Supabase Edge Function). Sends automatic emails through Resend.
//   POST { kind: "kit_order", order_id }   from the public registration page → emails the shop (once per order)
//   POST { kind: "rider_alert", scan_id } after a Crash ID use (sticker page) or a ride check-in → emails the bike's owner
//   POST { kind: "bikeindex", serial }     from the check page → stolen matches on Bike Index (bikeindex.org)
//   POST { kind: "renewals" } + x-cron-token header  from the daily scheduler → renewal reminders to customers
// Secrets: RESEND_API_KEY and EMAIL_FROM (already set for "notify"). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY come from Supabase.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { bikeIndexSlim, cors, crashEmail, fromLine, kitOrderEmail, renewalEmail } from "./logic.js";

async function sendEmail(env: Record<string, string>, to: string, name: string, subject: string, text: string, replyTo?: string | null) {
  const body: Record<string, unknown> = { from: fromLine(name, env.EMAIL_FROM), to: [to], subject, text };
  if (replyTo) body.reply_to = replyTo;
  const res = await fetch("https://api.resend.com/emails", { method: "POST", headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let json: any = {}; try { json = await res.json(); } catch { /* empty */ }
  return res.ok && json.id ? { ok: true } : { ok: false, error: "Resend " + res.status + ": " + String(json.message || json.name || "failed").slice(0, 200) };
}

Deno.serve(async (req: Request) => {
  const headers = { ...cors(req.headers.get("origin") || ""), "Content-Type": "application/json" };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply(405, { error: "POST only" });
  const env = Deno.env.toObject();
  let early: any = null;
  if (req.headers.get("content-type")?.includes("json")) { try { early = await req.clone().json(); } catch { /* handled below */ } }
  if (early && early.kind === "bikeindex") {
    const serial = String(early.serial || "").toUpperCase().replace(/[^A-Z0-9 -]/g, "").trim().slice(0, 40);
    if (serial.replace(/[^A-Z0-9]/g, "").length < 5) return reply(400, { error: "Serial too short" });
    try {
      const u = "https://bikeindex.org/api/v3/search?per_page=5&stolenness=stolen&serial=" + encodeURIComponent(serial);
      const r = await fetch(u, { headers: { "Accept": "application/json", "User-Agent": "eRideID stolen check (erideid.com)" }, signal: AbortSignal.timeout(6000) });
      if (!r.ok) return reply(200, { ok: false });
      return reply(200, { ok: true, matches: bikeIndexSlim(await r.json()) });
    } catch { return reply(200, { ok: false }); }
  }
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return reply(200, { ok: false, error: "email not configured" });
  let input: any = {}; try { input = await req.json(); } catch { return reply(400, { error: "Bad request" }); }
  const db = createClient(env.SUPABASE_URL!, env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });

  if (input.kind === "kit_order") {
    const id = String(input.order_id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return reply(400, { error: "Bad order id" });
    const { data: a } = await db.rpc("kit_order_alert", { p_order: id });
    if (!a) return reply(200, { ok: true, sent: false });
    const m = kitOrderEmail(a);
    const r = await sendEmail(env, a.to, "eRideID", m.subject, m.text, a.buyer_email || null);
    return reply(200, { ok: r.ok, sent: r.ok });
  }

  if (input.kind === "crash_scan" || input.kind === "rider_alert") {
    const id = String(input.scan_id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return reply(400, { error: "Bad scan id" });
    const { data: a } = await db.rpc("rider_alert", { p_scan: id });
    if (!a) return reply(200, { ok: true, sent: false });
    const m = crashEmail(a);
    const r = await sendEmail(env, a.to, a.shop + " · eRideID", m.subject, m.text, a.reply_email || null);
    await db.rpc("mark_rider_alert", { p_scan: id, p_status: r.ok ? "sent" : String(r.error || "failed") });
    return reply(200, { ok: r.ok, sent: r.ok });
  }

  if (input.kind === "renewals") {
    const { data: okTok } = await db.rpc("check_cron_token", { p_token: req.headers.get("x-cron-token") || "" });
    if (okTok !== true) return reply(401, { error: "Not allowed" });
    const { data: due, error } = await db.rpc("due_renewal_reminders");
    if (error) return reply(500, { error: error.message });
    let sent = 0, failed = 0;
    for (const row of (due || [])) {
      const m = renewalEmail(row);
      const r = await sendEmail(env, row.to_email, row.shop, m.subject, m.text, row.reply_email);
      await db.rpc("mark_renewal_reminder", { p_plan: row.plan_id, p_status: r.ok ? "sent" : "failed", p_error: r.ok ? null : r.error });
      if (r.ok) sent++; else failed++;
    }
    return reply(200, { ok: true, sent, failed });
  }
  return reply(400, { error: "Unknown kind" });
});
