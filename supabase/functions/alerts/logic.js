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

// Crash ID used on the sticker page → email the bike's owner (the parent, for a kid's bike).
export function crashEmail(a) {
  const when = new Date(a.at).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " (Eastern)";
  const map = a.lat != null && a.lng != null ? "https://maps.google.com/?q=" + Number(a.lat).toFixed(6) + "," + Number(a.lng).toFixed(6) : null;
  const first = String(a.owner || "").split(" ")[0] || "there";
  if (a.action === "leave" || a.action === "arrive" || a.action === "ok") {
    const what = { leave: "🚲 Left on the " + a.bike, arrive: "📍 Arrived on the " + a.bike, ok: "👍 Checked in OK" }[a.action];
    const l2 = [what + " · " + when, map ? "Where: " + map + (a.accuracy ? " (accurate to about " + Math.round(a.accuracy) + " m)" : "") : "Location: not shared", "",
      "Sent from the ride check-in on the " + a.bike + ". Sticker " + a.code + " · " + a.shop];
    return { subject: what + " · " + when.replace(" (Eastern)", ""), text: l2.join("\n") };
  }
  const lines = [
    "Hi " + first + ",", "",
    a.action === "location"
      ? "Someone scanned the Crash ID sticker on the " + a.bike + (a.color ? " (" + a.color + ")" : "") + " and shared where they are."
      : "Someone scanned the Crash ID sticker on the " + a.bike + (a.color ? " (" + a.color + ")" : "") + " and tapped the button to call " + (a.contact || "the emergency contact") + ".", "",
    "When: " + when,
    map ? "Where: " + map + (a.accuracy ? " (accurate to about " + Math.round(a.accuracy) + " m)" : "") : null, "",
    "This may mean the rider needs help. Call the rider now." + (a.contact_phone ? " The emergency contact on file is " + (a.contact || "") + " " + a.contact_phone + "." : ""),
    "If it's an emergency, call 911.", "",
    "It can also be a test or someone scanning by mistake. Nothing else is shared with the person who scanned.", "",
    "Sticker " + a.code + " · registered with " + a.shop + (a.shop_phone ? " · " + a.shop_phone : "")
  ].filter(function (l) { return l !== null; });
  return { subject: (a.action === "location" ? "🚑 Crash ID: location shared for " : "🚑 Crash ID used on ") + a.bike, text: lines.join("\n") };
}

// Bike Index search result → the few fields the check page shows.
export function bikeIndexSlim(json) {
  const bikes = (json && Array.isArray(json.bikes)) ? json.bikes : [];
  return bikes.slice(0, 5).map(function (b) {
    return { title: String(b.title || "").slice(0, 120), serial: String(b.serial || "").slice(0, 60), stolen: !!b.stolen,
      status: String(b.status || (b.stolen ? "stolen" : "")).slice(0, 30),
      date_stolen: b.date_stolen ? new Date(b.date_stolen * 1000).toISOString().slice(0, 10) : null,
      location: String(b.stolen_location || "").slice(0, 120), colors: Array.isArray(b.frame_colors) ? b.frame_colors.slice(0, 3).join(", ") : "",
      url: /^https:\/\/bikeindex\.org\//.test(String(b.url || "")) ? b.url : null };
  });
}
