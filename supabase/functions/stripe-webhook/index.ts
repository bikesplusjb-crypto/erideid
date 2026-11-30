// eRideID · Stripe webhook (Supabase Edge Function "stripe-webhook").
// Stripe calls this when a shop subscribes, renews, fails a payment or cancels.
// It checks Stripe's signature, then updates that shop's plan in the database.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   STRIPE_WEBHOOK_SECRET  the endpoint's signing secret from Stripe (whsec_...)
// Provided automatically by Supabase: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
import { createClient } from "jsr:@supabase/supabase-js@2";
import { verifyStripeSignature, planFromEvent } from "./logic.js";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json(405, { error: "POST only" });
  const secret = Deno.env.get("STRIPE_WEBHOOK_SECRET") ?? "";
  if (!secret) return json(500, { error: "STRIPE_WEBHOOK_SECRET is not set" });

  const raw = await req.text();
  const ok = await verifyStripeSignature(raw, req.headers.get("stripe-signature"), secret);
  if (!ok) return json(400, { error: "Bad signature" });

  let evt: any;
  try { evt = JSON.parse(raw); } catch { return json(400, { error: "Bad JSON" }); }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  // Each Stripe event is handled once, even if Stripe retries it.
  const plan = planFromEvent(evt);
  const ins = await db.from("billing_events").insert({ stripe_event_id: evt.id, type: evt.type, summary: plan?.summary ?? plan ?? {} });
  if (ins.error) {
    if (ins.error.code === "23505") return json(200, { received: true, duplicate: true });
    return json(500, { error: ins.error.message });
  }
  if (!plan || (plan as any).skip) return json(200, { received: true, ignored: (plan as any)?.skip ?? evt.type });

  // Find the shop: by id (checkout), else by subscription, else by customer.
  let shopId: string | null = null;
  const f = (plan as any).find;
  if (f.shopId) {
    const r = await db.from("shops").select("id").eq("id", f.shopId).maybeSingle();
    shopId = r.data?.id ?? null;
  }
  if (!shopId && f.subscriptionId) {
    const r = await db.from("shops").select("id").eq("stripe_subscription_id", f.subscriptionId).maybeSingle();
    shopId = r.data?.id ?? null;
  }
  if (!shopId && f.customerId) {
    const r = await db.from("shops").select("id").eq("stripe_customer_id", f.customerId).maybeSingle();
    shopId = r.data?.id ?? null;
  }
  if (!shopId) return json(200, { received: true, ignored: "no matching shop" });

  const up = await db.from("shops").update({ ...(plan as any).set, plan_updated_at: new Date().toISOString() }).eq("id", shopId);
  if (up.error) {
    // Forget this event so Stripe's automatic retry is processed, not skipped as a duplicate.
    await db.from("billing_events").delete().eq("stripe_event_id", evt.id);
    return json(500, { error: up.error.message });
  }
  await db.from("billing_events").update({ shop_id: shopId }).eq("stripe_event_id", evt.id);
  return json(200, { received: true, shop: shopId, set: (plan as any).set.plan_status });
});
