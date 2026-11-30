// eRideID · Stripe webhook logic (plain JS so it runs in Deno and in Node tests).
// No Stripe SDK: the signature check follows Stripe's documented scheme
// (HMAC-SHA256 of "<timestamp>.<raw body>" with the endpoint's signing secret).

const enc = new TextEncoder();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MONTHLY_CENTS = 3900;
export const YEARLY_CENTS = 39000;

function hex(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""); }
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

// Returns true only for a genuine, recent Stripe signature.
export async function verifyStripeSignature(rawBody, header, secret, toleranceSec = 300, nowSec = Math.floor(Date.now() / 1000)) {
  if (!header || !secret) return false;
  const parts = Object.create(null); const v1 = [];
  for (const kv of String(header).split(",")) {
    const i = kv.indexOf("="); if (i < 0) continue;
    const k = kv.slice(0, i).trim(), v = kv.slice(i + 1).trim();
    if (k === "v1") v1.push(v); else parts[k] = v;
  }
  const t = Number(parts.t);
  if (!t || !v1.length || Math.abs(nowSec - t) > toleranceSec) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = hex(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${rawBody}`)));
  return v1.some(s => safeEqual(s, sig));
}

export function mapSubscriptionStatus(s) {
  if (s === "active" || s === "trialing") return "active";
  if (s === "past_due" || s === "unpaid") return "past_due";
  if (s === "canceled" || s === "incomplete_expired") return "canceled";
  return null; // incomplete / paused: leave the shop as it is
}

function subPeriodEnd(sub) {
  const t = sub.current_period_end ?? sub.items?.data?.[0]?.current_period_end;
  return t ? new Date(t * 1000).toISOString() : null;
}
function subInterval(sub) {
  const it = sub.items?.data?.[0];
  return it?.price?.recurring?.interval ?? it?.plan?.interval ?? null;
}

// Turns one Stripe event into the change to make on a shop.
// Returns null for events we don't act on.
//   { find: { shopId } | { subscriptionId } | { customerId }, set: {...columns}, summary }
export function planFromEvent(evt) {
  const o = evt?.data?.object || {};
  switch (evt?.type) {
    case "checkout.session.completed": {
      if (o.mode !== "subscription") return null;
      const shopId = o.client_reference_id;
      if (!shopId || !UUID.test(shopId)) return { skip: "checkout without a valid shop id (client_reference_id)" };
      const interval = o.amount_total === YEARLY_CENTS ? "year" : o.amount_total === MONTHLY_CENTS ? "month" : null;
      const set = { plan_status: "active", stripe_customer_id: o.customer || null, stripe_subscription_id: o.subscription || null };
      if (interval) set.plan_interval = interval;
      return { find: { shopId }, set, summary: { amount_total: o.amount_total, interval } };
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      const status = evt.type === "customer.subscription.deleted" ? "canceled" : mapSubscriptionStatus(o.status);
      if (!status) return { skip: "subscription status " + o.status };
      const set = { plan_status: status, current_period_end: subPeriodEnd(o) };
      const iv = subInterval(o); if (iv === "month" || iv === "year") set.plan_interval = iv;
      const shopId = o.metadata?.shop_id && UUID.test(o.metadata.shop_id) ? o.metadata.shop_id : null;
      return { find: { subscriptionId: o.id, customerId: o.customer, shopId }, set, summary: { status: o.status } };
    }
    case "invoice.payment_failed": {
      const sub = o.subscription ?? o.parent?.subscription_details?.subscription ?? null;
      if (!sub) return { skip: "invoice without subscription" };
      return { find: { subscriptionId: typeof sub === "string" ? sub : sub.id, customerId: o.customer }, set: { plan_status: "past_due" }, summary: { invoice: o.id } };
    }
    case "invoice.paid": {
      const sub = o.subscription ?? o.parent?.subscription_details?.subscription ?? null;
      if (!sub) return null;
      return { find: { subscriptionId: typeof sub === "string" ? sub : sub.id, customerId: o.customer }, set: { plan_status: "active" }, summary: { invoice: o.id } };
    }
    default:
      return null;
  }
}
