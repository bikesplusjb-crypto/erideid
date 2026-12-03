// eRideID shop app: connection settings (Supabase project: ebikebuy-passport).
// Paste the two values from Supabase: Project Settings > API (or "Connect").
//   SUPABASE_URL:      the Project URL, like https://abcdefghijkl.supabase.co
//   SUPABASE_ANON_KEY: the "anon public" key, or the "publishable" key (sb_publishable_...)
// Both are meant to be public. Your data is protected by the database rules, not by hiding these.
// NEVER paste the service_role key, a "secret" key (sb_secret_...) or the database password here.
window.EBIKEBUY_CONFIG = {
  SUPABASE_URL: "https://yiodudlwihtaogvfrlvh.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_epVX9fJfWW4vfmsOwgpsiw_ghVD9UHo",
  // Stripe Payment Links (public URLs from Stripe → Payment Links). After paying, Stripe should
  // send customers to https://erideid.com/app/#/settings?paid=1
  PAYMENT_LINK_MONTHLY: "https://buy.stripe.com/8x24gBeH0dflbnl6SdgQE01",
  PAYMENT_LINK_YEARLY: "https://buy.stripe.com/8x24gBcyS8Z5ezx7WhgQE00",
  // Stripe customer portal login link (Stripe → Settings → Billing → Customer portal)
  BILLING_PORTAL_URL: "https://billing.stripe.com/p/login/8x24gBcyS8Z5ezx7WhgQE00"
};
