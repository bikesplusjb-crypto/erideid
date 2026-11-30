// Tests for the Stripe webhook logic: node tests/webhook.test.mjs
import { createHmac } from "node:crypto";
import { verifyStripeSignature, planFromEvent, mapSubscriptionStatus } from "../supabase/functions/stripe-webhook/logic.js";

let failed = 0;
const check = (c, m) => { console.log((c ? "  ok    " : "  FAIL  ") + m); if (!c) failed++; };
const secret = "whsec_test_secret";
const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
const now = 1_800_000_000;
const sign = (t, b, s = secret) => `t=${t},v1=${createHmac("sha256", s).update(`${t}.${b}`).digest("hex")}`;

check(await verifyStripeSignature(body, sign(now, body), secret, 300, now), "a genuine Stripe signature is accepted");
check(!(await verifyStripeSignature(body + " ", sign(now, body), secret, 300, now)), "a changed body is rejected");
check(!(await verifyStripeSignature(body, sign(now, body, "whsec_wrong"), secret, 300, now)), "a signature made with the wrong secret is rejected");
check(!(await verifyStripeSignature(body, sign(now - 600, body), secret, 300, now)), "an old (replayed) signature is rejected");
check(!(await verifyStripeSignature(body, null, secret, 300, now)), "a missing signature is rejected");
check(await verifyStripeSignature(body, `t=${now},v1=deadbeef,${sign(now, body).split(",")[1]}`, secret, 300, now), "works when Stripe sends several signatures");

const shop = "3f1c2b8e-1a2b-4c3d-8e9f-0a1b2c3d4e5f";
let p = planFromEvent({ type: "checkout.session.completed", data: { object: { mode: "subscription", client_reference_id: shop, customer: "cus_1", subscription: "sub_1", amount_total: 3900 } } });
check(p.find.shopId === shop && p.set.plan_status === "active" && p.set.plan_interval === "month" && p.set.stripe_subscription_id === "sub_1", "monthly checkout activates the right shop");
p = planFromEvent({ type: "checkout.session.completed", data: { object: { mode: "subscription", client_reference_id: shop, amount_total: 39000 } } });
check(p.set.plan_interval === "year", "yearly checkout is recorded as yearly");
p = planFromEvent({ type: "checkout.session.completed", data: { object: { mode: "subscription", client_reference_id: "not-a-shop" } } });
check(p.skip, "checkout without a valid shop id is ignored");
p = planFromEvent({ type: "customer.subscription.updated", data: { object: { id: "sub_1", customer: "cus_1", status: "past_due", items: { data: [{ current_period_end: now, price: { recurring: { interval: "year" } } }] } } } });
check(p.set.plan_status === "past_due" && p.set.plan_interval === "year" && p.set.current_period_end === new Date(now * 1000).toISOString() && p.find.subscriptionId === "sub_1", "subscription update maps status, interval and renewal date (new Stripe API shape)");
p = planFromEvent({ type: "customer.subscription.updated", data: { object: { id: "sub_1", status: "active", current_period_end: now, plan: { interval: "month" }, items: { data: [{ plan: { interval: "month" } }] } } } });
check(p.set.plan_status === "active" && p.set.plan_interval === "month", "subscription update works with the older Stripe API shape");
p = planFromEvent({ type: "customer.subscription.deleted", data: { object: { id: "sub_1", status: "canceled" } } });
check(p.set.plan_status === "canceled", "canceled subscription locks the shop");
p = planFromEvent({ type: "invoice.payment_failed", data: { object: { id: "in_1", parent: { subscription_details: { subscription: "sub_1" } } } } });
check(p.set.plan_status === "past_due" && p.find.subscriptionId === "sub_1", "failed payment marks the shop past due");
check(planFromEvent({ type: "customer.created", data: { object: {} } }) === null, "unrelated events are ignored");
check(mapSubscriptionStatus("incomplete") === null && mapSubscriptionStatus("trialing") === "active", "status mapping");
console.log(failed ? `\n${failed} failed` : "\nAll webhook checks passed");
process.exit(failed ? 1 : 0);
