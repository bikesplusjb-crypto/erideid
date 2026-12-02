// eRideID · notify: request building and result reading (plain JS, tested in Node).
// No SDKs: Twilio and Resend are called with their documented REST APIs.

export const ALLOWED_ORIGINS = ["https://erideid.com", "https://www.erideid.com", "https://erideid.onrender.com", "http://localhost:8080"];

export function cors(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Vary": "Origin"
  };
}

// Which channels are switched on (secrets present). Never returns the secrets.
export function configured(env) {
  const sms = !!(env.TWILIO_ACCOUNT_SID && (env.TWILIO_AUTH_TOKEN || (env.TWILIO_API_KEY_SID && env.TWILIO_API_KEY_SECRET)) &&
    (env.TWILIO_MESSAGING_SERVICE_SID || env.TWILIO_FROM));
  const email = !!(env.RESEND_API_KEY && env.EMAIL_FROM);
  return { sms, email };
}

function b64(s) {
  if (typeof btoa === "function") return btoa(s);
  return Buffer.from(s, "utf8").toString("base64");
}

// Twilio: POST /2010-04-01/Accounts/{AccountSid}/Messages.json (form encoded).
export function twilioRequest(env, msg) {
  const user = env.TWILIO_API_KEY_SID || env.TWILIO_ACCOUNT_SID;
  const pass = env.TWILIO_API_KEY_SID ? env.TWILIO_API_KEY_SECRET : env.TWILIO_AUTH_TOKEN;
  const form = new URLSearchParams();
  form.set("To", msg.to_address);
  form.set("Body", msg.body);
  if (env.TWILIO_MESSAGING_SERVICE_SID) form.set("MessagingServiceSid", env.TWILIO_MESSAGING_SERVICE_SID);
  else form.set("From", env.TWILIO_FROM);
  return {
    url: "https://api.twilio.com/2010-04-01/Accounts/" + encodeURIComponent(env.TWILIO_ACCOUNT_SID) + "/Messages.json",
    init: { method: "POST", headers: { "Authorization": "Basic " + b64(user + ":" + pass), "Content-Type": "application/x-www-form-urlencoded" }, body: form.toString() }
  };
}

// Display name like: Bikes Plus via eRideID <notify@erideid.com>
export function fromLine(shopName, emailFrom) {
  const m = String(emailFrom || "").match(/<([^>]+)>/);
  const addr = m ? m[1] : String(emailFrom || "").trim();
  const name = String(shopName || "eRideID").replace(/["<>\r\n\\]/g, "").slice(0, 60).trim() || "eRideID";
  return '"' + name + ' via eRideID" <' + addr + ">";
}

// Resend: POST https://api.resend.com/emails (JSON).
export function resendRequest(env, msg, shop) {
  const payload = { from: fromLine(shop && shop.name, env.EMAIL_FROM), to: [msg.to_address], subject: msg.subject || "Update from your bike shop", text: msg.body };
  if (shop && shop.reply_email) payload.reply_to = shop.reply_email;
  return {
    url: "https://api.resend.com/emails",
    init: { method: "POST", headers: { "Authorization": "Bearer " + env.RESEND_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify(payload) }
  };
}

// Turn a provider response into { ok, id, error } (error text includes provider codes, e.g. "Twilio 21610").
export function readResult(channel, status, json) {
  json = json || {};
  if (channel === "sms") {
    if (status >= 200 && status < 300 && json.sid) return { ok: true, id: json.sid };
    return { ok: false, error: "Twilio " + (json.code || status) + ": " + String(json.message || "send failed").slice(0, 300) };
  }
  if (status >= 200 && status < 300 && json.id) return { ok: true, id: json.id };
  return { ok: false, error: "Resend " + status + ": " + String(json.message || json.name || "send failed").slice(0, 300) };
}

// Plain-English message for the shop when sending fails.
export function friendlyError(err) {
  const e = String(err || "");
  if (/21610/.test(e)) return "This customer replied STOP, so texts to them are blocked. Texting is now turned off for them.";
  if (/21211|21614|not a valid phone/i.test(e)) return "That isn't a mobile number that can receive texts.";
  if (/30034|30032|A2P|10DLC|unregistered/i.test(e)) return "The shop's texting number isn't approved by the phone carriers yet (US registration). Email works meanwhile.";
  if (/^Resend 4(01|03)/.test(e)) return "Email sending isn't set up correctly (check the email key and the sending address).";
  return "The message couldn't be sent. Try again in a minute, or call the customer.";
}
