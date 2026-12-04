// eRideID · alerts: email text building (plain JS, tested in Node).

export const ALLOWED_ORIGINS = ["https://erideid.com", "https://www.erideid.com", "https://erideid.onrender.com", "http://localhost:8080"];

export function cors(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return { "Access-Control-Allow-Origin": allow, "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info, x-cron-token", "Access-Control-Allow-Methods": "POST, OPTIONS", "Vary": "Origin" };
}

export function fromLine(name, emailFrom) {
  const m = String(emailFrom || "").match(/<([^>]+)>/);
  const addr = m ? m[1] : String(emailFrom || "").trim();
  const n = String(name || "eRideID").replace(/["<>\r\n\\]/g, "").slice(0, 60).trim() || "eRideID";
  return '"' + n + '" <' + addr + ">";
}

function day(d) {
  const x = new Date(String(d).slice(0, 10) + "T12:00:00Z");
  return x.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function kitOrderEmail(a) {
  const who = a.gift ? (a.rider ? a.rider + " (gift from " + a.buyer + ")" : "a gift from " + a.buyer) : a.buyer;
  const lines = [
    "New Theft Protection kit order for " + a.shop + ".", "",
    "Rider: " + who,
    a.bike ? "Bike: " + a.bike + (a.color ? " · " + a.color : "") : (a.waiting_rider ? "Bike: waiting for the rider to fill in their details (from the link the buyer sends them)" : "Bike: not given"),
    a.bike ? "Serial: " + (a.serial || "not given, ask for a photo") : null,
    a.bike ? "Crash ID: " + (a.crash ? "yes" : "no") : null,
    "Ordered by: " + a.buyer + (a.buyer_email ? " · " + a.buyer_email : "") + (a.buyer_phone ? " · " + a.buyer_phone : ""), "",
    "1. Check it matches a paid order in Square (or Stripe/PayPal).",
    "2. Open eRideID → Kit orders → Create bike + plan.",
    "3. Print all 4 stickers, the wallet card and the install sheet, and mail it.", "",
    "https://erideid.com/app/#/kitorders"
  ].filter(function (l) { return l !== null; });
  return { subject: "📦 New kit order: " + (a.rider || a.buyer) + (a.bike ? " · " + a.bike : ""), text: lines.join("\n") };
}

export function renewalEmail(r) {
  const first = String(r.customer || "").split(" ")[0] || "there";
  const lines = [
    "Hi " + first + ",", "",
    "The Theft Protection plan on your " + r.bike + " ends on " + day(r.ends_on) + ".", "",
    "Renew to keep your stolen-bike reporting, the Theft Protection badge on your sticker page, and Crash ID.",
    r.renew_url ? "Renew online: " + r.renew_url : null,
    r.shop_phone ? (r.renew_url ? "Or call " : "Call ") + r.shop + " at " + r.shop_phone + " to renew." : (r.renew_url ? null : "Stop by " + r.shop + " to renew."), "",
    "Your stickers keep working either way, and the bike stays registered.", "",
    "Thanks for riding protected,", r.shop, "",
    "(Reply to this email if you don't want reminders like this.)"
  ].filter(function (l) { return l !== null; });
  return { subject: "Your bike's Theft Protection ends " + day(r.ends_on), text: lines.join("\n") };
}
