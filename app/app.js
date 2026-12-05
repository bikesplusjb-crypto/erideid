/* ==========================================================
   eRideID shop app (Build 28).
   Talks to Supabase with the public key only; every rule that
   matters is enforced in the database (sql/002_build28.sql).
   ========================================================== */
(function () {
  "use strict";
  var L = window.ShopLogic;
  var cfg = window.EBIKEBUY_CONFIG || {};
  var configured = cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && !/YOUR-/.test(cfg.SUPABASE_URL + cfg.SUPABASE_ANON_KEY);
  // A simple in-page lock instead of the browser's LockManager, which can stall sign-in
  // in some Safari situations. The app runs in one tab, so this is safe.
  var lockChain = Promise.resolve();
  function pageLock(name, timeout, fn) { var run = lockChain.then(function () { return fn(); }); lockChain = run.catch(function () {}); return run; }
  var sb = null;
  try {
    sb = configured && window.supabase ? window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, { auth: { lock: pageLock, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null;
  } catch (e) { if (window.__ebpShowStartError) window.__ebpShowStartError("Couldn't start the sign-in system: " + e.message); }
  function withTimeout(p, ms, label) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error(label + " is taking too long. Check the connection and try again.")); }, ms); })]);
  }

  var S = {
    user: null, memberships: [], shop: null, role: null,
    customers: [], bikes: [], tickets: [], items: [],
    loaded: false, recovery: false, scan: null
  };
  var $root = document.getElementById("root");

  /* ---------------- small helpers ---------------- */
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function byId(list, id) { for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i]; return null; }
  function when(ts) { if (!ts) return ""; var d = new Date(ts); return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) + " " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }); }
  function day(ts) { return ts ? new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : ""; }
  function money(v) { return L.fmt(L.toCents(v)); }
  function qty(v) { var n = Number(v); return Number.isInteger(n) ? String(n) : String(n); }
  var toastTimer;
  function toast(msg, isErr) {
    var t = document.getElementById("toast"); t.textContent = msg; t.className = "toast" + (isErr ? " err" : "");
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.className = "toast hidden"; }, isErr ? 7000 : 3500);
  }
  /* ---------------- error log ----------------
     Crashes and unexpected save failures are sent to client_errors so the software
     owner sees them on the Admin page. Never sends form contents or customer data:
     only the error message, the page (#/route, no query) and the browser. */
  var APP_VERSION = "__APP_VERSION__", reported = 0, lastReport = "";
  function reportError(kind, err) {
    try {
      if (!sb || !S.user || reported >= 10) return;
      var m = String((err && (err.message || err.reason && err.reason.message || err.error_description)) || err || "").slice(0, 480);
      if (!m || m === lastReport) return;
      if (/Failed to fetch|NetworkError|Load failed|JWT expired|READ_ONLY_SHOP|cancelled|AbortError/i.test(m)) return; // connection/sign-in/expected
      lastReport = m; reported++;
      sb.from("client_errors").insert({ shop_id: S.shop ? S.shop.id : null, kind: kind, message: m,
        page: String(location.hash || "#/").split("?")[0].slice(0, 200), app_version: APP_VERSION,
        user_agent: String(navigator.userAgent || "").slice(0, 300) }).then(function () {}, function () {});
    } catch (e) {}
  }
  window.addEventListener("error", function (e) { if (e && e.message) reportError("crash", { message: e.message + (e.filename ? " @" + String(e.lineno) : "") }); });
  window.addEventListener("unhandledrejection", function (e) { reportError("crash", e && e.reason); });
  function friendly(err) {
    var m = (err && (err.message || err.error_description)) || String(err || "Something went wrong.");
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Can't reach the server. Check the internet connection and try again.";
    if (/JWT expired|invalid JWT|not authenticated/i.test(m)) return "Your sign-in expired. Please sign in again.";
    if (/duplicate key.*inventory_items_shop_sku/i.test(m)) return "Another stock item already uses that SKU.";
    if (/duplicate key.*passport_code/i.test(m)) return "Another bike already has that passport code.";
    if (/READ_ONLY_SHOP/.test(m)) return "This shop is read-only right now: its free trial has ended or its subscription isn't active. Go to Settings → Billing to subscribe. You can still view and export everything.";
    if (/row-level security|permission denied/i.test(m)) return "You don't have access to do that in this shop.";
    return m;
  }
  async function run(p) { var r = await p; if (r.error) throw r.error; return r.data; }
  async function fetchAll(table, order) {
    var out = [], from = 0, page = 1000;
    for (;;) {
      var rows = await run(sb.from(table).select("*").eq("shop_id", S.shop.id).order(order || "created_at", { ascending: false }).range(from, from + page - 1));
      out = out.concat(rows); if (rows.length < page) return out; from += page;
    }
  }
  // Only the rows changed since the last refresh (with a 2-minute overlap so a save
  // that was still finishing isn't missed). Merging by id makes the overlap harmless.
  async function fetchChanged(table, since) {
    var out = [], from = 0, page = 1000;
    var after = new Date(new Date(since).getTime() - 120000).toISOString();
    for (;;) {
      var rows = await run(sb.from(table).select("*").eq("shop_id", S.shop.id).gt("updated_at", after).order("updated_at", { ascending: true }).range(from, from + page - 1));
      out = out.concat(rows); if (rows.length < page) return out; from += page;
    }
  }
  function mergeRows(list, changed, order) {
    if (!changed.length) return list;
    var byId = {}; list.forEach(function (x) { byId[x.id] = x; });
    changed.forEach(function (x) { byId[x.id] = x; });
    var all = Object.keys(byId).map(function (k) { return byId[k]; });
    return all.sort(order === "ticket_number" ? function (a, b) { return b.ticket_number - a.ticket_number; } : function (a, b) { return a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0; });
  }
  function newest(list) { return list.reduce(function (m, x) { return x.updated_at && x.updated_at > m ? x.updated_at : m; }, "1970-01-01T00:00:00Z"); }
  async function rpc(name, args) { return run(sb.rpc(name, args || {})); }
  function val(form, name) { var el = form.elements[name]; if (!el) return ""; return el.type === "checkbox" ? el.checked : String(el.value).trim(); }
  function download(name, text) {
    var blob = new Blob([text], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function stamp() { return new Date().toISOString().slice(0, 10); }
  function custName(id) { var c = byId(S.customers, id); return c ? c.name : "—"; }
  function bikeName(b) { if (!b) return "—"; return b.name || [b.brand, b.model].filter(Boolean).join(" ") || "Bike"; }
  function bikeById(id) { return byId(S.bikes, id); }
  function theftOf(bikeId) { return (S.thefts || []).filter(function (x) { return x.bike_id === bikeId; })[0] || null; }
  // ---- Theft Protection plans ----
  function today() { var d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function dayLabel(iso) { if (!iso) return ""; var d = new Date(iso + "T12:00:00"); return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); }
  function daysUntil(iso) { return Math.round((new Date(iso + "T12:00:00") - new Date(today() + "T12:00:00")) / 86400000); }
  function plansOf(bikeId) { return (S.plans || []).filter(function (p) { return p.bike_id === bikeId; }); }
  function activePlan(bikeId) { var t = today(); return plansOf(bikeId).filter(function (p) { return p.starts_on <= t && p.ends_on >= t; })[0] || null; }
  function protectedPill(b) { return b && activePlan(b.id) ? ' <span class="pill protected" title="Theft Protection active">🛡 Protected</span>' : ""; }
  function money(n) { return "$" + Number(n || 0).toFixed(2); }
  function stolenPill(b) { return b && theftOf(b.id) ? ' <span class="pill stolen">STOLEN</span>' : ""; }
  var PASSPORT_URL = "https://erideid.com/p/?c=";
  // Short QR: HTTPS://ERIDEID.COM/P/EBP-… in capitals packs into a 25×25 QR (vs 29×29), so each square prints bigger.
  // Off until erideid.com answers at /P/ (Render rewrite /P/* → /p/index.html). Old stickers keep working either way.
  var SHORT_QR = false;
  function passportQR(code, cell, margin) {
    if (!window.qrcode) return "";
    var qr = window.qrcode(0, "M"), c = String(code || "").toUpperCase();
    if (SHORT_QR && /^EBP-[0-9A-F]{10}$/.test(c)) qr.addData("HTTPS://ERIDEID.COM/P/" + c, "Alphanumeric"); else qr.addData(PASSPORT_URL + encodeURIComponent(code));
    qr.make(); return qr.createSvgTag({ cellSize: cell || 5, margin: margin == null ? 1 : margin, scalable: true });
  }
  function statusPill(s) { return '<span class="pill s-' + esc(s) + '">' + esc(L.statusLabel(s)) + "</span>"; }
  function estPill(s) { return '<span class="pill e-' + esc(s) + '">' + esc(L.ESTIMATE_STATUS[s] || s) + "</span>"; }
  function flags(t) { return (t.safety_flag ? ' <span class="safety" title="Safety concern">SAFETY</span>' : "") + (t.priority === "rush" ? ' <span class="rush">RUSH</span>' : ""); }

  /* ---------------- routing ---------------- */
  function route() {
    var h = (location.hash || "#/dashboard").replace(/^#\/?/, "").split("?");
    var parts = h[0].split("/"); var q = {};
    (h[1] || "").split("&").forEach(function (kv) { if (!kv) return; var p = kv.split("="); q[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || ""); });
    return { name: parts[0] || "dashboard", id: parts[1] || null, q: q, parts: parts };
  }
  function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
  window.addEventListener("hashchange", function () { render(); });

  /* ---------------- boot & auth ---------------- */
  async function boot() {
    if (!sb) return renderSetup();
    sb.auth.onAuthStateChange(function (event, session) {
      if (event === "PASSWORD_RECOVERY") { S.recovery = true; S.user = session && session.user; render(); return; }
      if (event === "SIGNED_OUT") { S.user = null; S.shop = null; S.loaded = false; render(); }
    });
    var s;
    try { s = await withTimeout(sb.auth.getSession(), 8000, "Signing in"); }
    catch (e) { s = { data: { session: null } }; try { Object.keys(localStorage).forEach(function (k) { if (/^sb-/.test(k)) localStorage.removeItem(k); }); } catch (x) {} }
    S.user = s.data.session ? s.data.session.user : null;
    if (S.user) { try { await withTimeout(loadMemberships(), 20000, "Loading your shops"); } catch (e) { window.__ebpStarted = true; $root.innerHTML = '<div class="auth"><div class="card banner err">' + esc(friendly(e)) + ' <button class="btn" onclick="location.reload()">Try again</button></div></div>'; return; } }
    render();
  }

  async function loadMemberships() {
    var rows = await run(sb.from("shop_members").select("shop_id,role").eq("user_id", S.user.id));
    var shops = rows.length ? await run(sb.from("shops").select("*").in("id", rows.map(function (r) { return r.shop_id; }))) : [];
    S.memberships = rows.map(function (r) { return { role: r.role, shop: byId(shops, r.shop_id) }; }).filter(function (m) { return m.shop; });
    var saved = null; try { saved = localStorage.getItem("ebp.shop"); } catch (e) {}
    var pick = S.memberships.filter(function (m) { return m.shop.id === saved; })[0]
      || S.memberships.filter(function (m) { return !m.shop.is_demo; })[0] || S.memberships[0];
    if (pick) await useShop(pick.shop.id); else { S.shop = null; S.loaded = false; }
  }

  async function useShop(id) {
    var m = S.memberships.filter(function (x) { return x.shop.id === id; })[0];
    if (!m) return;
    S.shop = m.shop; S.role = m.role; S.loaded = false;
    try { localStorage.setItem("ebp.shop", id); } catch (e) {}
    await reload();
  }

  // Full load the first time, after switching shops and every 10 minutes; otherwise
  // only what changed. (Rows in these four tables are archived, never deleted.)
  var lastFull = 0, fullShop = null;
  async function reload(full) {
    var tables = [["customers", "customers"], ["bikes", "bikes"], ["repair_tickets", "tickets", "ticket_number"], ["inventory_items", "items"]];
    if (full || !S.loaded || fullShop !== S.shop.id || Date.now() - lastFull > 600000) {
      var r = await Promise.all(tables.map(function (t) { return fetchAll(t[0], t[2]); }));
      tables.forEach(function (t, i) { S[t[1]] = r[i]; });
      lastFull = Date.now(); fullShop = S.shop.id;
    } else {
      var ch = await Promise.all(tables.map(function (t) { return fetchChanged(t[0], newest(S[t[1]] || [])); }));
      tables.forEach(function (t, i) { S[t[1]] = mergeRows(S[t[1]] || [], ch[i], t[2]); });
    }
    var shop = await run(sb.from("shops").select("*").eq("id", S.shop.id));
    if (shop[0]) S.shop = shop[0];
    try {
      var tr = await Promise.all([
        run(sb.from("bike_theft_reports").select("*").eq("shop_id", S.shop.id).is("recovered_at", null)),
        run(sb.from("bike_tips").select("*").eq("shop_id", S.shop.id).order("created_at", { ascending: false }).limit(200))]);
      S.thefts = tr[0]; S.tips = tr[1];
    } catch (e) { S.thefts = S.thefts || []; S.tips = S.tips || []; }
    try {
      S.plans = (await run(sb.from("bike_protection_plans").select("*").eq("shop_id", S.shop.id).is("cancelled_at", null).order("ends_on", { ascending: false })))
        .map(function (p) { p.starts_on = String(p.starts_on).slice(0, 10); p.ends_on = String(p.ends_on).slice(0, 10); return p; });
    }
    catch (e) { S.plans = S.plans || []; }
    try { S.kitOrders = await run(sb.from("kit_orders").select("*").eq("shop_id", S.shop.id).order("created_at", { ascending: false }).limit(300)); }
    catch (e) { S.kitOrders = S.kitOrders || []; }
    try { S.kitCodes = await run(sb.from("kit_codes").select("code,batch,created_at,claimed_at,kit_order_id,bike_id").eq("shop_id", S.shop.id).order("created_at", { ascending: false }).limit(2000)); }
    catch (e) { S.kitCodes = S.kitCodes || []; }
    try { var b = await rpc("shop_billing", { p_shop: S.shop.id }); S.billing = (b && b[0]) || null; } catch (e) { S.billing = null; }
    if (lastFull === 0 || Date.now() - lastFull < 5000) { try { S.isAdmin = !!(await rpc("is_platform_admin")); } catch (e) { S.isAdmin = false; } }
    S.loaded = true;
  }

  function renderSetup() {
    window.__ebpStarted = true;
    $root.innerHTML = '<div class="auth"><div class="card"><h1>Setup needed</h1><p>Add your Supabase Project URL and publishable (anon) key to <code>app/config.js</code>, then reload. See <code>README.md</code>.</p>' +
      '<p class="muted small">Never put a service_role or secret key in that file.</p></div></div>';
  }

  function renderAuth() {
    $root.innerHTML = '<div class="auth"><div class="brand" style="color:#000;justify-content:center"><span class="dot">e</span><span><b>eRideID</b><small style="color:#666">SHOP</small></span></div>' +
      '<div class="card"><h1 style="margin-bottom:6px">Sign in</h1><p class="muted small">Staff accounts only. Shop records are private to your shop. <a href="../">What is eRideID?</a></p>' +
      '<form data-form="signin" autocomplete="on"><label for="au-email">Email</label><input id="au-email" name="email" type="email" autocomplete="email" required>' +
      '<label for="au-pass">Password</label><input id="au-pass" name="password" type="password" autocomplete="current-password" minlength="8" required>' +
      '<button class="btn lime" type="submit">Sign in</button> <button class="btn ghost" type="button" data-action="signup">Create account</button> ' +
      '<button class="btn ghost small" type="button" data-action="reset">Forgot password</button></form><p id="authmsg" class="small" role="status"></p></div></div>';
  }

  function renderRecovery() {
    $root.innerHTML = '<div class="auth"><div class="card"><h1>Set a new password</h1>' +
      '<form data-form="newpass"><label for="np">New password (8+ characters)</label><input id="np" name="password" type="password" minlength="8" autocomplete="new-password" required>' +
      '<button class="btn lime" type="submit">Save password</button></form></div></div>';
  }

  function renderNoShop() {
    $root.innerHTML = '<div class="auth" style="max-width:560px"><div class="card"><div class="row"><h1>Welcome</h1><button class="btn ghost small" data-action="signout">Sign out</button></div>' +
      '<p class="muted">Signed in as ' + esc(S.user.email) + "</p>" +
      '<h3>Create your shop</h3><form data-form="createshop"><label for="sn">Shop name</label><input id="sn" name="name" maxlength="120" placeholder="Bikes Plus" required><button class="btn lime" type="submit">Create shop</button></form>' +
      '<h3>Or join a shop</h3><p class="small muted">Ask the shop owner for the 12-character join code in their Settings.</p>' +
      '<form data-form="joinshop"><label for="jc">Join code</label><input id="jc" name="code" maxlength="12" autocomplete="off" required><button class="btn" type="submit">Join shop</button></form>' +
      '<h3>Just looking?</h3><p class="small muted">A practice shop with made-up customers, separate from any real shop.</p><button class="btn ghost" data-action="demo">Open a demo shop</button></div></div>';
  }

  /* ---------------- shell ---------------- */
  var NAV = [["dashboard", "Dashboard"], ["queue", "Repair queue"], ["customers", "Customers"], ["bikes", "Bikes"], ["kitorders", "Kit orders"], ["inventory", "Inventory"], ["library", "Tech library"], ["settings", "Settings"]];
  function newKitCount() { return (S.kitOrders || []).filter(function (o) { return o.status === "new"; }).length; }
  function shell(active, body) {
    var section = { ticket: "queue", customer: "customers", bike: "bikes", item: "inventory", newticket: "queue", label: "bikes", certificate: "bikes", card: "bikes", install: "bikes", kitprint: "kitorders" }[active] || active;
    var r = route();
    var searchVal = r.name === "queue" ? (r.q.q || "") : "";
    return '<div class="app"><aside class="side"><a class="brand" href="#/dashboard"><span class="dot">e</span><span><b>eRideID</b><small>SHOP</small></span></a>' +
      '<nav aria-label="Main">' + NAV.concat(S.isAdmin ? [["admin", "Admin"]] : []).map(function (n) { var c = n[0] === "kitorders" ? newKitCount() : 0; return '<a href="#/' + n[0] + '"' + (section === n[0] ? ' aria-current="page"' : "") + ">" + n[1] + (c ? ' <span class="navbadge">' + c + "</span>" : "") + "</a>"; }).join("") + "</nav>" +
      '<div class="shopname">' + esc(S.shop.name) + "<br>" + esc(L.ROLES[S.role] || S.role) + "</div></aside>" +
      '<div><div class="top no-print"><form data-form="search" class="search" role="search"><label class="hidden" for="q">Search tickets</label>' +
      '<input id="q" name="q" type="search" placeholder="Search ticket #, customer, phone, bike, serial…  (press /)" value="' + esc(searchVal) + '"></form>' +
      '<button class="btn lime camscan" type="button" data-action="camera" aria-label="Scan a QR code with the camera">📷 Scan</button>' +
      '<label class="hidden" for="scan">Scan</label><input id="scan" class="scan" placeholder="▣ Scan a label (or just scan anywhere)" autocomplete="off" spellcheck="false" aria-describedby="scanhelp">' +
      '<span id="scanhelp" class="hidden">Click here, then scan a bike passport QR code, a ticket number or a serial number.</span></div>' +
      '<main class="content" id="main">' +
      billingBanner() +
      scanResult() + body + "</main></div></div>";
  }

  function scanResult() {
    var r = S.scan; if (!r) return "";
    if (r.kind === "none") return '<div class="banner err scanresult" role="alert"><b>Scan not recognised.</b> ' + esc(r.message) + ' <button class="btn ghost small" data-action="clearscan">Dismiss</button></div>';
    if (r.kind === "ticket") {
      var t = r.ticket;
      return '<div class="banner pilot scanresult" role="status"><b>Ticket #' + t.ticket_number + "</b> · " + esc(bikeName(bikeById(t.bike_id))) + " · " + statusPill(t.status) +
        ' <a class="btn small" href="#/ticket/' + t.id + '">Open ticket</a> <button class="btn ghost small" data-action="clearscan">Dismiss</button></div>';
    }
    if (r.kind === "network") {
      var n = r.hit;
      return '<div class="banner err scanresult stolenscan" role="alert"><b>⚠ REPORTED STOLEN.</b> ' + esc(n.vehicle) + (n.color ? ", " + esc(n.color) : "") +
        " was reported stolen on " + esc(when(n.reported_at)) + " by " + esc(n.reporting_shop) + (n.reporting_shop_phone ? " · " + esc(n.reporting_shop_phone) : "") +
        (n.police_report ? " · police report " + esc(n.police_report) : "") + ". <b>Don't hand it back or buy it.</b> Keep the person talking only if it's safe, and call that shop or the police non-emergency line." +
        ' <button class="btn ghost small" data-action="clearscan">Dismiss</button></div>';
    }
    var b = r.bike;
    var open = S.tickets.filter(function (t) { return t.bike_id === b.id && L.isOpen(t.status); });
    if (theftOf(b.id)) return '<div class="banner err scanresult stolenscan" role="alert"><b>⚠ ' + esc(bikeName(b)) + " is reported stolen</b> (your shop's report). Owner on file: " + esc(custName(b.customer_id)) +
      '. Call the owner before releasing it. <a class="btn small" href="#/bike/' + b.id + '">Open bike</a> <button class="btn ghost small" data-action="clearscan">Dismiss</button></div>';
    return '<div class="banner pilot scanresult" role="status"><b>' + esc(bikeName(b)) + "</b> <span class=\"mono small\">" + esc(b.passport_code) + "</span> · owner on file: " + esc(custName(b.customer_id)) +
      (open.length ? " · open ticket " + open.map(function (t) { return '<a href="#/ticket/' + t.id + '">#' + t.ticket_number + "</a>"; }).join(", ") : " · no open ticket") +
      ' <a class="btn small" href="#/bike/' + b.id + '">Open bike</a> <a class="btn lime small" href="#/newticket?bike=' + b.id + '">New ticket</a> <button class="btn ghost small" data-action="clearscan">Dismiss</button></div>';
  }

  /* ---------------- views ---------------- */
  function vDashboard() {
    var open = S.tickets.filter(function (t) { return L.isOpen(t.status) && !t.archived_at; });
    var counts = {}; open.forEach(function (t) { counts[t.status] = (counts[t.status] || 0) + 1; });
    var safety = open.filter(function (t) { return t.safety_flag; }).length;
    var low = S.items.filter(L.isLowStock);
    var recent = S.tickets.slice().sort(function (a, b) { return a.updated_at < b.updated_at ? 1 : -1; }).slice(0, 8);
    return '<div class="row" style="margin-bottom:12px"><h1>Dashboard</h1><span><button class="btn" type="button" data-action="camera">📷 Scan a bike</button><a class="btn lime" href="#/newticket">+ New ticket</a></span></div>' +
      theftAlerts() + kitOrdersAlert() + protectionDash() +
      '<div class="stats"><a class="stat" href="#/queue"><span class="muted small">Open tickets</span><b>' + open.length + "</b></a>" +
      '<a class="stat' + (safety ? " alert" : "") + '" href="#/queue?safety=1"><span class="muted small">Safety flagged</span><b>' + safety + "</b></a>" +
      L.OPEN.map(function (s) { return '<a class="stat" href="#/queue?status=' + s + '"><span class="muted small">' + esc(L.statusLabel(s)) + "</span><b>" + (counts[s] || 0) + "</b></a>"; }).join("") + "</div>" +
      '<div class="stats"><a class="stat" href="#/customers"><span class="muted small">Customers</span><b>' + S.customers.filter(function (c) { return !c.archived_at; }).length + '</b></a>' +
      '<a class="stat" href="#/bikes"><span class="muted small">Bikes</span><b>' + S.bikes.filter(function (x) { return !x.archived_at; }).length + '</b></a>' +
      '<a class="stat" href="#/inventory"><span class="muted small">Stock items</span><b>' + S.items.filter(function (x) { return !x.archived_at; }).length + '</b></a>' +
      '<a class="stat" href="#/queue?status=completed"><span class="muted small">Completed tickets</span><b>' + S.tickets.filter(function (t) { return t.status === "completed"; }).length + "</b></a>" +
      (function () { var n = newKitCount(), t = today(), prot = (S.plans || []).filter(function (p) { return p.starts_on <= t && p.ends_on >= t; }).length;
        return '<a class="stat' + (n ? " alert" : "") + '" href="#/kitorders"><span class="muted small">📦 New kit orders</span><b>' + n + "</b></a>" +
          '<a class="stat" href="#/bikes"><span class="muted small">🛡 Protected bikes</span><b>' + prot + "</b></a>"; })() + "</div>" +
      '<div class="grid2"><div class="card"><h2>Recently updated tickets</h2>' + ticketTable(recent) + '</div><div class="card"><h2>Recently added</h2>' + recentAdded() + "</div></div>" +
      '<div class="grid2"><div class="card"><h2>Low stock</h2>' +
      (low.length ? "<table><tr><th>Item</th><th class=num>On hand</th><th class=num>Reorder at</th></tr>" + low.map(function (i) {
        return '<tr class="click" data-href="#/item/' + i.id + '"><td>' + esc(i.name) + '</td><td class="num low">' + qty(i.qty_on_hand) + '</td><td class="num">' + qty(i.low_stock_threshold) + "</td></tr>";
      }).join("") + "</table>" : '<div class="empty">Nothing is low.</div>') + '</div><div class="card"><h2>Updated</h2><p class="muted small">This page refreshes itself every 30 seconds and when you come back to it, so changes made on another phone or computer show up here. Last refreshed ' +
      new Date().toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" }) + '.</p><button class="btn ghost small" data-action="refreshnow">Refresh now</button></div></div>';
  }
  function kitOrdersAlert() {
    var n = newKitCount(); if (!n) return "";
    return '<a class="card kitalert" href="#/kitorders"><b>📦 ' + n + " new kit order" + (n > 1 ? "s" : "") + "</b> · registered online and ready to set up and print <span>Open →</span></a>";
  }
  // Pre-printed kits: sticker sets printed ahead of time, each with its own passport code. Sold anywhere; the buyer scans to activate.
  function preprintedCard() {
    var codes = S.kitCodes || [], batches = {};
    codes.forEach(function (k) { var b = batches[k.batch] || (batches[k.batch] = { n: k.batch, at: k.created_at, total: 0, unused: 0, waiting: 0, done: 0 }); b.total++; if (!k.claimed_at) b.unused++; else if (k.bike_id) b.done++; else b.waiting++; });
    var list = Object.keys(batches).map(function (k) { return batches[k]; }).sort(function (a, b) { return b.n - a.n; });
    return '<div class="card"><h2>🏷 Pre-printed kits</h2><p class="small muted">Print sticker sets ahead of time and sell them anywhere: at your counter, events, other stores, fleets. Each set has its own code. The buyer sticks them on, scans the big sticker, taps <b>Activate my kit</b> and fills in their bike and Crash ID. It shows up in <b>New</b> marked "pre-printed kit · already paid". Tap <b>Create bike + plan</b> and the stickers already on the bike start working.</p>' +
      '<div class="row" style="justify-content:flex-start;align-items:flex-end;flex-wrap:wrap"><div style="width:160px"><label for="kc-n">How many kits?</label><select id="kc-n"><option>5</option><option selected>10</option><option>25</option><option>50</option><option>100</option></select></div><button class="btn lime" data-action="kitmake">Make kit codes</button></div>' +
      '<p class="small muted">Tip: try 5 first and do a test print. Codes you never sell cost nothing.</p></div>' +
      (list.length ? '<div class="card"><h2>Your batches</h2><div class="tablewrap"><table><thead><tr><th>Batch</th><th>Made</th><th class=num>Kits</th><th class=num>Unused</th><th class=num>Activated</th><th class=num>Set up</th><th></th></tr></thead><tbody>' +
        list.map(function (b) { return "<tr><td>#" + b.n + "</td><td>" + esc(when(b.at)) + '</td><td class="num">' + b.total + '</td><td class="num">' + b.unused + '</td><td class="num">' + b.waiting + '</td><td class="num">' + b.done + '</td><td><a class="btn small" href="#/kitprint/' + b.n + '">Print</a></td></tr>'; }).join("") +
        "</tbody></table></div></div>" : '<div class="card empty">No pre-printed kits yet.</div>');
  }
  function vKitPrint(batch, q) {
    var codes = (S.kitCodes || []).filter(function (k) { return String(k.batch) === String(batch); }).sort(function (a, b) { return a.code < b.code ? -1 : 1; });
    if (!codes.length) return notFound();
    var unusedOnly = q.all !== "1", list = unusedOnly ? codes.filter(function (k) { return !k.claimed_at; }) : codes;
    var printer = q.printer || (function () { try { return localStorage.getItem("ebp.labelPrinter"); } catch (e) { return null; } })() || "zebra";
    if (printer !== "sheet" && printer !== "ship" && printer !== "round") printer = "zebra";
    var link = function (p, all) { return "#/kitprint/" + batch + "?printer=" + p + (all ? "&all=1" : ""); };
    var ptab = function (p, txt) { return '<a class="btn' + (printer === p ? "" : " ghost") + ' small" href="' + link(p, !unusedOnly) + '">' + txt + "</a>"; };
    var qrOf = function (code) { return passportQR(code, 5, 1); };
    var shop = esc(S.shop.name), z = printer === "zebra" || printer === "ship", phone = esc(S.shop.contact_phone || "");
    // Fill-in wallet sticker: owner writes their name and serial by pen. Goes on the back of a business card.
    var wallet = function (svg, c) {
      return '<div class="zwrap"><div class="zl zw zfill"><div class="q">' + svg + '</div><div class="t"><div class="zr">THEFT PROTECTION</div>' +
        '<div class="zs">Name <span class="ln"></span></div><div class="zs">Serial <span class="ln"></span></div>' +
        '<div class="zs zst">Stolen? Call ' + shop + (phone ? " " + phone : "") + "</div><div class=\"zc\">" + c + "</div></div></div></div>";
    };
    var set = function (k) {
      var svg = qrOf(k.code) || '<p class="banner err">QR library did not load.</p>', c = esc(k.code), h;
      if (printer === "round") return roundLabel("activate", svg, c) + roundLabel("mini", svg, c) + roundLabel("helmet", svg, c);
      if (z) {
        h = '<div class="zwrap"><div class="zl"><div class="q">' + svg + '</div><div class="t"><div class="zb">eRideID</div><div class="zr">SCAN TO ACTIVATE</div><div class="zs">Theft Protection + Crash ID</div><div class="zc">' + c + '</div><div class="zs zshop">' + shop + "</div></div></div></div>" +
          '<div class="zwrap"><div class="zl mini"><div class="q">' + svg + '</div><div class="zc">' + c + "</div></div></div>" +
          '<div class="zwrap"><div class="zl"><div class="q">' + svg + '</div><div class="t"><div class="zh">IN A<br>CRASH?</div><div class="zh2">SCAN ME</div><div class="zs">Emergency contact</div><div class="zc">' + c + "</div></div></div></div>" + wallet(svg, c);
        return printer === "ship" ? '<div class="lblset ship">' + h + "</div>" : h;
      }
      return '<div class="kitset"><div class="label"><div class="lbrand">eRideID · SCAN TO ACTIVATE</div><div style="width:1.6in;margin:0 auto">' + svg + '</div><div class="code">' + c + '</div><div class="small">Theft Protection + Crash ID</div><div class="small">' + shop + "</div></div>" +
        '<div class="label mini"><div class="qr">' + svg + '</div><div class="code">' + c + "</div></div>" +
        '<div class="label helmet"><div class="hl-top">IN A CRASH?<br>SCAN ME</div><div style="width:1.1in;margin:0 auto">' + svg + '</div><div class="code">' + c + "</div></div>" + wallet(svg, c) + "</div>";
    };
    setLabelPage(printer === "zebra" ? "@page{size:2in 1.25in;margin:0}" : printer === "ship" ? "@page{size:4in 6in;margin:0}" : printer === "round" ? "@page{size:2in 2in;margin:0}" : "");
    var tips = printer === "round" ? "3 round stickers per kit on <b>2″ round die-cut labels</b> (activate, hidden, helmet). Paper size <b>2 × 2 in</b>, margins <b>None</b>, scale <b>100%</b>. Print the wallet stickers from the 2″ × 1.25″ tab." : printer === "ship" ? "One 4″ × 6″ label per kit with all 4 stickers. Paper size <b>4 × 6 in</b>, margins <b>None</b>, scale <b>100%</b>." : printer === "zebra" ? "4 labels per kit (main, hidden mini, helmet, fill-in wallet sticker), kit after kit. Paper size <b>2 × 1.25 in</b>, margins <b>None</b>, scale <b>100%</b>." : "One row per kit on sticker paper. Cut them apart.";
    return '<div class="row no-print" style="margin-bottom:12px"><h1>Print kit batch #' + esc(batch) + '</h1><span><button class="btn lime" data-action="print">Print ' + list.length + " kit" + (list.length === 1 ? "" : "s") + '</button><a class="btn ghost" href="#/kitorders?tab=preprinted">Back</a></span></div>' +
      '<div class="row no-print" style="justify-content:flex-start;margin-bottom:6px"><span class="small muted">Printer:</span>' + ptab("zebra", "Label printer (2″ × 1.25″)") + ptab("ship", "Shipping-label printer (4″ × 6″)") + ptab("round", "Round labels (2″)") + ptab("sheet", "Regular printer") + "</div>" +
      '<p class="no-print small muted">' + tips + " Put each kit's stickers in a bag with a blank business card and a note: <b>“Scan the big sticker to activate.”</b> The wallet sticker has blank lines: the owner writes their name and serial in pen and sticks it on the business card. (After you tap Create you can also print a filled-in one.) " +
      (unusedOnly ? (codes.length > list.length ? 'Showing the ' + list.length + ' unused kits. <a href="' + link(printer, true) + '">Show all ' + codes.length + "</a>." : "") : '<a href="' + link(printer, false) + '">Unused only</a>.') + "</p>" +
      (list.length ? list.map(set).join("") : '<div class="card empty">Every kit in this batch has been activated.</div>');
  }
  function vKitOrders(q) {
    var all = S.kitOrders || [], tab = q.tab || "new";
    var lists = { new: all.filter(function (o) { return o.status === "new"; }), waiting: all.filter(function (o) { return o.status === "waiting_rider"; }),
      done: all.filter(function (o) { return o.status === "done"; }), dismissed: all.filter(function (o) { return o.status === "dismissed"; }) };
    lists.preprinted = (S.kitCodes || []).filter(function (k) { return !k.claimed_at; });
    var tabs = [["new", "New"], ["waiting", "Waiting for rider"], ["done", "Set up"], ["dismissed", "Dismissed"], ["preprinted", "Pre-printed kits"]].map(function (t) {
      return '<a class="btn' + (tab === t[0] ? "" : " ghost") + ' small" href="#/kitorders?tab=' + t[0] + '">' + t[1] + (t[0] === "preprinted" ? " (" + lists[t[0]].length + " unused)" : " (" + lists[t[0]].length + ")") + "</a>"; }).join("");
    var link = S.shop.kit_slug ? "https://erideid.com/register/?s=" + S.shop.kit_slug : "";
    var row = function (k, v) { return v ? "<tr><th>" + k + "</th><td>" + v + "</td></tr>" : ""; };
    var card = function (o) {
      var bike = [o.brand, o.model].filter(Boolean).join(" ");
      var vt = { ebike: "E-bike", escooter: "E-scooter", other: "Bike" }[o.vehicle_type] || "Bike";
      var actions = o.status === "new" ? '<button class="btn lime" data-action="kitcreate" data-id="' + o.id + '">Create bike + plan</button><button class="btn ghost small" data-action="kitdismiss" data-id="' + o.id + '">Dismiss</button>'
        : o.status === "waiting_rider" ? '<span class="small muted">Waiting for the rider to add their bike details from the private link.</span> <button class="btn ghost small" data-action="kitdismiss" data-id="' + o.id + '">Dismiss</button>'
        : o.status === "done" && o.bike_id ? '<a class="btn lime" href="#/label/' + o.bike_id + '">Print stickers &amp; wallet card</a>' + (function () { var pl = activePlan(o.bike_id); return pl ? '<a class="btn ghost" href="#/install/' + pl.id + '">Install sheet</a><a class="btn ghost" href="#/certificate/' + pl.id + '">Certificate</a>' : ""; })() + '<a class="btn ghost" href="#/bike/' + o.bike_id + '">Bike</a>'
        : o.status === "dismissed" ? '<button class="btn ghost small" data-action="kitrestore" data-id="' + o.id + '">Restore</button>' : "";
      return '<div class="card kitorder' + (o.status === "new" ? " new" : "") + '"><div class="row"><h2>' + esc(o.rider_name || o.buyer_name) + (o.kit_code ? ' <span class="pill">🏷 pre-printed kit · <span class="mono">' + esc(o.kit_code) + "</span> · already paid</span>" : "") + (o.is_gift ? ' <span class="pill">🎁 gift from ' + esc(o.buyer_name) + "</span>" : "") +
        '</h2><span class="small muted">' + esc(when(o.created_at)) + "</span></div>" +
        '<div class="grid2"><table class="kv2">' + row("Bike", bike ? esc(vt + " · " + bike) + (o.color ? " · " + esc(o.color) : "") : '<span class="muted">not given yet</span>') +
        row("Serial", o.serial_number ? '<span class="mono">' + esc(o.serial_number) + "</span>" : (o.status === "waiting_rider" ? "" : '<span class="muted">not given: ask for a photo</span>')) +
        row("Crash ID", o.crash_contact_name ? esc(o.crash_contact_name) + (o.crash_contact_relation ? " (" + esc(o.crash_contact_relation) + ")" : "") + " · " + esc(o.crash_contact_phone) + (o.crash_note ? '<br><span class="small">Note: ' + esc(o.crash_note) + "</span>" : "") : "") +
        row("Note", o.note ? esc(o.note) : "") + "</table>" +
        '<table class="kv2">' + row("Rider", esc(o.rider_name || "") + (o.rider_phone ? " · " + esc(o.rider_phone) : "") + (o.rider_email ? "<br>" + esc(o.rider_email) : "")) +
        row(o.is_gift ? "Bought by" : "Order name", esc(o.buyer_name) + (o.buyer_email ? "<br>" + esc(o.buyer_email) : "") + (o.buyer_phone ? "<br>" + esc(o.buyer_phone) : "")) + "</table></div>" +
        '<div class="row" style="justify-content:flex-start;flex-wrap:wrap;margin-top:8px">' + actions + "</div></div>";
    };
    if (tab === "preprinted") return '<div class="row" style="margin-bottom:12px"><h1>Kit orders</h1><span><button class="btn ghost" data-action="refreshnow">Refresh</button></span></div>' +
      '<div class="row" style="justify-content:flex-start;flex-wrap:wrap;margin-bottom:10px">' + tabs + "</div>" + preprintedCard();
    var list = lists[tab] || lists.new;
    return '<div class="row" style="margin-bottom:12px"><h1>Kit orders</h1><span><button class="btn ghost" data-action="refreshnow">Refresh</button></span></div>' +
      '<p class="small muted">After paying online, buyers fill in their bike and Crash ID details on your registration page, and they land here. Check the name or email matches a paid order in Square (or Stripe/PayPal), then tap <b>Create bike + plan</b> and print.' +
      (link ? ' Registration page: <a href="' + esc(link) + '" target="_blank" rel="noopener">' + esc(link.replace("https://", "")) + "</a>" : ' Turn on your kit page in <a href="#/settings">Settings → Sell kits online</a> first.') + "</p>" +
      '<div class="row" style="justify-content:flex-start;flex-wrap:wrap;margin-bottom:10px">' + tabs + "</div>" +
      (list.length ? list.map(card).join("") : '<div class="card empty">' + ({ new: "No new kit orders.", waiting: "No gifts waiting for the rider.", done: "None set up yet.", dismissed: "Nothing dismissed." }[tab] || "") + "</div>");
  }
  function protectionDash() {
    var t = today(), act = (S.plans || []).filter(function (p) { return p.starts_on <= t && p.ends_on >= t; });
    if (!act.length) return "";
    var soon = act.filter(function (p) { var d = daysUntil(p.ends_on); return d <= 45 && !(S.plans || []).some(function (q) { return q.bike_id === p.bike_id && q.starts_on > t; }); })
      .sort(function (a, b) { return a.ends_on < b.ends_on ? -1 : 1; });
    var yr = new Date().getFullYear() + "", sold = (S.plans || []).filter(function (p) { return (p.created_at || "").slice(0, 4) === yr; });
    var rev = sold.reduce(function (n, p) { return n + Number(p.price || 0); }, 0);
    return '<div class="card protect"><h2>🛡 Theft Protection</h2><p class="small">' + act.length + " bike" + (act.length === 1 ? "" : "s") + " protected · " + sold.length + " plan" + (sold.length === 1 ? "" : "s") + " sold this year (" + esc(money(rev)) + ")</p>" +
      (soon.length ? "<h3>Renewals due in the next 45 days</h3><ul class=\"activity\">" + soon.map(function (p) {
        var b = bikeById(p.bike_id), c = b ? byId(S.customers, b.customer_id) : null;
        var msg = "Hi " + ((c && c.name) || "").split(" ")[0] + ", your Theft Protection for your " + bikeName(b) + " at " + S.shop.name + " ends on " + dayLabel(p.ends_on) + ". Stop by to renew and we'll check the stickers.";
        return "<li><a href=\"#/bike/" + p.bike_id + "\">" + esc(bikeName(b)) + "</a> · " + esc((c && c.name) || "") + " · ends " + esc(dayLabel(p.ends_on)) +
          (c && c.phone ? ' · <a href="tel:' + esc(String(c.phone).replace(/[^0-9+]/g, "")) + '">Call</a> · <a href="sms:' + esc(String(c.phone).replace(/[^0-9+]/g, "")) + "?&body=" + encodeURIComponent(msg) + '">Text</a>' : "") +
          (c && c.email ? ' · <a href="mailto:' + esc(c.email) + "?subject=" + encodeURIComponent("Renew your Theft Protection") + "&body=" + encodeURIComponent(msg) + '">Email</a>' : "") + "</li>";
      }).join("") + "</ul>" : '<p class="small muted">No renewals due in the next 45 days.</p>') + "</div>";
  }
  function theftAlerts() {
    var unread = (S.tips || []).filter(function (t) { return !t.read_at; }), stolen = (S.thefts || []).length;
    if (!unread.length && !stolen) return "";
    return '<div class="card theft' + (unread.length ? " on" : "") + '"><h2>' + (unread.length ? "📣 " + unread.length + " new message" + (unread.length === 1 ? "" : "s") + " from sticker scans" : "Theft watch") + "</h2>" +
      (stolen ? '<p class="small">' + stolen + " bike" + (stolen === 1 ? " is" : "s are") + " reported stolen: " + (S.thefts || []).map(function (t) { var b = bikeById(t.bike_id); return b ? '<a href="#/bike/' + b.id + '">' + esc(bikeName(b)) + "</a>" : ""; }).join(", ") + ".</p>" : "") +
      (unread.length ? tipList(unread.slice(0, 5)) + '<button class="btn ghost small" data-action="tipsread">Mark all read</button>' : "") + "</div>";
  }
  function recentAdded() {
    var list = S.customers.map(function (c) { return { t: c.created_at, html: 'Customer <a href="#/customer/' + c.id + '"><b>' + esc(c.name) + "</b></a>" }; })
      .concat(S.bikes.map(function (x) { return { t: x.created_at, html: 'Bike <a href="#/bike/' + x.id + '"><b>' + esc(bikeName(x)) + "</b></a> for " + esc(custName(x.customer_id)) }; }))
      .concat(S.items.map(function (i) { return { t: i.created_at, html: 'Stock <a href="#/item/' + i.id + '"><b>' + esc(i.name) + "</b></a>" }; }))
      .sort(function (a, b) { return a.t < b.t ? 1 : -1; }).slice(0, 8);
    if (!list.length) return '<div class="empty">Nothing added yet. Start with <a href="#/customers">Customers</a>.</div>';
    return '<ul class="activity">' + list.map(function (x) { return "<li>" + x.html + ' <span class="small muted">' + when(x.t) + "</span></li>"; }).join("") + "</ul>";
  }

  function ticketTable(list) {
    if (!list.length) return '<div class="empty">No tickets here yet.</div>';
    return '<div class="tablewrap"><table><thead><tr><th>#</th><th>Customer</th><th>Bike</th><th>Problem</th><th>Status</th><th>Updated</th></tr></thead><tbody>' +
      list.map(function (t) {
        return '<tr class="click" data-href="#/ticket/' + t.id + '"><td><a href="#/ticket/' + t.id + '"><b>#' + t.ticket_number + "</b></a>" + flags(t) + "</td><td>" + esc(custName(t.customer_id)) +
          "</td><td>" + esc(bikeName(bikeById(t.bike_id))) + "</td><td>" + esc(t.complaint.length > 70 ? t.complaint.slice(0, 70) + "…" : t.complaint) + "</td><td>" + statusPill(t.status) +
          '</td><td class="small muted">' + day(t.updated_at) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  function queueList(q) {
    var list = L.searchTickets(q.q, S);
    var st = q.status || (q.q ? "all" : "open");
    if (st === "open") list = list.filter(function (t) { return L.isOpen(t.status); });
    else if (st !== "all") list = list.filter(function (t) { return t.status === st; });
    if (q.safety === "1") list = list.filter(function (t) { return t.safety_flag; });
    if (q.archived !== "1") list = list.filter(function (t) { return !t.archived_at; });
    return { list: list, st: st };
  }

  function vQueue(q) {
    var r = queueList(q);
    return '<div class="row" style="margin-bottom:12px"><h1>Repair queue</h1><span><button class="btn ghost" data-action="export-queue">Export CSV</button><a class="btn lime" href="#/newticket">+ New ticket</a></span></div>' +
      '<div class="card no-print"><form data-form="queuefilter" class="grid3"><div><label for="fs">Status</label><select id="fs" name="status">' +
      '<option value="open"' + (r.st === "open" ? " selected" : "") + ">All open</option><option value=\"all\"" + (r.st === "all" ? " selected" : "") + ">Everything</option>" +
      L.STATUSES.map(function (s) { return '<option value="' + s.key + '"' + (r.st === s.key ? " selected" : "") + ">" + s.label + "</option>"; }).join("") +
      '</select></div><div><label for="fq">Search</label><input id="fq" name="q" type="search" value="' + esc(q.q || "") + '" placeholder="ticket, name, phone, bike, serial"></div>' +
      '<div><label>&nbsp;</label><label class="inline"><input type="checkbox" name="safety"' + (q.safety === "1" ? " checked" : "") + "> Safety flagged only</label>" +
      '<label class="inline"><input type="checkbox" name="archived"' + (q.archived === "1" ? " checked" : "") + "> Include archived</label></div></form></div>" +
      '<p class="muted small">' + r.list.length + " ticket" + (r.list.length === 1 ? "" : "s") + "</p>" + ticketTable(r.list);
  }

  function customerOptions(sel) {
    return S.customers.filter(function (c) { return !c.archived_at; }).sort(function (a, b) { return a.name.localeCompare(b.name); })
      .map(function (c) { return '<option value="' + c.id + '"' + (c.id === sel ? " selected" : "") + ">" + esc(c.name) + (c.phone ? " · " + esc(c.phone) : "") + "</option>"; }).join("");
  }

  function vNewTicket(q) {
    var bike = q.bike ? bikeById(q.bike) : null;
    var cid = bike ? bike.customer_id : (q.customer || "");
    var bikes = S.bikes.filter(function (b) { return !b.archived_at && (!cid || b.customer_id === cid); });
    if (!S.customers.length) return '<div class="card"><h1>New ticket</h1><p>Add a customer and their bike first.</p><a class="btn lime" href="#/customers?new=1">+ Add customer</a></div>';
    return '<div class="card" style="max-width:720px"><h1 style="margin-bottom:12px">New repair ticket</h1><form data-form="newticket">' +
      '<label for="nt-c">Customer</label><select id="nt-c" name="customer_id" data-action-change="pickcustomer" required><option value="">Choose…</option>' + customerOptions(cid) + "</select>" +
      '<label for="nt-b">Bike or scooter</label><select id="nt-b" name="bike_id" required>' + (bikes.length ? bikes.map(function (b) {
        return '<option value="' + b.id + '"' + (bike && b.id === bike.id ? " selected" : "") + ">" + esc(bikeName(b)) + (cid ? "" : " — " + esc(custName(b.customer_id))) + "</option>";
      }).join("") : '<option value="">No bikes for this customer</option>') + "</select>" +
      (cid ? '<p class="small"><a href="#/bikes?new=1&customer=' + cid + '">+ Add a bike for this customer</a></p>' : "") +
      '<label for="nt-p">What the customer says is wrong *</label><textarea id="nt-p" name="complaint" maxlength="2000" required></textarea>' +
      '<div id="nt-sg" class="sgwrap sglive" aria-live="polite"></div>' +
      '<label for="nt-i">Condition at drop-off (scratches, missing parts, battery charge…)</label><textarea id="nt-i" name="intake_condition" maxlength="2000"></textarea>' +
      '<label class="inline"><input type="checkbox" name="safety_flag"> Safety concern (brakes, battery, frame, wiring)</label>' +
      '<label class="inline"><input type="checkbox" name="rush"> Rush</label><br>' +
      '<button class="btn lime" type="submit">Check in bike</button> <a class="btn ghost" href="#/queue">Cancel</a></form></div>';
  }

  /* ----- ticket detail ----- */
  var T = null; // loaded detail for the open ticket
  async function loadTicket(id) {
    var t = byId(S.tickets, id);
    if (!t) { var rows = await run(sb.from("repair_tickets").select("*").eq("id", id)); t = rows[0]; if (!t) return null; }
    var r = await Promise.all([
      run(sb.from("repair_tickets").select("*").eq("id", id)),
      run(sb.from("ticket_inspections").select("*").eq("ticket_id", id)),
      run(sb.from("estimate_versions").select("*").eq("ticket_id", id).order("version_no", { ascending: true })),
      run(sb.from("change_orders").select("*").eq("ticket_id", id).order("co_number", { ascending: true })),
      run(sb.from("approval_events").select("*").eq("ticket_id", id).order("created_at", { ascending: true })),
      run(sb.from("ticket_part_usage").select("*").eq("ticket_id", id).order("created_at", { ascending: true })),
      run(sb.from("ticket_activity_log").select("*").eq("ticket_id", id).order("created_at", { ascending: false }).limit(200)),
      run(sb.from("ticket_messages").select("*").eq("ticket_id", id).order("created_at", { ascending: false }).limit(50)).catch(function () { return []; })
    ]);
    var versions = r[2], items = [];
    if (versions.length) items = await run(sb.from("estimate_items").select("*").in("estimate_version_id", versions.map(function (v) { return v.id; })).order("sort", { ascending: true }).order("created_at", { ascending: true }));
    var fresh = r[0][0] || t;
    S.tickets = S.tickets.map(function (x) { return x.id === id ? fresh : x; });
    if (!S.notify) checkNotify().then(function () { if (route().name === "ticket" && document.getElementById("messages")) render(); });
    T = { id: id, ticket: fresh, inspection: r[1][0] || null, versions: versions, items: items, cos: r[3], approvals: r[4], usage: r[5], activity: r[6], messages: r[7] || [] };
    return T;
  }
  function itemsOf(vid) { return T.items.filter(function (i) { return i.estimate_version_id === vid; }); }

  function vTicket() {
    var t = T.ticket, b = bikeById(t.bike_id) || {}, c = byId(S.customers, t.customer_id) || {};
    var next = L.nextStatuses(t.status);
    var initial = T.versions.filter(function (v) { return v.kind === "initial"; });
    var initialApproved = initial.some(function (v) { return v.status === "approved"; });
    var pendingParts = L.pendingDeductions(T.usage);
    var closed = t.status === "completed" || t.status === "cancelled";

    var head = '<div class="printonly"><h2>' + esc(S.shop.name) + "</h2></div>" +
      '<div class="row" style="margin-bottom:10px"><h1>Ticket #' + t.ticket_number + " " + statusPill(t.status) + flags(t) + "</h1>" +
      '<span class="no-print"><button class="btn ghost" data-action="print">Print</button><a class="btn ghost" href="#/queue">Back to queue</a></span></div>';

    var status = '<div class="card no-print"><h2>Move to</h2>' + (next.length ? '<div class="row" style="justify-content:flex-start">' + next.map(function (s) {
      var dis = s === "approved" && !initialApproved;
      return '<button class="btn' + (s === "cancelled" ? " ghost" : s === "completed" ? " lime" : "") + '" data-action="status" data-status="' + s + '"' + (dis ? ' disabled title="Record the customer\'s approval on the estimate below"' : "") + ">" + esc(L.statusLabel(s)) + "</button>";
    }).join("") + "</div>" : '<p class="muted">This ticket is closed.</p>') +
      (next.length ? '<label for="st-note" style="margin-top:8px">Note for this change (optional)</label><input id="st-note" maxlength="500" placeholder="e.g. waiting on pads from QBP">' : "") +
      (next.indexOf("approved") !== -1 && !initialApproved ? '<p class="small muted">Approved is set by recording the customer\'s decision on the estimate.</p>' : "") + "</div>";

    var details = '<div class="grid2"><div class="card"><h2>Customer &amp; vehicle</h2><div class="kv">' +
      "<div>Customer</div><div><a href=\"#/customer/" + c.id + '">' + esc(c.name) + "</a></div><div>Phone</div><div>" + esc(c.phone || "—") + "</div>" +
      "<div>" + esc(vehicleLabel(b)) + "</div><div><a href=\"#/bike/" + b.id + '">' + esc(bikeName(b)) + "</a>" + (b.model_year ? " (" + esc(b.model_year) + ")" : "") + "</div>" +
      "<div>Serial</div><div class=mono>" + esc(b.serial_number || "—") + "</div><div>Passport</div><div class=mono>" + esc(b.passport_code || "") + "</div>" +
      "<div>Odometer</div><div>" + (b.odometer != null ? esc(b.odometer) + " " + esc(b.odometer_unit) : "—") + "</div>" +
      "<div>Checked in</div><div>" + when(t.created_at) + "</div>" + (t.completed_at ? "<div>Completed</div><div>" + when(t.completed_at) + "</div>" : "") + "</div></div>" +
      '<div class="card"><h2>Drop-off</h2><form data-form="ticketdetails"><label for="td-c">Customer\'s complaint</label><textarea id="td-c" name="complaint" maxlength="2000" required>' + esc(t.complaint) + "</textarea>" +
      '<label for="td-i">Condition at drop-off</label><textarea id="td-i" name="intake_condition" maxlength="2000">' + esc(t.intake_condition || "") + "</textarea>" +
      '<label class="inline"><input type="checkbox" name="safety_flag"' + (t.safety_flag ? " checked" : "") + "> Safety concern</label>" +
      '<label class="inline"><input type="checkbox" name="rush"' + (t.priority === "rush" ? " checked" : "") + "> Rush</label><br>" +
      '<button class="btn no-print" type="submit">Save</button></form></div></div>';

    var sg = window.ERXLib && t.complaint ? window.ERXLib.suggestHtml(t.complaint, t.id, { drive: b && b.drive_system, vehicle: b && b.vehicle_type }, true) : "";
    var tech = closed ? "" : '<div class="card no-print"><h2>Tech help</h2>' + (sg ? '<p class="small muted" style="margin:0 0 6px">Based on the complaint:</p><div class="sgwrap">' + sg + "</div>" : "") + techLinks(b, t.id) + "</div>";
    var insp = tech + '<div class="card"><h2>Inspection findings</h2><form data-form="inspection"><label class="hidden" for="in-f">Findings</label><textarea id="in-f" name="findings" rows="4" maxlength="10000" placeholder="What the mechanic found">' +
      esc(T.inspection ? T.inspection.findings : "") + '</textarea><button class="btn no-print" type="submit">Save findings</button>' +
      (T.inspection ? ' <span class="small muted">Last saved ' + when(T.inspection.updated_at) + "</span>" : "") + "</form></div>";

    // estimate
    var latestInitial = initial[initial.length - 1];
    var est = '<div class="card"><div class="row"><h2>Estimate</h2>' +
      (!initialApproved && !closed && !(latestInitial && latestInitial.status === "draft") ? '<button class="btn no-print" data-action="newversion">' + (initial.length ? "Start new version" : "Start estimate") + "</button>" : "") + "</div>" +
      '<p class="small muted no-print">After “Lock &amp; mark sent”, text or email the customer an approve link from <b>Message the customer</b> below, or record their answer here if they told you in person or by phone.</p>' +
      (initial.length ? initial.slice().reverse().map(function (v) { return versionBlock(v, v === latestInitial); }).join("") : '<div class="empty">No estimate yet.</div>') + "</div>";

    var cos = '<div class="card"><div class="row"><h2>Change orders</h2></div>' +
      (initialApproved && !closed ? '<form data-form="newco" class="no-print row" style="justify-content:flex-start;align-items:flex-end"><div style="flex:1 1 300px"><label for="co-r">Extra work found</label><input id="co-r" name="reason" maxlength="500" placeholder="e.g. rear rotor bent" required></div><button class="btn" type="submit">Add change order</button></form>' :
        '<p class="small muted">Available once the estimate is approved. Extra work always gets its own approval.</p>') +
      T.cos.slice().reverse().map(function (co) {
        var vs = T.versions.filter(function (v) { return v.change_order_id === co.id; });
        var last = vs[vs.length - 1];
        return '<div class="version"><div class="row"><h3 style="margin:0">Change order ' + co.co_number + ": " + esc(co.reason) + " " + estPill(co.status) + "</h3>" +
          (co.status !== "approved" && last && last.status !== "draft" && last.status !== "pending" && !closed ? '<button class="btn ghost small no-print" data-action="newcoversion" data-co="' + co.id + '">Revise</button>' : "") + "</div>" +
          vs.slice().reverse().map(function (v) { return versionBlock(v, v === last); }).join("") + "</div>";
      }).join("") + "</div>";

    // parts used
    var parts = '<div class="card"><div class="row"><h2>Parts used</h2>' +
      (pendingParts.length ? '<button class="btn lime no-print" data-action="consumeall">Take ' + pendingParts.length + " from stock</button>" : "") + "</div>" +
      (T.usage.length ? "<table><thead><tr><th>Item</th><th class=num>Qty</th><th>Stock</th><th class=no-print></th></tr></thead><tbody>" + T.usage.map(function (u) {
        var it = byId(S.items, u.inventory_item_id) || {};
        return "<tr><td>" + esc(it.name || "Item") + (it.sku ? ' <span class="small muted">' + esc(it.sku) + "</span>" : "") + (u.estimate_item_id ? ' <span class="small muted">(from estimate)</span>' : "") +
          '</td><td class="num">' + qty(u.qty) + "</td><td>" + (u.consumed_at ? '<span class="pill e-approved">Taken from stock ' + day(u.consumed_at) + "</span>" : '<span class="pill e-pending">Planned</span>') +
          '</td><td class="no-print">' + (u.consumed_at ? "" : '<button class="btn small" data-action="consume" data-id="' + u.id + '">Take from stock</button>' +
          (u.estimate_item_id ? "" : '<button class="btn ghost small" data-action="removepart" data-id="' + u.id + '">Remove</button>')) + "</td></tr>";
      }).join("") + "</tbody></table>" : '<div class="empty">No parts on this ticket.</div>') +
      (!closed ? '<form data-form="addpart" class="no-print row" style="justify-content:flex-start;align-items:flex-end;margin-top:10px"><div style="flex:1 1 280px"><label for="ap-i">Add a part from stock</label><select id="ap-i" name="item" required><option value="">Choose…</option>' +
        stockOptions() + '</select></div><div style="width:90px"><label for="ap-q">Qty</label><input id="ap-q" name="qty" value="1" inputmode="decimal" required></div><button class="btn" type="submit">Add</button></form>' : "") +
      '<p class="small muted">Planned parts are only taken out of stock when you press "Take from stock". Each part can only be taken once.</p></div>';

    var acts = '<div class="card"><h2>Activity</h2><form data-form="note" class="no-print row" style="justify-content:flex-start;align-items:flex-end"><div style="flex:1 1 300px"><label for="nt">Add a note</label><input id="nt" name="note" maxlength="1000" required></div><button class="btn" type="submit">Add note</button></form>' +
      '<ul class="activity">' + T.activity.map(activityLine).join("") + "</ul></div>";

    var printFoot = '<div class="printonly small"><p>Printed ' + when(new Date().toISOString()) + ".</p></div>";
    return head + status + details + insp + est + messageCard(t) + cos + parts + acts + printFoot;
  }

  function stockOptions() {
    return S.items.filter(function (i) { return !i.archived_at; }).sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (i) {
      return '<option value="' + i.id + '" data-price="' + esc(i.sale_price) + '">' + esc(i.name) + (i.sku ? " (" + esc(i.sku) + ")" : "") + " · " + qty(i.qty_on_hand) + " on hand · " + money(i.sale_price) + "</option>";
    }).join("");
  }

  function versionBlock(v, current) {
    var items = itemsOf(v.id);
    var tot = L.totals(items, v.tax_rate);
    var draft = v.status === "draft";
    var decisions = T.approvals.filter(function (a) { return a.estimate_version_id === v.id; });
    var html = '<div class="version' + (current ? " current" : "") + '"><div class="row"><b>Version ' + v.version_no + " " + estPill(v.status) + "</b>" +
      '<span class="small muted">Created ' + when(v.created_at) + (v.submitted_at ? " · sent " + when(v.submitted_at) : "") + "</span></div>";
    html += '<div class="tablewrap"><table><thead><tr><th>Type</th><th>Description</th><th class=num>Qty</th><th class=num>Each</th><th class=num>Amount</th><th>Tax</th>' + (draft ? '<th class="no-print"></th>' : "") + "</tr></thead><tbody>" +
      (items.length ? items.map(function (i) {
        return "<tr><td>" + esc({ part: "Part", labor: "Labor", other: "Other" }[i.kind] || i.kind) + "</td><td>" + esc(i.description) + '</td><td class="num">' + qty(i.qty) + '</td><td class="num">' + money(i.unit_price) + '</td><td class="num">' + L.fmt(L.lineCents(i.qty, i.unit_price)) +
          "</td><td>" + (i.taxable ? "Yes" : "No") + "</td>" + (draft ? '<td class="no-print"><button class="btn ghost small" data-action="delline" data-id="' + i.id + '" aria-label="Remove line">Remove</button></td>' : "") + "</tr>";
      }).join("") : '<tr><td colspan="7" class="muted">No lines yet.</td></tr>') + "</tbody></table></div>";
    html += '<table class="totals" style="width:auto;margin-left:auto"><tr><td>Subtotal</td><td class="num">' + L.fmt(tot.subtotal) + "</td></tr><tr><td>Tax (" + esc(L.rateToPercent(v.tax_rate)) + "% on " + L.fmt(tot.taxable) + ')</td><td class="num">' + L.fmt(tot.tax) +
      '</td></tr><tr class="grand"><td>Total</td><td class="num" data-total="' + v.id + '">' + L.fmt(tot.total) + "</td></tr></table>";
    if (v.total != null && L.toCents(v.total) !== tot.total) html += '<p class="banner err small">The saved total (' + money(v.total) + ") doesn't match the lines. Reload the page.</p>";
    if (draft) {
      html += '<form data-form="addline" data-version="' + v.id + '" class="no-print" style="margin-top:10px"><div class="grid3">' +
        '<div><label>Type</label><select name="kind" data-action-change="linekind"><option value="part">Part</option><option value="labor">Labor</option><option value="other">Other</option></select></div>' +
        '<div><label>From stock (parts)</label><select name="inventory_item_id" data-action-change="linestock"><option value="">Not a stock item</option>' + stockOptions() + "</select></div>" +
        '<div><label>Description</label><input name="description" maxlength="300" required></div>' +
        '<div><label>Qty / hours</label><input name="qty" value="1" inputmode="decimal" required></div>' +
        '<div><label>Price each ($)</label><input name="unit_price" inputmode="decimal" placeholder="0.00" required></div>' +
        '<div><label>&nbsp;</label><label class="inline"><input type="checkbox" name="taxable" checked> Taxable</label></div></div>' +
        '<button class="btn" type="submit">Add line</button></form>' +
        '<form data-form="taxrate" data-version="' + v.id + '" class="no-print row" style="justify-content:flex-start;align-items:flex-end;margin-top:8px"><div style="width:140px"><label>Tax rate %</label><input name="pct" value="' + esc(L.rateToPercent(v.tax_rate)) + '" inputmode="decimal"></div><button class="btn ghost" type="submit">Set tax</button></form>' +
        '<p class="no-print" style="margin-top:10px"><button class="btn lime" data-action="submit" data-id="' + v.id + '"' + (items.length ? "" : " disabled") + ">Lock &amp; mark sent to customer</button></p>";
    }
    if (v.status === "pending") {
      html += '<form data-form="decision" data-version="' + v.id + '" class="no-print" style="margin-top:10px"><label>Customer told you in person or by phone? Record it:</label>' +
        '<input name="note" maxlength="1000" placeholder="How they told you, e.g. by phone at 2:15pm">' +
        '<button class="btn lime" type="submit" name="d" value="approved">Record approval</button><button class="btn ghost" type="submit" name="d" value="change_requested">Customer wants changes</button><button class="btn ghost" type="submit" name="d" value="declined">Record decline</button></form>';
    }
    decisions.forEach(function (a) {
      var how = a.method === "customer_link" ? "by the customer through the link" + (a.decided_by_name ? " (signed: " + esc(a.decided_by_name) + ")" : "") : a.method === "staff" ? "by staff (in person or phone)" : "<i>pilot record</i>";
      html += '<p class="small">' + estPill(a.decision) + " " + when(a.created_at) + " for " + money(a.total_at_decision) + " · " + how + (a.note && a.method !== "customer_link" ? " · " + esc(a.note) : "") + "</p>";
    });
    return html + "</div>";
  }

  /* ---------------- messages to the customer ---------------- */
  var MSG_LABEL = { ready: "Ready for pickup", estimate: "Estimate + approve link", parts: "Waiting for parts", custom: "Custom message" };
  function messageCard(t) {
    var c = byId(S.customers, t.customer_id) || {};
    if (!L.isOpen(t.status) && !(T.messages || []).length) return "";
    var smsWhy = c.sms_opt_out_at ? "replied STOP" : !c.sms_ok ? "no OK to text" : L.digits(c.phone).length < 10 ? "no mobile number" : "";
    var emailWhy = !c.email_ok ? "no OK to email" : !/@/.test(c.email || "") ? "no email address" : "";
    var pending = (T.versions || []).some(function (v) { return v.status === "pending"; });
    var st = S.notify || {};
    var setupNote = (st.checked && !st.sms && !st.email) ? '<p class="banner pilot small">Sending isn\'t switched on for eRideID yet. Messages will be saved here but not delivered.</p>' : "";
    var canSend = !smsWhy || !emailWhy;
    var body = !canSend ? (c.sms_opt_out_at ? '<p class="small"><b>' + esc(c.name) + ' replied STOP to texts.</b> Call them, or tick <b>OK to email</b> on <a href="#/customer/' + c.id + '">their customer page</a> if they agree to email.</p>' :
      '<p class="small">To message ' + esc(c.name || "this customer") + ', tick <b>OK to text</b> or <b>OK to email</b> on <a href="#/customer/' + c.id + '">their customer page</a> (only with their permission).</p>') :
      '<div class="row" style="justify-content:flex-start;flex-wrap:wrap;gap:8px"><div><label for="msg-ch">Send by</label><select id="msg-ch">' +
        '<option value="sms"' + (smsWhy ? " disabled" : "") + ">Text" + (smsWhy ? " (" + smsWhy + ")" : " to " + esc(c.phone)) + "</option>" +
        '<option value="email"' + (emailWhy ? " disabled" : (smsWhy ? " selected" : "")) + ">Email" + (emailWhy ? " (" + emailWhy + ")" : " to " + esc(c.email)) + "</option></select></div></div>" +
      '<div class="row no-print" style="justify-content:flex-start;flex-wrap:wrap;gap:8px;margin-top:8px">' +
        '<button class="btn lime small" data-action="sendmsg" data-template="ready">Ready for pickup</button>' +
        (pending ? '<button class="btn small" data-action="sendmsg" data-template="estimate">Send estimate to approve</button>' : "") +
        '<button class="btn ghost small" data-action="sendmsg" data-template="parts">Waiting for parts</button></div>' +
      '<label for="msg-custom" style="margin-top:8px">Or write your own</label><textarea id="msg-custom" maxlength="600" rows="2" placeholder="e.g. We found a worn chain too. Want us to replace it? About $45."></textarea>' +
      '<button class="btn ghost small" data-action="sendmsg" data-template="custom">Send this message</button>' +
      '<p class="small muted">Texts start with your shop name and end with “Reply STOP to opt out”. Replies to emails go to your shop\'s reply address (Settings).</p>';
    var hist = (T.messages || []).map(function (m) {
      var pill = m.status === "sent" ? '<span class="pill e-approved">sent</span>' : m.status === "failed" ? '<span class="pill e-declined">not sent</span>' : '<span class="pill e-draft">' + esc(m.status) + "</span>";
      return '<li><span class="small muted">' + esc(when(m.created_at)) + " · " + (m.channel === "sms" ? "Text" : "Email") + " · " + esc(MSG_LABEL[m.template] || m.template) + "</span> " + pill +
        '<br><span class="small">' + esc(m.body.length > 220 ? m.body.slice(0, 220) + "…" : m.body) + "</span>" + (m.status === "failed" && m.error ? '<br><span class="small" style="color:#9b1c1c">' + esc(m.error === "not_configured" ? "Sending isn't switched on yet." : m.error) + "</span>" : "") + "</li>";
    }).join("");
    return '<div class="card" id="messages"><h2>Message the customer</h2>' + setupNote + body + (hist ? '<h3 style="margin-top:12px">Sent messages</h3><ul class="msglist">' + hist + "</ul>" : "") + "</div>";
  }
  async function sendMessage(template) {
    var ch = document.getElementById("msg-ch"), custom = document.getElementById("msg-custom");
    if (!ch) throw new Error("Choose text or email first.");
    if (template === "custom" && (!custom || custom.value.trim().length < 2)) throw new Error("Write the message first.");
    var rows = await rpc("queue_message", { p_ticket: T.id, p_template: template, p_channel: ch.value, p_custom: template === "custom" ? custom.value : null });
    var m = rows && rows[0]; if (!m) throw new Error("The message couldn't be prepared.");
    var out = null;
    try { var res = await sb.functions.invoke("notify", { body: { message_id: m.id } }); out = res.data; if (res.error && !out) out = { ok: false, error: "The sending service didn't answer. The message is saved; try again shortly." }; }
    catch (e) { out = { ok: false, error: "The sending service didn't answer. The message is saved; try again shortly." }; }
    await reload(); await loadTicket(T.id); await render();
    if (out && out.ok) toast((ch.value === "sms" ? "Text" : "Email") + " sent to the customer."); else toast((out && out.error) || "The message wasn't sent.", true);
  }

  var ACTION_TEXT = {
    ticket_created: "Ticket created", status_changed: "Status changed", ticket_edited: "Ticket details edited", inspection_saved: "Inspection findings saved",
    estimate_version_created: "Estimate version started", estimate_submitted: "Estimate locked and marked sent", approval_recorded: "Customer decision recorded", message_queued: "Message prepared", message_sent: "Message sent to customer", message_failed: "Message failed",
    change_order_created: "Change order added", part_added: "Part added", part_removed: "Part removed", part_consumed: "Part taken from stock", note: "Note"
  };
  function activityLine(a) {
    var d = a.detail || {}, extra = "";
    if (a.action === "status_changed") extra = L.statusLabel(d.from) + " → " + L.statusLabel(d.to) + (d.note ? " · " + d.note : "");
    else if (a.action === "approval_recorded") extra = (L.ESTIMATE_STATUS[d.decision] || d.decision) + ", version " + d.version_no + (d.total != null ? ", " + money(d.total) : "") + (d.note ? " · " + d.note : "");
    else if (a.action === "estimate_submitted") extra = "version " + d.version_no + ", " + money(d.total);
    else if (a.action === "estimate_version_created") extra = "version " + d.version_no + (d.kind === "change_order" ? " (change order)" : "");
    else if (a.action === "ticket_edited") extra = (d.fields || []).join(", ");
    else if (a.action === "change_order_created") extra = "#" + d.co_number + ": " + d.reason;
    else if (a.action === "part_consumed") extra = (d.name || "") + " × " + d.qty;
    else if (a.action === "note") extra = d.text || "";
    return "<li><b>" + esc(ACTION_TEXT[a.action] || a.action) + "</b>" + (extra ? ": " + esc(extra) : "") + ' <span class="small muted">' + when(a.created_at) + "</span></li>";
  }

  /* ----- customers ----- */
  function vCustomers(q) {
    var term = (q.s || "").toLowerCase(), qd = L.digits(term);
    var list = S.customers.filter(function (c) { return q.archived === "1" || !c.archived_at; }).filter(function (c) {
      if (!term) return true;
      return (c.name + " " + (c.email || "")).toLowerCase().indexOf(term) !== -1 || (qd.length >= 3 && L.digits(c.phone).indexOf(qd) !== -1);
    }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    return '<div class="row" style="margin-bottom:12px"><h1>Customers</h1><span><button class="btn ghost" data-action="export" data-what="customers">Export CSV</button></span></div>' +
      '<div class="card"><h2>Add customer</h2><form data-form="addcustomer" class="grid3"><div><label for="ac-n">Name *</label><input id="ac-n" name="name" maxlength="160" required></div>' +
      '<div><label for="ac-p">Phone</label><input id="ac-p" name="phone" type="tel" maxlength="40"></div><div><label for="ac-e">Email</label><input id="ac-e" name="email" type="email" maxlength="200"></div>' +
      '<div class="consent-row"><label class="inline"><input type="checkbox" name="sms_ok"> OK to text repair updates</label><label class="inline"><input type="checkbox" name="email_ok"> OK to email</label></div>' +
      '<div><button class="btn lime" type="submit">Save customer</button></div></form><p class="small muted">Only collect what you need to reach them about the repair. Tick “OK to text/email” only if the customer says yes.</p></div>' +
      '<div class="card"><form data-form="custfilter" class="row" style="justify-content:flex-start"><div style="flex:1 1 260px"><label for="cf">Find</label><input id="cf" name="s" type="search" value="' + esc(q.s || "") + '" placeholder="name, email or phone"></div>' +
      '<label class="inline"><input type="checkbox" name="archived"' + (q.archived === "1" ? " checked" : "") + "> Show archived</label></form>" +
      (list.length ? "<table><thead><tr><th>Name</th><th>Phone</th><th>Email</th><th>Bikes</th><th>Open tickets</th></tr></thead><tbody>" + list.map(function (c) {
        var bk = S.bikes.filter(function (b) { return b.customer_id === c.id && !b.archived_at; }).length;
        var ot = S.tickets.filter(function (t) { return t.customer_id === c.id && L.isOpen(t.status); }).length;
        return '<tr class="click" data-href="#/customer/' + c.id + '"><td><a href="#/customer/' + c.id + '">' + esc(c.name) + "</a>" + (c.archived_at ? ' <span class="pill e-superseded">archived</span>' : "") + "</td><td>" + esc(c.phone || "") + "</td><td>" + esc(c.email || "") + "</td><td>" + bk + "</td><td>" + ot + "</td></tr>";
      }).join("") + "</tbody></table>" : '<div class="empty">No customers' + (term ? " match." : " yet.") + "</div>") + "</div>";
  }

  function vCustomer(id) {
    var c = byId(S.customers, id); if (!c) return notFound();
    var bikes = S.bikes.filter(function (b) { return b.customer_id === id; });
    var tickets = S.tickets.filter(function (t) { return t.customer_id === id; });
    return '<div class="row" style="margin-bottom:12px"><h1>' + esc(c.name) + (c.archived_at ? ' <span class="pill e-superseded">archived</span>' : "") + '</h1><span><a class="btn lime" href="#/newticket?customer=' + id + '">+ New ticket</a></span></div>' +
      '<div class="grid2"><div class="card"><h2>Details</h2><form data-form="editcustomer" data-id="' + id + '"><label for="ec-n">Name *</label><input id="ec-n" name="name" value="' + esc(c.name) + '" maxlength="160" required>' +
      '<label for="ec-p">Phone</label><input id="ec-p" name="phone" type="tel" value="' + esc(c.phone || "") + '" maxlength="40"><label for="ec-e">Email</label><input id="ec-e" name="email" type="email" value="' + esc(c.email || "") + '" maxlength="200">' +
      '<fieldset class="consent"><legend class="small"><b>Repair updates</b> (only with the customer\'s permission)</legend>' +
        '<label class="inline"><input type="checkbox" name="sms_ok"' + (c.sms_ok ? " checked" : "") + (c.sms_opt_out_at ? " disabled" : "") + "> OK to text</label>" +
        '<label class="inline"><input type="checkbox" name="email_ok"' + (c.email_ok ? " checked" : "") + "> OK to email</label>" +
        (c.sms_opt_out_at ? '<p class="small" style="color:#9b1c1c;margin:4px 0 0">Replied STOP to texts on ' + esc(day(c.sms_opt_out_at)) + ". Texting stays off unless they text START to your shop number.</p>" : "") + "</fieldset>" +
      '<label for="ec-no">Notes</label><textarea id="ec-no" name="notes" maxlength="2000">' + esc(c.notes || "") + '</textarea><button class="btn" type="submit">Save</button> ' +
      '<button class="btn ghost" type="button" data-action="archive" data-table="customers" data-id="' + id + '" data-on="' + (c.archived_at ? "0" : "1") + '">' + (c.archived_at ? "Restore" : "Archive") + "</button></form></div>" +
      '<div class="card"><div class="row"><h2>Bikes</h2><a class="btn small" href="#/bikes?new=1&customer=' + id + '">+ Add bike</a></div>' +
      (bikes.length ? "<ul>" + bikes.map(function (b) { return '<li><a href="#/bike/' + b.id + '">' + esc(bikeName(b)) + "</a> <span class=\"mono small\">" + esc(b.passport_code) + "</span>" + (b.archived_at ? " (archived)" : "") + "</li>"; }).join("") + "</ul>" : '<div class="empty">No bikes yet.</div>') + "</div></div>" +
      '<div class="card"><h2>Tickets</h2>' + ticketTable(tickets) + "</div>";
  }

  /* ----- bikes ----- */
  var VEHICLE_TYPES = [["ebike", "E-bike"], ["escooter", "E-scooter"], ["other", "Other (e-trike, e-unicycle…)"]];
  function vehicleLabel(b) { var v = VEHICLE_TYPES.filter(function (x) { return x[0] === (b && b.vehicle_type || "ebike"); })[0]; return v ? v[1] : "E-bike"; }
  function driveName(id) { var s = window.ERXLib ? window.ERXLib.systems().filter(function (x) { return x[0] === id; })[0] : null; return s ? s[1] : (id || ""); }
  function bikeFields(b, cid) {
    b = b || {};
    var vt = b.vehicle_type || "ebike";
    var typeList = vt === "escooter" ? "<option>Commuter</option><option>Performance</option><option>Off-road</option><option>Seated</option><option>Kids</option>" :
      "<option>Commuter</option><option>Fat tire</option><option>Folding</option><option>Cruiser</option><option>Cargo</option><option>Trike</option><option>Mountain</option><option>Road</option>";
    return '<div class="grid3"><div><label>Customer *</label><select name="customer_id" required><option value="">Choose…</option>' + customerOptions(b.customer_id || cid) + "</select></div>" +
      '<div><label>Vehicle</label><select name="vehicle_type">' + VEHICLE_TYPES.map(function (v) { return '<option value="' + v[0] + '"' + (vt === v[0] ? " selected" : "") + ">" + v[1] + "</option>"; }).join("") + "</select></div>" +
      '<div><label>Motor system</label><select name="drive_system"><option value="">Not sure / other</option>' + (window.ERXLib ? window.ERXLib.systems() : []).map(function (x) { return '<option value="' + x[0] + '"' + (b.drive_system === x[0] ? " selected" : "") + ">" + esc(x[1]) + "</option>"; }).join("") + "</select></div>" +
      '<div><label>Brand</label><input name="brand" maxlength="80" value="' + esc(b.brand || "") + '"></div><div><label>Model</label><input name="model" maxlength="120" value="' + esc(b.model || "") + '"></div>' +
      '<div><label>Colour</label><input name="color" maxlength="40" value="' + esc(b.color || "") + '" placeholder="Matte black, red…"></div>' +
      '<div><label>Year</label><input name="model_year" maxlength="4" inputmode="numeric" value="' + esc(b.model_year || "") + '"></div>' +
      '<div><label>Type</label><input name="bike_type" maxlength="60" list="biketypes" value="' + esc(b.bike_type || "") + '" placeholder="Commuter, fat tire, folding…"></div>' +
      '<div><label>Serial number (private)</label><input name="serial_number" maxlength="80" value="' + esc(b.serial_number || "") + '" autocomplete="off"></div>' +
      '<div><label>Odometer</label><input name="odometer" inputmode="decimal" value="' + esc(b.odometer == null ? "" : b.odometer) + '"></div>' +
      '<div><label>Units</label><select name="odometer_unit"><option value="mi"' + (b.odometer_unit !== "km" ? " selected" : "") + '>miles</option><option value="km"' + (b.odometer_unit === "km" ? " selected" : "") + ">km</option></select></div>" +
      (b.id ? '<div><label>Passport code</label><input name="passport_code" maxlength="20" class="mono" value="' + esc(b.passport_code) + '" pattern="EBP-[0-9A-Fa-f]{10}" title="EBP- followed by 10 letters/numbers (0-9, A-F)"></div>' : "") +
      "</div><datalist id=\"biketypes\">" + typeList + "</datalist>";
  }

  function vBikes(q) {
    var term = (q.s || "").toLowerCase();
    var list = S.bikes.filter(function (b) { return q.archived === "1" || !b.archived_at; }).filter(function (b) {
      if (!term) return true;
      return [b.name, b.brand, b.model, b.color, b.serial_number, b.passport_code, custName(b.customer_id), vehicleLabel(b), driveName(b.drive_system)].join(" ").toLowerCase().indexOf(term) !== -1;
    });
    return '<div class="row" style="margin-bottom:12px"><h1>Bikes &amp; scooters</h1><button class="btn ghost" data-action="export" data-what="bikes">Export CSV</button></div>' +
      '<div class="card"><h2>Add a bike or scooter</h2><form data-form="addbike">' + bikeFields(null, q.customer) + '<button class="btn lime" type="submit">Save bike</button></form>' +
      '<p class="small muted">Each bike gets a passport code for its QR label. The label shows the code and bike only, never the owner\'s details.</p></div>' +
      '<div class="card"><form data-form="bikefilter" class="row" style="justify-content:flex-start"><div style="flex:1 1 260px"><label for="bf">Find</label><input id="bf" name="s" type="search" value="' + esc(q.s || "") + '" placeholder="brand, model, serial, passport, owner"></div>' +
      '<label class="inline"><input type="checkbox" name="archived"' + (q.archived === "1" ? " checked" : "") + "> Show archived</label></form>" +
      (list.length ? "<table><thead><tr><th>Vehicle</th><th>Owner</th><th>Serial</th><th>Passport</th></tr></thead><tbody>" + list.map(function (b) {
        return '<tr class="click" data-href="#/bike/' + b.id + '"><td><a href="#/bike/' + b.id + '">' + esc(bikeName(b)) + "</a>" + (b.model_year ? " " + esc(b.model_year) : "") + (b.vehicle_type && b.vehicle_type !== "ebike" ? ' <span class="pill">' + esc(vehicleLabel(b)) + "</span>" : "") + (b.archived_at ? ' <span class="pill e-superseded">archived</span>' : "") + stolenPill(b) + protectedPill(b) +
          "</td><td>" + esc(custName(b.customer_id)) + '</td><td class="mono small">' + esc(b.serial_number || "") + '</td><td class="mono small">' + esc(b.passport_code) + "</td></tr>";
      }).join("") + "</tbody></table>" : '<div class="empty">No bikes' + (term ? " match." : " yet.") + "</div>") + "</div>";
  }

  function vBike(id) {
    var b = bikeById(id); if (!b) return notFound();
    var tickets = S.tickets.filter(function (t) { return t.bike_id === id; });
    return '<div class="row" style="margin-bottom:12px"><h1>' + esc(bikeName(b)) + (b.archived_at ? ' <span class="pill e-superseded">archived</span>' : "") + stolenPill(b) + protectedPill(b) + '</h1><span><a class="btn ghost" href="#/label/' + id + '">Print stickers &amp; wallet card</a><a class="btn lime" href="#/newticket?bike=' + id + '">+ New ticket</a></span></div>' +
      '<div class="card"><form data-form="editbike" data-id="' + id + '">' + bikeFields(b) + '<label>Notes</label><textarea name="notes" maxlength="2000">' + esc(b.notes || "") + "</textarea>" +
      '<button class="btn" type="submit">Save</button> <button class="btn ghost" type="button" data-action="archive" data-table="bikes" data-id="' + id + '" data-on="' + (b.archived_at ? "0" : "1") + '">' + (b.archived_at ? "Restore" : "Archive") + "</button></form></div>" +
      protectionCard(b) + crashCard(b) + familyCard(b) + theftCard(b) +
      '<div class="card"><h2>Tech help</h2><p class="small muted">' + esc(vehicleLabel(b)) + (b.drive_system ? " · " + esc(driveName(b.drive_system)) + " motor system" : " · set the motor system above to filter error codes") + "</p>" + techLinks(b, null) + "</div>" +
      '<div class="card"><h2>Service history</h2>' + ticketTable(tickets) + "</div>";
  }
  function tipList(list) {
    if (!list.length) return '<div class="empty">No messages yet.</div>';
    var KIND = { found: "Found it", seen: "Saw it", other: "Message" };
    return '<ul class="activity">' + list.map(function (t) {
      var b = bikeById(t.bike_id);
      return "<li" + (t.read_at ? "" : ' class="unread"') + "><b>" + esc(KIND[t.kind] || "Message") + "</b>" + (t.while_stolen ? ' <span class="pill stolen">while stolen</span>' : "") +
        (b ? ' · <a href="#/bike/' + b.id + '">' + esc(bikeName(b)) + "</a>" : "") + ' <span class="small muted">' + when(t.created_at) + "</span><br>" + esc(t.message) +
        (t.contact ? '<br><span class="small">Contact: ' + esc(t.contact) + "</span>" : "") +
        (t.lat != null && t.lng != null ? '<br><a class="small" target="_blank" rel="noopener" href="https://maps.google.com/?q=' + encodeURIComponent(t.lat + "," + t.lng) + '">📍 Open location in Maps</a>' : "") + "</li>";
    }).join("") + "</ul>";
  }
  // Crash ID: emergency contact shown on the sticker page (owner opts in). Hidden while the bike is reported stolen.
  function crashCard(b) {
    var on = !!b.crash_public;
    return '<div class="card crash' + (on ? " on" : "") + '"><details' + (on ? "" : "") + "><summary><b>🚑 Crash ID</b> <span class=\"small muted\">· " + (on ? "on: " + esc(b.crash_contact_name || "") + (b.crash_contact_relation ? " (" + esc(b.crash_contact_relation) + ")" : "") : "add the rider's emergency contact") + "</span></summary>" +
      '<p class="small">If the rider crashes and can\'t speak, whoever scans the sticker (police, EMTs, a passer-by) sees a <b>Call emergency contact</b> button. Put a matching <a href="#/label/' + b.id + '?size=helmet">helmet sticker</a> on their helmet too.</p>' +
      '<form data-form="crashid" data-id="' + b.id + '"><div class="grid3"><div><label>Emergency contact name</label><input name="name" maxlength="80" value="' + esc(b.crash_contact_name || "") + '" placeholder="e.g. Maria"></div>' +
      '<div><label>Relationship</label><input name="relation" maxlength="40" value="' + esc(b.crash_contact_relation || "") + '" placeholder="e.g. Wife, Dad"></div>' +
      '<div><label>Their phone</label><input name="phone" type="tel" maxlength="40" value="' + esc(b.crash_contact_phone || "") + '"></div></div>' +
      '<label>Rider note for first responders (optional)</label><input name="note" maxlength="200" value="' + esc(b.crash_note || "") + '" placeholder="e.g. Allergic to penicillin. Only add what the rider wants anyone to see.">' +
      '<label class="inline"><input type="checkbox" name="public"' + (on ? " checked" : "") + '> The owner agreed: show this to anyone who scans the sticker</label>' +
      '<p class="small muted">Anyone who scans the sticker can see this, so ask the owner first. It\'s hidden automatically if the bike is reported stolen.</p>' +
      '<button class="btn" type="submit">Save Crash ID</button></form></details></div>';
  }
  // Family safety: Crash ID alerts to the owner's email, lock-screen picture, private ride check-in link.
  var FAMILY_ALERTS = false; // ride check-ins + crash alerts (sql/035): switched off until the owner says go
  function familyCard(b) {
    if (!FAMILY_ALERTS) return '<div class="card"><b>📱 Crash ID lock screen</b> <span class="small muted">· an "In an emergency, scan me" phone lock screen with this bike\'s QR code. Riders can also make it by scanning their sticker.</span><div style="margin-top:8px"><a class="btn ghost small" href="/lock/?c=' + encodeURIComponent(b.passport_code) + '" target="_blank" rel="noopener">Open lock-screen picture</a></div></div>';
    var c = byId(S.customers, b.customer_id), em = c && c.email, tok = b.checkin_token || (S.checkin || {})[b.id];
    var ride = tok ? "https://erideid.com/ride/?t=" + tok : null, qr = "";
    if (ride && window.qrcode) { var q = window.qrcode(0, "M"); q.addData(ride); q.make(); qr = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
    return '<div class="card"><details><summary><b>👨‍👩‍👧 Family safety</b> <span class="small muted">· ride check-ins, crash alerts, lock screen</span></summary>' +
      (em ? '<p class="small">Alerts go to the owner\'s email: <b>' + esc(em) + "</b>. For a kid's bike, make the parent the customer.</p>"
          : '<div class="banner warn">No email on <a href="#/customer/' + esc(b.customer_id) + '">this customer</a>, so check-ins and crash alerts can\'t reach anyone. Add the parent\'s email.</div>') +
      '<h3 style="margin:12px 0 4px">🚲 Ride check-in</h3><p class="small muted">The rider taps <b>Leaving</b>, <b>Arrived</b> or <b>I\'m OK</b> and the parent gets an email with a map link. Scan this QR code with the <b>rider\'s phone</b>, then on that phone: Share → <b>Add to Home Screen</b>. Keep it private: anyone with the link can check in.</p>' +
      (ride ? '<div class="row" style="justify-content:flex-start;align-items:center;flex-wrap:wrap"><div style="width:150px;background:#fff;padding:6px;border-radius:8px">' + qr + '</div><div><button class="btn ghost small" type="button" data-action="copykit" data-url="' + esc(ride) + '">Copy link</button> <button class="btn ghost small" type="button" data-action="checkinnew" data-id="' + b.id + '">Make a new link</button><p class="small muted">A new link stops the old one working (lost phone, etc.).</p></div></div>'
        : '<button class="btn" type="button" data-action="checkinlink" data-id="' + b.id + '">Get ride check-in link</button>') +
      '<h3 style="margin:14px 0 4px">🚑 Crash alerts</h3><p class="small muted">' + (b.crash_public ? "On. If someone scanning the sticker taps <b>Call</b> or <b>Send my location</b>, the owner gets an email right away." : "Turn on Crash ID above, and the owner gets an email when someone uses it.") + "</p>" +
      '<h3 style="margin:14px 0 4px">📱 Lock-screen picture</h3><p class="small muted">An "In an emergency, scan me" lock screen with this bike\'s QR code. The rider can also make it by scanning their sticker.</p><a class="btn ghost small" href="/lock/?c=' + encodeURIComponent(b.passport_code) + '" target="_blank" rel="noopener">Open lock-screen picture</a>' +
      "</details></div>";
  }
  function protectionCard(b) {
    var cur = activePlan(b.id), all = plansOf(b.id), t = today(), owner = S.role === "owner";
    var next = all.filter(function (p) { return p.starts_on > t; })[0] || null;
    var last = all.filter(function (p) { return p.ends_on < t; })[0] || null;
    var sellForm = function (label) {
      var warn = [];
      if (!b.serial_number) warn.push("serial number"); if (!b.color) warn.push("colour");
      return '<form data-form="sellprotection" data-id="' + b.id + '">' +
        (warn.length ? '<p class="banner warn small">Add the bike\'s ' + warn.join(" and ") + ' above first: that\'s what police and other shops use to recognise it.</p>' : "") +
        '<div class="grid3"><div><label>Price</label><input name="price" inputmode="decimal" value="' + esc(Number(S.shop.protection_price || 29.95).toFixed(2)) + '"></div>' +
        '<div><label>Term (months)</label><input name="months" inputmode="numeric" value="' + esc(S.shop.protection_months || 24) + '"></div>' +
        '<div><label>&nbsp;</label><label class="inline"><input type="checkbox" name="hidden" checked> Hidden backup sticker installed</label></div></div>' +
        '<label class="inline"><input type="checkbox" name="kit"> Mail-order or gift kit: the owner puts the stickers on (you didn\'t check the bike)</label>' +
        '<label>Distinguishing marks (scratches, stickers, accessories)</label><input name="marks" maxlength="1000" placeholder="e.g. Rear rack, scratch on left chainstay">' +
        '<p class="small muted">Take payment in your register (Square etc.) as usual. This records the plan and prints the customer\'s certificate.</p>' +
        '<button class="btn lime" type="submit">' + label + "</button></form>";
    };
    if (cur) {
      var left = daysUntil(cur.ends_on), canRenew = left <= 60 && !next;
      return '<div class="card protect on"><div class="row"><h2>🛡 Theft Protection: active</h2><span><a class="btn ghost small" href="#/certificate/' + cur.id + '">Print certificate</a><a class="btn ghost small" href="#/card/' + cur.id + '">Print wallet card</a>' + (cur.owner_installed ? '<a class="btn ghost small" href="#/install/' + cur.id + '">Print install sheet</a>' : "") + '</span></div>' +
        "<p>Protected until <b>" + esc(dayLabel(cur.ends_on)) + "</b>" + (left <= 60 ? ' <span class="pill warn">' + left + " days left</span>" : "") + " · certificate <b class=\"mono\">" + esc(cur.certificate_no) + "</b> · " + esc(money(cur.price)) + " for " + cur.months + " months" +
        (cur.owner_installed ? " · kit (owner installs)" : cur.hidden_sticker ? " · hidden sticker installed" : "") + "</p>" + (cur.marks ? '<p class="small">Marks: ' + esc(cur.marks) + "</p>" : "") +
        (next ? '<p class="small">Renewed: next term ' + esc(dayLabel(next.starts_on)) + " – " + esc(dayLabel(next.ends_on)) + ".</p>" : "") +
        '<p class="small muted">If the owner reports it stolen, use <b>Report stolen</b> below the same day. Help them file a police report with the serial number and this certificate.</p>' +
        (canRenew ? "<details><summary><b>Renew</b> (starts when this term ends)</summary>" + sellForm("Renew plan") + "</details>" : "") +
        (owner ? '<button class="btn ghost small" data-action="cancelplan" data-id="' + (next || cur).id + '">Cancel ' + (next ? "renewal" : "plan") + "</button>" : "") + "</div>";
    }
    return '<div class="card protect"><details' + (last ? " open" : "") + "><summary><b>🛡 Theft Protection</b> <span class=\"small muted\">· " + (last ? "expired " + esc(dayLabel(last.ends_on)) + " — renew" : "sell a plan to the owner") + "</span></summary>" +
      '<p class="small">You install a tamper-evident sticker and a hidden backup sticker, record the bike, and report it stolen the same day if it\'s taken. It\'s a service, not insurance: don\'t promise the bike will be recovered.</p>' +
      sellForm(last ? "Renew plan" : "Sell plan") + "</details></div>";
  }
  function vCertificate(id) {
    var p = (S.plans || []).filter(function (x) { return x.id === id; })[0]; if (!p) return notFound();
    var b = bikeById(p.bike_id); if (!b) return notFound();
    var c = byId(S.customers, b.customer_id) || {};
    var svg = passportQR(b.passport_code, 4, 1);
    var row = function (k, v) { return v ? "<tr><th>" + k + "</th><td>" + v + "</td></tr>" : ""; };
    return '<div class="row no-print" style="margin-bottom:12px"><h1>Certificate</h1><span><button class="btn lime" data-action="print">Print</button><a class="btn ghost" href="#/card/' + p.id + '">Wallet card</a>' + (p.owner_installed ? '<a class="btn ghost" href="#/install/' + p.id + '">Install sheet</a>' : "") + '<a class="btn ghost" href="#/bike/' + b.id + '">Back to bike</a></span></div>' +
      '<div class="cert"><div class="cert-head"><div><div class="cert-shop">' + esc(S.shop.name) + "</div>" + (S.shop.contact_phone ? '<div class="small">' + esc(S.shop.contact_phone) + "</div>" : "") +
      '</div><div class="cert-title">Theft Protection<br><span>Certificate ' + esc(p.certificate_no) + "</span></div></div>" +
      '<div class="cert-body"><table class="cert-t">' + row("Owner", esc(c.name || "")) + row("Bike", esc([b.brand, b.model].filter(Boolean).join(" ") || bikeName(b)) + (b.model_year ? " (" + esc(b.model_year) + ")" : "")) +
      row("Colour", esc(b.color || "")) + row("Serial number", '<span class="mono">' + esc(b.serial_number || "") + "</span>") +
      row("eRideID passport", '<span class="mono">' + esc(b.passport_code) + "</span>") + row("Distinguishing marks", esc(p.marks || "")) +
      row("Protected", esc(dayLabel(p.starts_on)) + " – " + esc(dayLabel(p.ends_on))) + row("Stickers", p.owner_installed ? "Main sticker + hidden backup sticker, supplied for the owner to put on" : "Tamper-evident main sticker" + (p.hidden_sticker ? " + hidden backup sticker" : "")) + "</table>" +
      '<div class="cert-qr">' + svg + '<div class="small">Scan to check this bike</div></div></div>' +
      '<div class="cert-how"><b>If your bike is stolen:</b> 1) Call the police and get a report number. 2) Call ' + esc(S.shop.name) + (S.shop.contact_phone ? " at " + esc(S.shop.contact_phone) : "") +
      " the same day. We'll mark it stolen: anyone who scans its sticker will see a REPORTED STOLEN warning, and every eRideID shop is alerted if it comes in. Keep this certificate with your receipt.</div>" +
      '<p class="cert-fine">' + (p.owner_installed ? "Bike details provided by the owner; the shop has not inspected this bike. " : "") + 'This is a bike registration and theft-reporting service, not insurance. It does not pay for or guarantee recovery of a stolen bike. Your name and phone number are never shown to people who scan the sticker.</p></div>';
  }
  // Settings: the shop's public kit page on erideid.com (customers buy a kit; money goes to the shop's own checkout link).
  var KIT_URL = "https://erideid.com/kit/?s=";
  function gearCard() {
    return '<div class="card" id="gear"><details><summary><b>🖨 What to buy for stickers</b> <span class="small muted">· printer, ribbon and labels that work with eRideID</span></summary>' +
      '<table class="kv2" style="margin-top:8px">' +
      '<tr><th>Label printer</th><td><b>Zebra GX430t</b> (300 dpi, <b>thermal transfer</b>). Refurbished is fine. The ZD421t, ZD220t or TSC TE200 also work.</td></tr>' +
      '<tr><th>Ribbon</th><td><b>Zebra 5095 resin</b>, part <span class="mono">05095GS06407</span> (2.52″ × 242′, ½″ core). Must say <b>resin</b>, not wax.</td></tr>' +
      '<tr><th>Labels</th><td><b>2″ × 1.25″ polypropylene or polyester, thermal transfer</b>, 1″ core. Paper labels peel and fade outdoors.</td></tr>' +
      '<tr><th>Round labels (optional)</th><td><b>2″ diameter circles, polyester, thermal transfer, 1″ core, gap between labels</b>. Same printer and resin ribbon. Choose "Round labels (2″)" on the print screen. Brands sell these as custom die-cut rolls: ask OnlineLabels or Uline for those exact specs.</td></tr>' +
      '<tr><th>Wallet card</th><td>Card stock on any regular printer, or print the wallet sticker and stick it on the back of a business card.</td></tr>' +
      '<tr><th>Scanner</th><td>Any USB or Bluetooth barcode scanner that reads QR codes, or just use the phone camera (📷 Scan).</td></tr>' +
      '<tr><th>Don\'t buy</th><td><b>Direct thermal</b> printers or labels (they fade in the sun), Brother/Dymo tape makers (expensive, too narrow), and app-only printers like NIIMBOT (can\'t print from eRideID).</td></tr>' +
      '<tr><th>Testing</th><td>A 4″ × 6″ shipping-label printer works for test prints (choose "Shipping-label printer" on the print screen), but those labels fade outdoors.</td></tr></table></details></div>';
  }
  function kitPageCard(owner) {
    var sh = S.shop, offers = Array.isArray(sh.kit_offers) ? sh.kit_offers : [];
    var guess = String(sh.name || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
    if (!offers.length) { var dm = Number(sh.protection_months || 24); offers = [{ label: dm % 12 === 0 ? (dm / 12) + (dm === 12 ? " year" : " years") : dm + " months", price: Number(sh.protection_price || 24.95), months: dm, url: "" }]; }
    var dis = owner ? "" : " disabled";
    var row = function (o, i) {
      o = o || {};
      return '<div class="kitrow"><div class="grid3"><div><label>Offer ' + (i + 1) + ' name</label><input name="label' + i + '" maxlength="40" value="' + esc(o.label || "") + '" placeholder="' + ["1 year", "2 years", "e.g. 3 years"][i] + '"' + dis + '></div>' +
        '<div><label>Price ($)</label><input name="price' + i + '" inputmode="decimal" value="' + esc(o.price === "" || o.price == null ? "" : Number(o.price).toFixed(2)) + '"' + dis + '></div>' +
        '<div><label>Months</label><input name="months' + i + '" inputmode="numeric" value="' + esc(o.months || "") + '"' + dis + '></div></div>' +
        '<label>Checkout link (Square, Stripe or PayPal)</label><input name="url' + i + '" type="url" maxlength="500" value="' + esc(o.url || "") + '" placeholder="https://square.link/u/…"' + dis + '></div>';
    };
    var live = sh.kit_enabled && sh.kit_slug, link = live ? KIT_URL + encodeURIComponent(sh.kit_slug) : "";
    return '<div class="card" id="kitpage"><h2>🌐 Sell kits online</h2>' +
      '<p class="small">Get a page on erideid.com where anyone can buy a Theft Protection kit from you, even as a gift. Make a checkout link for each offer in your own Square, Stripe or PayPal and paste it below: the money goes straight to you. When an order comes in, add the bike, sell the plan with <b>Mail-order or gift kit</b> ticked, then print and mail the stickers, wallet card and install sheet.</p>' +
      (live ? '<p class="banner ok">Your page is live: <a href="' + esc(link) + '" target="_blank" rel="noopener"><b>' + esc(link.replace("https://", "")) + '</b></a> <button class="btn ghost small" type="button" data-action="copykit" data-url="' + esc(link) + '">Copy link</button></p>' +
        '<div class="banner warn"><b>One-time setup so orders arrive here with clean details:</b> in your Square payment link (or Stripe/PayPal), turn on <b>Redirect to a website after checkout</b> and paste <span class="mono">https://erideid.com/register/?s=' + esc(sh.kit_slug) + '</span> <button class="btn ghost small" type="button" data-action="copykit" data-url="https://erideid.com/register/?s=' + esc(sh.kit_slug) + '">Copy</button><br>Buyers then fill in their bike and Crash ID details, and the order shows up in <a href="#/kitorders">Kit orders</a>. You can turn off the custom fields in Square.</div>' : "") +
      '<form data-form="kitpage"><label class="inline"><input type="checkbox" name="enabled"' + (sh.kit_enabled ? " checked" : "") + dis + '> Show my kit page</label>' +
      '<label for="kp-s">Page address</label><div class="row" style="justify-content:flex-start;gap:6px;flex-wrap:nowrap"><span class="small muted" style="white-space:nowrap">erideid.com/kit/?s=</span><input id="kp-s" name="slug" maxlength="40" value="' + esc(sh.kit_slug || guess) + '"' + dis + '></div>' +
      [0, 1, 2].map(function (i) { return row(offers[i], i); }).join("") +
      '<div class="grid3"><div><label for="kp-z">Shop ZIP code</label><input id="kp-z" name="zip" inputmode="numeric" maxlength="5" value="' + esc(sh.kit_zip || "") + '" placeholder="34957"' + dis + '></div>' +
      '<div><label for="kp-c">Town shown to riders</label><input id="kp-c" name="city" maxlength="60" value="' + esc(sh.kit_city || "") + '" placeholder="Jensen Beach, FL"' + dis + '></div>' +
      '<div><label>&nbsp;</label><label class="inline"><input type="checkbox" name="ships"' + (sh.kit_ships ? " checked" : "") + dis + '> We mail kits anywhere in the US</label></div></div>' +
      '<p class="small muted">Riders who search <a href="https://erideid.com/protect/" target="_blank" rel="noopener">erideid.com/protect</a> by ZIP see you when you\'re near them. Tick "mail kits" to also show up for riders with no shop nearby.</p>' +
      '<label for="kp-n">Shipping note (shown on the page)</label><input id="kp-n" name="note" maxlength="300" value="' + esc(sh.kit_note || "") + '" placeholder="e.g. We print and mail kits within 2 business days. Shipping included."' + dis + '>' +
      '<p class="small muted">Leave a checkout link empty and that offer shows a "Call to order" button with your shop phone.</p>' +
      (owner ? '<button class="btn lime" type="submit">Save kit page</button>' : '<p class="small muted">Only the owner can change this.</p>') + "</form></div>";
  }
  // Wallet card: front + back side by side; print on card stock, cut out, fold on the middle line.
  function vWalletCard(id) {
    var p = (S.plans || []).filter(function (x) { return x.id === id; })[0]; if (!p) return notFound();
    var b = bikeById(p.bike_id); if (!b) return notFound();
    return '<div class="row no-print" style="margin-bottom:12px"><h1>Wallet card</h1><span><button class="btn lime" data-action="print">Print</button><a class="btn ghost" href="#/certificate/' + p.id + '">Certificate</a><a class="btn ghost" href="#/bike/' + b.id + '">Back to bike</a></span></div>' +
      walletCardHtml(b, p);
  }
  // Credit-card-size wallet card for a bike. With a plan: Theft Protection + end date; without: Registered.
  function walletCardHtml(b, p) {
    var c = byId(S.customers, b.customer_id) || {};
    var svg = passportQR(b.passport_code, 4, 1);
    var bike = [b.brand, b.model].filter(Boolean).join(" ") || bikeName(b);
    var line = function (k, v) { return v ? '<div class="wc-l"><span>' + k + "</span><b>" + v + "</b></div>" : ""; };
    var phone = S.shop.contact_phone ? esc(S.shop.contact_phone) : "";
    var front = '<div class="wc wc-front"><div class="wc-band"><span class="wc-logo">eRideID</span><span class="wc-tag">' + (p ? "THEFT PROTECTION" : "BIKE PASSPORT") + "</span></div>" +
      '<div class="wc-in">' + line("Owner", esc(c.name || "")) + line("Bike", esc(bike) + (b.color ? " · " + esc(b.color) : "")) +
      line("Serial", '<span class="mono">' + esc(b.serial_number || "—") + "</span>") +
      '<div class="wc-until">' + (p ? "Protected until <b>" + esc(dayLabel(p.ends_on)) + "</b>" : "<b>Registered</b> with eRideID") + "</div>" +
      '<div class="wc-foot"><span>' + esc(S.shop.name) + (phone ? " · " + phone : "") + '</span><span class="mono">' + esc(p ? p.certificate_no : b.passport_code) + "</span></div></div></div>";
    var back = '<div class="wc wc-back"><div class="wc-qr">' + (svg || "") + '<div class="mono wc-code">' + esc(b.passport_code) + "</div></div>" +
      '<div class="wc-help"><b>If your bike is stolen</b><ol><li>Call the police. Get a report number.</li><li>Call ' + esc(S.shop.name) + (phone ? " <b>" + phone + "</b>" : "") + " the same day.</li></ol>" +
      "<p>We mark it stolen: anyone who scans its sticker sees a warning.</p><p class=\"wc-fine\">" + (p && p.owner_installed ? "Details provided by owner. " : "") + "Registration and theft-reporting service, not insurance.</p></div></div>";
    return '<p class="no-print muted small">Print on card stock with your <b>regular printer</b> at 100% size (turn off "fit to page"). Cut around the outside, fold on the dotted line, and glue or laminate. Fits a wallet like a credit card.</p>' +
      '<div class="wc-sheet">' + front + '<div class="wc-fold"></div>' + back + "</div>";
  }
  // Install sheet for mail-order / gift kits: goes in the envelope with the stickers and wallet card.
  function vInstallSheet(id) {
    var p = (S.plans || []).filter(function (x) { return x.id === id; })[0]; if (!p) return notFound();
    var b = bikeById(p.bike_id); if (!b) return notFound();
    var c = byId(S.customers, b.customer_id) || {};
    var shop = esc(S.shop.name), phone = S.shop.contact_phone ? esc(S.shop.contact_phone) : "";
    var bike = [b.brand, b.model].filter(Boolean).join(" ") || bikeName(b);
    var need = []; if (!b.serial_number) need.push("serial number"); if (!b.color) need.push("colour");
    return '<div class="row no-print" style="margin-bottom:12px"><h1>Install sheet</h1><span><button class="btn lime" data-action="print">Print</button><a class="btn ghost" href="#/certificate/' + p.id + '">Certificate</a><a class="btn ghost" href="#/bike/' + b.id + '">Back to bike</a></span></div>' +
      '<p class="no-print muted small">Put this in the envelope with the 2 stickers, the wallet card and the certificate.</p>' +
      '<div class="isheet"><div class="cert-head"><div><div class="cert-shop">' + shop + "</div>" + (phone ? '<div class="small">' + phone + "</div>" : "") + '</div><div class="cert-title">Your Theft Protection kit<br><span>' + esc(p.certificate_no) + " · " + esc(b.passport_code) + "</span></div></div>" +
      "<p>" + (c.name ? "Hi " + esc(c.name.split(" ")[0]) + ", y" : "Y") + "our " + esc(bike) + " is registered with eRideID and protected until <b>" + esc(dayLabel(p.ends_on)) + "</b>. Put the stickers on today: they only help if they're on.</p>" +
      '<ol class="isteps"><li><b>Clean the spot.</b> Wipe it with rubbing alcohol and let it dry. Stickers don\'t stick to dirt, wax or wet paint. Best between 50°F and 100°F.</li>' +
      "<li><b>Big sticker: where it's seen.</b> On the top tube or seat tube, on a flat smooth area away from cables. Press hard from the middle out for 30 seconds. It's a warning to thieves and lets anyone scan it.</li>" +
      "<li><b>Small sticker: hidden.</b> Somewhere a thief won't look: under the seat, inside the battery tray, under the motor cover or under the bottom bracket. If the big sticker is peeled off, this one still proves it's your bike.</li>" +
      "<li><b>Helmet sticker (if included): on the back of the helmet.</b> In a crash it opens the same page" + (b.crash_public ? ", with a button to call " + esc(b.crash_contact_name || "your emergency contact") : ". Want a \"Call my emergency contact\" button on it? Text us who to call") + ".</li>" +
      "<li><b>Scan it.</b> Point your phone camera at the big sticker. You should see your bike's page with \"Registered\" and \"Theft Protection\".</li>" +
      (need.length ? "<li><b>Send us your bike's " + need.join(" and ") + ".</b> Text a photo of the serial number (usually stamped under the bottom bracket, where the pedals meet) " + (phone ? "to <b>" + phone + "</b>" : "to " + shop) + ". It's what police use to match a bike to its owner.</li>" : "") + "</ol>" +
      '<div class="cert-how"><b>If your bike is stolen:</b> 1) Call the police and get a report number. 2) Call ' + shop + (phone ? " at " + phone : "") + " the same day. We mark it stolen: anyone who scans its sticker sees a REPORTED STOLEN warning, and every eRideID shop is alerted if it comes in.</div>" +
      '<p class="cert-fine">Keep the wallet card with you and the certificate with your receipt. This is a bike registration and theft-reporting service, not insurance. It does not pay for or guarantee recovery of a stolen bike. Your name and phone number are never shown to people who scan the sticker.</p></div>';
  }
  function theftCard(b) {
    var th = theftOf(b.id), tips = (S.tips || []).filter(function (t) { return t.bike_id === b.id; });
    var unread = tips.filter(function (t) { return !t.read_at; }).length;
    var tipsHtml = tips.length ? "<h3>Messages from people who scanned the sticker" + (unread ? ' <span class="pill stolen">' + unread + " new</span>" : "") + "</h3>" + tipList(tips) +
      (unread ? '<button class="btn ghost small" data-action="tipsread">Mark messages read</button>' : "") : "";
    if (th) {
      return '<div class="card theft on"><h2>⚠ Reported stolen</h2><p>Reported ' + esc(when(th.reported_at)) + (th.police_report ? " · police report <b>" + esc(th.police_report) + "</b>" : " · no police report number yet") + "</p>" +
        '<p><a class="btn small" href="/p/?c=' + encodeURIComponent(b.passport_code) + '" target="_blank" rel="noopener">📣 Share stolen alert</a> <span class="small muted">Opens the sticker page: tap <b>Share stolen alert</b> and send the picture to the owner to post in local Facebook groups and Nextdoor.</span></p>' +
        (th.note ? "<p>" + esc(th.note) + "</p>" : "") +
        '<p class="small">Anyone who scans the sticker now sees a red <b>REPORTED STOLEN</b> warning, and any eRideID shop that scans it or types the serial number is warned. Owner details are never shown.</p>' +
        '<form data-form="recovered" data-id="' + b.id + '"><label>Recovered? Add a note (optional)</label><input name="note" maxlength="1000" placeholder="e.g. Found by police on 5th St"><button class="btn lime" type="submit">Mark recovered</button></form>' + tipsHtml + "</div>";
    }
    return '<div class="card theft"><details><summary><b>Theft protection</b> <span class="small muted">· report this bike stolen</span></summary>' +
      '<p class="small">If the owner says it was stolen: anyone who scans the sticker sees <b>REPORTED STOLEN</b>, and every eRideID shop is warned if it scans the sticker or types this serial number' + (b.serial_number ? "" : " (add the serial number above so the serial check works)") + ".</p>" +
      '<form data-form="reportstolen" data-id="' + b.id + '"><div class="grid2"><div><label>Police report number</label><input name="police" maxlength="80" placeholder="Optional, but ask the owner for it"></div>' +
      '<div><label>Note (where/when, distinguishing marks)</label><input name="note" maxlength="1000"></div></div><button class="btn danger" type="submit">Report stolen</button></form></details>' + tipsHtml + "</div>";
  }
  // Shortcuts into the Tech library for this vehicle (and ticket, so findings can be added to it).
  function techLinks(b, ticketId) {
    var t = ticketId ? "ticket=" + encodeURIComponent(ticketId) : "";
    var q = function (extra) { var x = [t, extra].filter(Boolean).join("&"); return x ? "?" + x : ""; };
    return '<div class="row no-print" style="justify-content:flex-start;flex-wrap:wrap">' +
      '<a class="btn small" href="#/library/diagnose' + q() + '">Guided diagnosis</a>' +
      '<a class="btn ghost small" href="#/library/codes' + q(b && b.drive_system ? "sys=" + encodeURIComponent(b.drive_system) : "") + '">Error codes' + (b && b.drive_system ? " (" + esc(driveName(b.drive_system)) + ")" : "") + "</a>" +
      '<a class="btn ghost small" href="#/library/recalls' + q(b && b.brand ? "s=" + encodeURIComponent(b.brand) : "") + '">Recall check' + (b && b.brand ? " (" + esc(b.brand) + ")" : "") + "</a>" +
      (ticketId ? '<button class="btn ghost small" type="button" data-action="libchecklist" data-ticket="' + esc(ticketId) + '" data-kind="' + (b && b.vehicle_type === "escooter" ? "escooter" : "ebike") + '">Add ' + (b && b.vehicle_type === "escooter" ? "scooter" : "e-bike") + " checklist to findings</button>" : "") +
      '<a class="btn ghost small" href="#/library' + q() + '">Tech library</a></div>';
  }

  // Label sizes. "zebra" = one 2" x 1.25" label per page (Zebra / any thermal label printer); "sheet" = regular printer.
  // 2" round sticker: QR in the middle, message around the ring. kind: main | helmet | mini | activate. code is already escaped.
  function roundLabel(kind, svg, code) {
    var ring = { main: "SCAN IF STOLEN · eRideID · REGISTERED BIKE ·", helmet: "IN A CRASH? SCAN ME · EMERGENCY CONTACT ·", mini: "eRideID · SCAN TO CHECK THIS BIKE ·", activate: "SCAN TO ACTIVATE · THEFT PROTECTION + CRASH ID ·" }[kind] || "eRideID ·";
    return '<div class="rwrap"><div class="rl' + (kind === "mini" ? " rmini" : "") + '"><svg class="rring" viewBox="0 0 200 200" aria-hidden="true"><defs><path id="rp' + kind + '" d="M100,100 m0,-82 a82,82 0 1,1 0,164 a82,82 0 1,1 0,-164"></path></defs>' +
      '<circle cx="100" cy="100" r="97" fill="none" stroke="#000" stroke-width="2"></circle>' +
      '<text font-family="Arial, Helvetica, sans-serif" font-weight="800" font-size="' + (kind === "activate" ? 13.5 : 15) + '" fill="#000"><textPath href="#rp' + kind + '" startOffset="0" textLength="508" lengthAdjust="spacing">' + esc(ring) + "</textPath></text></svg>" +
      '<div class="rq">' + svg + '</div><div class="rc">' + code + "</div></div></div>";
  }
  function setLabelPage(css) {
    var el = document.getElementById("lblpage");
    if (!el) { el = document.createElement("style"); el.id = "lblpage"; document.head.appendChild(el); }
    el.textContent = css || "";
  }
  function vLabel(id, q) {
    var b = bikeById(id); if (!b) return notFound();
    q = q || {};
    var kind = { main: "main", mini: "mini", helmet: "helmet", wallet: "wallet" }[q.size] || "all";
    var printer = q.printer || (function () { try { return localStorage.getItem("ebp.labelPrinter"); } catch (e) { return null; } })() || "zebra";
    if (printer !== "sheet" && printer !== "ship" && printer !== "round") printer = "zebra";
    try { localStorage.setItem("ebp.labelPrinter", printer); } catch (e) {}
    if (printer === "round" && kind === "wallet") kind = "all";
    var svg = passportQR(b.passport_code, 5, 1);
    svg = svg || '<p class="banner err">QR library did not load.</p>';
    var link = function (k, p) { return "#/label/" + id + "?size=" + k + "&printer=" + p; };
    var tab = function (k, txt) { return '<a class="btn' + (kind === k ? "" : " ghost") + ' small" href="' + link(k, printer) + '">' + txt + "</a>"; };
    var ptab = function (p, txt) { return '<a class="btn' + (printer === p ? "" : " ghost") + ' small" href="' + link(kind, p) + '">' + txt + "</a>"; };
    var tabs = '<div class="row no-print" style="justify-content:flex-start;margin-bottom:6px">' + tab("all", "All 4") + tab("main", "Main sticker") + tab("mini", "Hidden mini sticker") + tab("helmet", "Helmet sticker") + tab("wallet", printer === "zebra" ? "Wallet sticker" : "Wallet card") + (function () { var pl = activePlan(id); return pl ? '<a class="btn ghost small" href="#/certificate/' + pl.id + '">Certificate</a>' : ""; })() + "</div>" +
      '<div class="row no-print" style="justify-content:flex-start;margin-bottom:8px"><span class="small muted">Printer:</span>' + ptab("zebra", "Label printer (2″ × 1.25″)") + ptab("ship", "Shipping-label printer (4″ × 6″)") + ptab("round", "Round labels (2″)") + ptab("sheet", "Regular printer") + "</div>";
    var plan = activePlan(id);
    if (kind === "wallet" && printer === "ship") {
      setLabelPage("@page{size:4in 6in;margin:0}");
      return '<div class="row no-print" style="margin-bottom:12px"><h1>Wallet card</h1><span><button class="btn lime" data-action="print">Print</button><a class="btn ghost" href="#/bike/' + id + '">Back to bike</a></span></div>' + tabs +
        '<p class="no-print muted small">Front (with the owner\'s name) on top, back below, both on one 4″ × 6″ label. Cut them out and stick them back to back on a blank or business card. Paper size <b>4 × 6 in</b>, margins <b>None</b>, scale <b>100%</b>.</p>' +
        '<div class="wc4x6">' + walletCardHtml(b, plan) + "</div>";
    }
    if (kind === "wallet" && printer === "sheet") {
      setLabelPage("");
      return '<div class="row no-print" style="margin-bottom:12px"><h1>Wallet card</h1><span><button class="btn lime" data-action="print">Print</button><a class="btn ghost" href="#/bike/' + id + '">Back to bike</a></span></div>' + tabs + walletCardHtml(b, plan);
    }
    var help = {
      wallet: "Stick it on the back of one of your business cards: the owner keeps it in their wallet with the bike's serial number, QR code and your phone number.",
      all: "Prints all 4 in one go" + (printer === "ship" ? " on one 4″ × 6″ label: main sticker, hidden mini sticker, helmet sticker and the wallet sticker." : printer === "zebra" ? ", one per label: main sticker, hidden mini sticker, helmet sticker and the wallet sticker (stick it on the back of your business card)." : " on one sheet: the 3 stickers and the fold-over wallet card.") + " Main: top tube or seat tube, where it's seen. Mini: hidden (under the seat, battery tray or bottom bracket). Helmet: back of the rider's helmet" + (b.crash_public ? "." : ' (turn on <a href="#/bike/' + id + '">Crash ID</a> so it shows the emergency-contact button).') + "",
      main: "Put it where it's seen (top tube or seat tube). Anyone can scan it with a phone camera: they see the bike is registered, or a red STOLEN warning if it's been reported, and can message your shop. Owner details are never shown.",
      mini: "Same passport code, QR only. Hide it where a thief won't look: under the seat, inside the battery tray, under the motor cover or under the bottom bracket. If the main sticker is peeled off, this one still proves whose bike it is. Trim around the QR with scissors if you need it smaller.",
      helmet: "Goes on the back of the rider's helmet. In a crash the rider and bike can end up apart: this sticker opens the same page, with the <b>Call emergency contact</b> button" + (b.crash_public ? "" : ' <b>once you turn on Crash ID</b> on the <a href="#/bike/' + id + '">bike page</a>') + "."
    }[kind];
    var buy = '<p class="no-print small muted">Not sure what printer or labels to buy? See <a href="#/settings">Settings → What to buy for stickers</a>.</p>';
    var tips = buy + (printer === "round" ? '<p class="no-print small muted">For <b>2″ round die-cut labels</b> on your label printer. In the print window: paper size <b>2 × 2 in</b>, margins <b>None</b>, scale <b>100%</b>. One sticker per label. "All" prints the main, hidden and helmet stickers (the wallet sticker isn\'t round: print it from the 2″ × 1.25″ tab).</p>' : printer === "ship" ? '<p class="no-print small muted">All 4 print together on <b>one 4″ × 6″ label</b>. Cut them apart with scissors. In the print window choose your label printer, paper size <b>4 × 6 in</b>, margins <b>None</b>, scale <b>100%</b>. Shipping labels are usually heat-sensitive paper that fades in the sun: fine for testing or indoor use, not for bikes.</p>' : printer === "zebra" ? '<p class="no-print small muted">In the print window choose your Zebra, paper size <b>2 × 1.25 in</b>, margins <b>None</b>, scale <b>100%</b>. One sticker prints per label.</p>' : '<p class="no-print small muted">Prints at true size on regular paper. Use sticker paper and cut it out.</p>');
    var code = esc(b.passport_code), html;
    var one = function (k) {
      var save = kind; kind = k;
      var h = build(); kind = save; return h;
    };
    var build = function () {
    var html;
    if (printer === "round") return roundLabel(kind, svg, code);
    if (printer === "zebra" || printer === "ship") {
      if (kind === "wallet") {
        var cw = byId(S.customers, b.customer_id) || {}, bk = [b.brand, b.model].filter(Boolean).join(" ") || bikeName(b);
        html = '<div class="zl zw"><div class="q">' + svg + '</div><div class="t"><div class="zr">' + (plan ? "THEFT PROTECTION" : "eRideID PASSPORT") + "</div>" +
          (plan ? '<div class="zs"><b>Until ' + esc(dayLabel(plan.ends_on)) + "</b></div>" : "") +
          '<div class="zs"><b>' + esc(bk) + "</b>" + (b.color ? " · " + esc(b.color) : "") + "</div>" +
          '<div class="zs">Serial <b>' + esc(b.serial_number || "—") + "</b></div>" + (cw.name ? '<div class="zs">' + esc(cw.name) + "</div>" : "") +
          '<div class="zs zst">Stolen? Call ' + esc(S.shop.name) + (S.shop.contact_phone ? " " + esc(S.shop.contact_phone) : "") + "</div>" +
          '<div class="zc">' + code + "</div></div></div>";
      }
      else if (kind === "mini") html = '<div class="zl mini"><div class="q">' + svg + '</div><div class="zc">' + code + "</div></div>";
      else if (kind === "helmet") html = '<div class="zl"><div class="q">' + svg + '</div><div class="t"><div class="zh">IN A<br>CRASH?</div><div class="zh2">SCAN ME</div><div class="zs">Emergency contact</div><div class="zc">' + code + "</div></div></div>";
      else html = '<div class="zl"><div class="q">' + svg + '</div><div class="t"><div class="zb">eRideID</div><div class="zr">REGISTERED</div><div class="zs">Stolen bikes are reported. Scan to check.</div><div class="zc">' + code + '</div><div class="zs zshop">' + esc(S.shop.name) + "</div></div></div>";
      html = '<div class="zwrap">' + html + "</div>";
    } else {
      if (kind === "mini") html = '<div class="label mini"><div class="qr">' + svg + '</div><div class="code">' + code + "</div></div>";
      else if (kind === "helmet") html = '<div class="label helmet"><div class="hl-top">IN A CRASH?<br>SCAN ME</div><div style="width:1.1in;margin:0 auto">' + svg + '</div><div class="code">' + code + "</div></div>";
      else html = '<div class="label"><div class="lbrand">eRideID · REGISTERED</div><div style="width:1.6in;margin:0 auto">' + svg + '</div><div class="code">' + code + '</div><div class="small">Stolen bikes are reported · scan to check</div><div class="small">' + esc(S.shop.name) + "</div></div>";
    }
    return html;
    };
    setLabelPage(printer === "zebra" ? "@page{size:2in 1.25in;margin:0}" : printer === "ship" ? "@page{size:4in 6in;margin:0}" : printer === "round" ? "@page{size:2in 2in;margin:0}" : "");
    html = kind === "all" ? '<div class="lblset ' + printer + '">' + one("main") + one("mini") + one("helmet") + (printer !== "sheet" && printer !== "round" ? one("wallet") : "") + "</div>" + (printer === "sheet" ? walletCardHtml(b, plan) : "") : build();
    if (printer === "ship" && kind !== "all") html = '<div class="lblset ship">' + html + "</div>";
    var title = { all: "Print stickers", main: "Main sticker", mini: "Hidden mini sticker", helmet: "Helmet sticker", wallet: "Wallet sticker" }[kind];
    return '<div class="row no-print" style="margin-bottom:12px"><h1>' + title + '</h1><span><button class="btn lime" data-action="print">' + (kind === "all" ? (printer === "round" ? "Print all 3" : "Print all 4") : "Print label") + '</button><a class="btn ghost" href="#/bike/' + id + '">Back to bike</a></span></div>' + tabs + '<p class="no-print muted small">' + help + "</p>" + tips + html;
  }

  /* ----- inventory ----- */
  function vInventory(q) {
    var term = (q.s || "").toLowerCase();
    var list = S.items.filter(function (i) { return q.archived === "1" || !i.archived_at; }).filter(function (i) {
      return !term || [i.name, i.sku, i.supplier].join(" ").toLowerCase().indexOf(term) !== -1;
    }).filter(function (i) { return q.low !== "1" || L.isLowStock(i); }).sort(function (a, b) { return a.name.localeCompare(b.name); });
    return '<div class="row" style="margin-bottom:12px"><h1>Inventory</h1><span><button class="btn ghost" data-action="export" data-what="inventory">Export items</button><button class="btn ghost" data-action="export" data-what="movements">Export stock history</button></span></div>' +
      '<div class="card"><h2>Add stock item</h2><form data-form="additem"><div class="grid3"><div><label>Name *</label><input name="name" maxlength="200" required></div><div><label>SKU</label><input name="sku" maxlength="60"></div>' +
      '<div><label>Supplier</label><input name="supplier" maxlength="120"></div><div><label>Cost each ($)</label><input name="cost" inputmode="decimal" placeholder="0.00"></div>' +
      '<div><label>Sale price each ($)</label><input name="sale_price" inputmode="decimal" placeholder="0.00"></div><div><label>Starting quantity</label><input name="qty_on_hand" inputmode="decimal" value="0"></div>' +
      '<div><label>Reorder when at or below</label><input name="low_stock_threshold" inputmode="decimal" value="0"></div></div><button class="btn lime" type="submit">Save item</button></form></div>' +
      '<div class="card"><form data-form="invfilter" class="row" style="justify-content:flex-start"><div style="flex:1 1 260px"><label for="if">Find</label><input id="if" name="s" type="search" value="' + esc(q.s || "") + '" placeholder="name, SKU, supplier"></div>' +
      '<label class="inline"><input type="checkbox" name="low"' + (q.low === "1" ? " checked" : "") + '> Low stock only</label><label class="inline"><input type="checkbox" name="archived"' + (q.archived === "1" ? " checked" : "") + "> Show archived</label></form>" +
      (list.length ? '<div class="tablewrap"><table><thead><tr><th>Item</th><th>SKU</th><th>Supplier</th><th class=num>Cost</th><th class=num>Price</th><th class=num>On hand</th></tr></thead><tbody>' + list.map(function (i) {
        return '<tr class="click" data-href="#/item/' + i.id + '"><td><a href="#/item/' + i.id + '">' + esc(i.name) + "</a>" + (i.archived_at ? ' <span class="pill e-superseded">archived</span>' : "") + '</td><td class="mono small">' + esc(i.sku || "") + "</td><td>" + esc(i.supplier || "") +
          '</td><td class="num">' + money(i.cost) + '</td><td class="num">' + money(i.sale_price) + '</td><td class="num' + (L.isLowStock(i) ? " low" : "") + '">' + qty(i.qty_on_hand) + "</td></tr>";
      }).join("") + "</tbody></table></div>" : '<div class="empty">No stock items' + (term ? " match." : " yet.") + "</div>") + "</div>";
  }

  var MV = null;
  async function loadMovements(itemId) {
    MV = await run(sb.from("inventory_movements").select("*").eq("inventory_item_id", itemId).order("created_at", { ascending: false }).limit(500));
  }
  function vItem(id) {
    var i = byId(S.items, id); if (!i) return notFound();
    var REASON = { initial: "Starting count", receive: "Received", adjust: "Count correction", consume: "Used on ticket" };
    return '<div class="row" style="margin-bottom:12px"><h1>' + esc(i.name) + (i.archived_at ? ' <span class="pill e-superseded">archived</span>' : "") + '</h1><a class="btn ghost" href="#/inventory">Back to inventory</a></div>' +
      '<div class="grid2"><div class="card"><h2>Details</h2><form data-form="edititem" data-id="' + id + '"><label>Name *</label><input name="name" maxlength="200" value="' + esc(i.name) + '" required>' +
      '<div class="grid2"><div><label>SKU</label><input name="sku" maxlength="60" value="' + esc(i.sku || "") + '"></div><div><label>Supplier</label><input name="supplier" maxlength="120" value="' + esc(i.supplier || "") + '"></div>' +
      '<div><label>Cost each ($)</label><input name="cost" inputmode="decimal" value="' + esc(i.cost) + '"></div><div><label>Sale price each ($)</label><input name="sale_price" inputmode="decimal" value="' + esc(i.sale_price) + '"></div>' +
      '<div><label>Reorder at</label><input name="low_stock_threshold" inputmode="decimal" value="' + esc(i.low_stock_threshold) + '"></div></div>' +
      '<button class="btn" type="submit">Save</button> <button class="btn ghost" type="button" data-action="archive" data-table="inventory_items" data-id="' + id + '" data-on="' + (i.archived_at ? "0" : "1") + '">' + (i.archived_at ? "Restore" : "Archive") + "</button></form></div>" +
      '<div class="card"><h2>On hand: <span class="' + (L.isLowStock(i) ? "low" : "") + '" id="onhand">' + qty(i.qty_on_hand) + "</span></h2>" +
      '<form data-form="receive" data-id="' + id + '"><label>Receive stock (add)</label><div class="row" style="justify-content:flex-start"><input name="qty" inputmode="decimal" style="width:110px" placeholder="Qty" required><input name="note" maxlength="300" style="flex:1 1 160px" placeholder="Note, e.g. PO or invoice #"><button class="btn lime" type="submit">Receive</button></div></form>' +
      '<form data-form="adjust" data-id="' + id + '"><label>Correct the count (+ or −)</label><div class="row" style="justify-content:flex-start"><input name="qty" inputmode="decimal" style="width:110px" placeholder="e.g. -2" required><input name="note" maxlength="300" style="flex:1 1 160px" placeholder="Reason (required)" required><button class="btn" type="submit">Adjust</button></div></form>' +
      '<p class="small muted">Counts only change here or when a ticket takes parts, so the history below always adds up.</p></div></div>' +
      '<div class="card"><h2>Stock history</h2>' + (MV && MV.length ? "<table><thead><tr><th>When</th><th>What</th><th class=num>Change</th><th class=num>After</th><th>Note</th></tr></thead><tbody>" + MV.map(function (m) {
        var t = m.ticket_id ? byId(S.tickets, m.ticket_id) : null;
        return "<tr><td class=small>" + when(m.created_at) + "</td><td>" + esc(REASON[m.reason] || m.reason) + (t ? ' <a href="#/ticket/' + t.id + '">#' + t.ticket_number + "</a>" : "") + '</td><td class="num">' + (Number(m.delta) > 0 ? "+" : "") + qty(m.delta) +
          '</td><td class="num">' + (m.qty_after == null ? "" : qty(m.qty_after)) + "</td><td>" + esc(m.note || "") + "</td></tr>";
      }).join("") + "</tbody></table>" : '<div class="empty">No stock changes yet.</div>') + "</div>";
  }

  /* ----- settings ----- */
  var SET = null;
  async function loadSettings() {
    SET = { members: [], code: null };
    try { SET.members = await rpc("list_shop_members", { p_shop: S.shop.id }); } catch (e) { SET.err = friendly(e); }
    if (S.role === "owner") { try { SET.code = await rpc("get_join_code", { p_shop: S.shop.id }); } catch (e) {} }
    await checkNotify();
  }
  // Is texting/email switched on? (asks the sending service; it never reveals keys)
  async function checkNotify() {
    if (S.notify && S.notify.checked && Date.now() - S.notify.at < 300000) return;
    try { var r = await sb.functions.invoke("notify", { method: "GET" }); S.notify = { checked: true, at: Date.now(), sms: !!(r.data && r.data.sms), email: !!(r.data && r.data.email) }; }
    catch (e) { S.notify = { checked: false, at: Date.now() }; }
  }
  /* ---------------- billing ---------------- */
  var PRICE = { month: 39, year: 390 };
  function daysLeft(ts) { return Math.max(0, Math.ceil((new Date(ts) - Date.now()) / 86400000)); }
  function payLink(kind) {
    var base = kind === "year" ? cfg.PAYMENT_LINK_YEARLY : cfg.PAYMENT_LINK_MONTHLY;
    if (!base || /YOUR-/.test(base)) return "";
    return base + (base.indexOf("?") === -1 ? "?" : "&") + "client_reference_id=" + encodeURIComponent(S.shop.id) + "&prefilled_email=" + encodeURIComponent(S.user.email || "");
  }
  function portalLink() {
    var base = cfg.BILLING_PORTAL_URL; if (!base || /YOUR-/.test(base)) return "";
    return base + (base.indexOf("?") === -1 ? "?" : "&") + "prefilled_email=" + encodeURIComponent(S.user.email || "");
  }
  function billingBanner() {
    var b = S.billing;
    if (S.shop.is_demo) {
      var dl = b && b.demo_ends_at ? daysLeft(b.demo_ends_at) : null;
      return '<div class="banner demo"><b>DEMO SHOP.</b> Practice data only' + (b && !b.writable ? ": this demo has expired and is now read-only." : dl != null ? ", editable for " + dl + " more day" + (dl === 1 ? "" : "s") + "." : ".") +
        ' Switch to your real shop in <a href="#/settings">Settings</a>.</div>';
    }
    if (!b) return "";
    if (b.plan_status === "suspended") return '<div class="banner err" role="alert"><b>This shop is suspended.</b> Records are read-only. Contact eRideID to restore access.</div>';
    if (!b.writable) return '<div class="banner err" role="alert"><b>Read-only.</b> ' + (b.plan_status === "trial" ? "Your free trial has ended." : "Your subscription isn't active.") +
      ' You can still view, print and export everything. <a class="btn small" href="#/settings">Subscribe to keep working</a></div>';
    if (b.plan_status === "past_due") return '<div class="banner demo" role="alert"><b>Payment problem.</b> Your last payment didn\'t go through. ' +
      (portalLink() ? '<a class="btn small" href="' + esc(portalLink()) + '" target="_blank" rel="noopener">Update card</a>' : 'Update your card in <a href="#/settings">Settings → Billing</a>.') + "</div>";
    if (b.plan_status === "trial") { var d = daysLeft(b.trial_ends_at); return '<div class="banner pilot"><b>Free trial: ' + d + " day" + (d === 1 ? "" : "s") + ' left.</b> $39/month or $390/year after that. <a href="#/settings">Subscribe</a></div>'; }
    return "";
  }
  function billingCard() {
    var b = S.billing; if (!b || S.shop.is_demo) return "";
    var owner = S.role === "owner";
    var st = { trial: "Free trial", active: "Active", past_due: "Payment problem", canceled: "Canceled", suspended: "Suspended", comped: "Free (complimentary)" }[b.plan_status] || b.plan_status;
    var lines = "<div>Status</div><div><b>" + esc(st) + "</b>" + (b.writable ? "" : ' <span class="pill s-cancelled">read-only</span>') + "</div>";
    if (b.plan_status === "trial") lines += "<div>Trial ends</div><div>" + day(b.trial_ends_at) + " (" + daysLeft(b.trial_ends_at) + " days)</div>";
    if (b.plan_interval) lines += "<div>Plan</div><div>" + (b.plan_interval === "year" ? "$390 / year" : "$39 / month") + "</div>";
    if (b.current_period_end && b.plan_status !== "canceled") lines += "<div>Renews</div><div>" + day(b.current_period_end) + "</div>";
    var html = '<div class="card" id="billing"><h2>Billing</h2><div class="kv">' + lines + "</div>";
    if (b.plan_status === "comped") return html + '<p class="small muted">This shop is free. Nothing to pay.</p></div>';
    var showBuy = !b.has_subscription || b.plan_status === "canceled";
    if (showBuy) {
      if (!owner) html += '<p class="small muted" style="margin-top:12px">Ask the shop owner to subscribe in Settings → Billing.</p>';
      else if (!payLink("month")) html += '<p class="banner err small" style="margin-top:12px">Online payment isn\'t switched on yet. Contact eRideID to subscribe.</p>';
      else html += '<p style="margin-top:12px"><a class="btn lime" href="' + esc(payLink("month")) + '">Subscribe: $39 / month</a> ' +
        (payLink("year") ? '<a class="btn" href="' + esc(payLink("year")) + '">$390 / year (2 months free)</a>' : "") + "</p>" +
        '<p class="small muted">Secure checkout by Stripe. Your shop unlocks as soon as payment goes through. Cancel any time.</p>';
    } else if (owner && portalLink()) {
      html += '<p style="margin-top:12px"><a class="btn ghost" href="' + esc(portalLink()) + '" target="_blank" rel="noopener">Manage billing (card, invoices, cancel)</a></p>' +
        '<p class="small muted">Opens Stripe. Sign in with the email you paid with.</p>';
    }
    return html + "</div>";
  }

  /* ---------------- admin (software owner only) ---------------- */
  var ADM = null;
  async function loadAdmin() {
    ADM = { shops: [], reqs: [], errors: [], err: null };
    try { ADM.shops = await rpc("admin_overview"); ADM.reqs = await rpc("admin_access_requests"); } catch (e) { ADM.err = friendly(e); }
    try { ADM.errors = await rpc("admin_errors", { p_limit: 100 }); } catch (e) { ADM.errors = []; }
  }
  function vAdmin(q) {
    if (!S.isAdmin) return notFound();
    if (ADM && ADM.err) return '<div class="card banner err">' + esc(ADM.err) + "</div>";
    var showDemo = q.demo === "1";
    var real = ADM.shops.filter(function (x) { return !x.is_demo; });
    var list = ADM.shops.filter(function (x) { return showDemo || !x.is_demo; });
    var paying = real.filter(function (x) { return x.plan_status === "active" || x.plan_status === "past_due"; });
    var mrr = paying.reduce(function (sum, x) { return sum + (x.plan_interval === "year" ? PRICE.year / 12 : PRICE.month); }, 0);
    var trials = real.filter(function (x) { return x.plan_status === "trial" && x.writable; }).length;
    var locked = real.filter(function (x) { return !x.writable; }).length;
    var newReqs = ADM.reqs.filter(function (x) { return x.status === "new"; }).length;
    var STATUS = { trial: "Trial", active: "Active (paying)", past_due: "Payment problem", canceled: "Canceled", suspended: "Suspended", comped: "Free (comped)" };
    return '<div class="row" style="margin-bottom:12px"><h1>Admin</h1><span class="small muted">Only you can see this page.</span></div>' +
      '<div class="stats"><div class="stat"><span class="muted small">Paying shops</span><b>' + paying.length + '</b></div>' +
      '<div class="stat"><span class="muted small">Monthly revenue (est.)</span><b>$' + Math.round(mrr).toLocaleString() + '</b></div>' +
      '<div class="stat"><span class="muted small">On free trial</span><b>' + trials + '</b></div>' +
      '<div class="stat' + (locked ? " alert" : "") + '"><span class="muted small">Read-only (not paying)</span><b>' + locked + '</b></div>' +
      '<div class="stat"><span class="muted small">Shops total</span><b>' + real.length + '</b></div>' +
      '<a class="stat' + (newReqs ? " alert" : "") + '" href="#requests"><span class="muted small">New access requests</span><b>' + newReqs + "</b></a></div>" +
      '<div class="card"><div class="row"><h2>Shops</h2><label class="inline"><input type="checkbox" data-action-change="admindemo"' + (showDemo ? " checked" : "") + "> Show demo shops</label></div>" +
      (list.length ? '<div class="tablewrap"><table><thead><tr><th>Shop</th><th>Owner</th><th>Status</th><th>Trial ends / renews</th><th class=num>Staff</th><th class=num>Customers</th><th class=num>Tickets (open)</th><th>Last activity</th><th>Joined</th><th>Change</th></tr></thead><tbody>' +
        list.map(function (x) {
          var dates = x.plan_status === "trial" ? day(x.trial_ends_at) + " (" + daysLeft(x.trial_ends_at) + "d)" : x.current_period_end ? day(x.current_period_end) + (x.plan_interval ? " · " + x.plan_interval + "ly" : "") : x.plan_interval ? x.plan_interval + "ly" : "—";
          return "<tr><td><b>" + esc(x.name) + "</b>" + (x.is_demo ? ' <span class="pill e-draft">demo</span>' : "") + (x.has_subscription ? ' <span class="pill e-approved">Stripe</span>' : "") + "</td><td>" +
            (x.owner_email ? '<a href="mailto:' + esc(x.owner_email) + '">' + esc(x.owner_email) + "</a>" : "—") + "</td><td>" +
            '<span class="pill ' + (x.writable ? (x.plan_status === "trial" ? "e-pending" : "e-approved") : "s-cancelled") + '">' + esc(STATUS[x.plan_status] || x.plan_status) + "</span>" + (x.writable ? "" : ' <span class="small muted">read-only</span>') +
            "</td><td class=small>" + dates + '</td><td class="num">' + x.staff + '</td><td class="num">' + x.customers + '</td><td class="num">' + x.tickets + " (" + x.open_tickets + ")</td><td class=small>" + (x.last_activity ? day(x.last_activity) : "—") + "</td><td class=small>" + day(x.created_at) + "</td>" +
            '<td><select aria-label="Change status for ' + esc(x.name) + '" data-action-change="adminstatus" data-shop="' + x.shop_id + '"><option value="">Change…</option>' +
            '<option value="extend14">Extend trial +14 days</option><option value="comped">Make free (comped)</option><option value="suspended">Suspend (read-only)</option><option value="active">Mark active (paid outside Stripe)</option><option value="canceled">Mark canceled</option></select></td></tr>';
        }).join("") + "</tbody></table></div>" : '<div class="empty">No shops yet.</div>') +
      '<p class="small muted">Paying status updates automatically from Stripe. Use "Change" for exceptions: extending a trial, giving a shop free access, or suspending one. Admins can\'t open other shops\' customer records.</p></div>' +
      '<div class="card" id="requests"><h2>Access requests from erideid.com</h2>' +
      (ADM.reqs.length ? '<div class="tablewrap"><table><thead><tr><th>Date</th><th>Shop</th><th>Contact</th><th>City</th><th>Repairs/wk</th><th>Message</th><th>Status</th></tr></thead><tbody>' +
        ADM.reqs.map(function (q2) {
          return "<tr><td class=small>" + day(q2.created_at) + "</td><td><b>" + esc(q2.shop_name) + "</b></td><td>" + esc(q2.contact_name || "") + '<br><a href="mailto:' + esc(q2.email) + '">' + esc(q2.email) + "</a>" + (q2.phone ? "<br>" + esc(q2.phone) : "") +
            "</td><td>" + esc(q2.city || "") + "</td><td>" + esc(q2.weekly_repairs || "") + '</td><td class="small">' + esc(q2.message || "") + "</td>" +
            '<td><select aria-label="Request status" data-action-change="reqstatus" data-id="' + q2.id + '">' + ["new", "contacted", "onboarded", "declined"].map(function (o) { return '<option value="' + o + '"' + (o === q2.status ? " selected" : "") + ">" + o[0].toUpperCase() + o.slice(1) + "</option>"; }).join("") + "</select></td></tr>";
        }).join("") + "</tbody></table></div>" : '<div class="empty">No requests yet.</div>') + "</div>" + adminErrors();
  }
  function adminErrors() {
    var e = ADM.errors || [], day7 = Date.now() - 7 * 864e5;
    var recent = e.filter(function (x) { return new Date(x.created_at).getTime() > day7; }).length;
    return '<div class="card" id="errors"><h2>App errors <span class="small muted">' + recent + " in the last 7 days</span></h2>" +
      '<p class="small muted">Crashes and failed saves reported by shops\' browsers. No customer data is sent: only the error, the screen and the browser.</p>' +
      (e.length ? '<div class="tablewrap"><table><thead><tr><th>When</th><th>Shop / user</th><th>Type</th><th>Error</th><th>Screen</th><th>Browser</th></tr></thead><tbody>' +
        e.map(function (x) {
          var ua = String(x.user_agent || ""), br = /iPhone|iPad/.test(ua) ? "iPhone/iPad" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac/.test(ua) ? "Mac" : "Other";
          return '<tr><td class="small">' + esc(when(x.created_at)) + "</td><td>" + esc(x.shop_name || "—") + '<br><span class="small muted">' + esc(x.user_email || "") + "</span></td><td>" + esc(x.kind) +
            '</td><td class="small mono">' + esc(x.message) + '</td><td class="small">' + esc(x.page || "") + '</td><td class="small" title="' + esc(ua) + '">' + esc(br) + '<br><span class="muted">v' + esc(x.app_version || "?") + "</span></td></tr>";
        }).join("") + "</tbody></table></div>" : '<div class="empty">No errors reported.</div>') + "</div>";
  }

  function paidNotice() {
    if (route().q.paid !== "1") return "";
    var b = S.billing;
    if (b && (b.plan_status === "active" || b.plan_status === "past_due") && b.writable) return '<div class="banner pilot" role="status"><b>Thank you! Your subscription is active.</b></div>';
    return '<div class="banner pilot" role="status"><b>Payment received.</b> Unlocking your shop, which usually takes a few seconds… <button class="btn ghost small" data-action="refreshnow">Check now</button></div>';
  }
  function vSettings() {
    var owner = S.role === "owner", canEdit = owner || S.role === "manager";
    var others = S.memberships.filter(function (m) { return m.shop.id !== S.shop.id; });
    return '<h1 style="margin-bottom:12px">Settings</h1>' + paidNotice() + billingCard() + '<div class="grid2"><div class="card"><h2>Shop</h2><form data-form="shopsettings"><label for="ss-n">Shop name</label><input id="ss-n" name="name" maxlength="120" value="' + esc(S.shop.name) + '"' + (canEdit ? "" : " disabled") + ">" +
      '<label for="ss-t">Default sales tax %</label><input id="ss-t" name="pct" inputmode="decimal" value="' + esc(L.rateToPercent(S.shop.default_tax_rate)) + '"' + (canEdit ? "" : " disabled") + ">" +
      '<p class="small muted">New estimates start with this rate. Check with your accountant which lines are taxable; each estimate line has a Taxable box.</p>' +
      (canEdit ? '<button class="btn" type="submit">Save</button>' : '<p class="small muted">Only the owner or a manager can change these.</p>') + "</form></div>" +
      '<div class="card"><h2>Staff</h2>' + (SET && SET.err ? '<p class="banner err">' + esc(SET.err) + "</p>" : "") +
      "<table><thead><tr><th>Email</th><th>Role</th>" + (owner ? "<th></th>" : "") + "</tr></thead><tbody>" + ((SET && SET.members) || []).map(function (m) {
        var me = m.user_id === S.user.id;
        return "<tr><td>" + esc(m.email || m.user_id) + (me ? " (you)" : "") + "</td><td>" + (owner ? '<select data-action-change="role" data-user="' + m.user_id + '" aria-label="Role">' + Object.keys(L.ROLES).map(function (r) {
          return '<option value="' + r + '"' + (r === m.role ? " selected" : "") + ">" + L.ROLES[r] + "</option>";
        }).join("") + "</select>" : esc(L.ROLES[m.role] || m.role)) + "</td>" + (owner ? "<td>" + (me ? "" : '<button class="btn ghost small" data-action="removemember" data-user="' + m.user_id + '">Remove</button>') + "</td>" : "") + "</tr>";
      }).join("") + "</tbody></table>" +
      (owner ? '<h3>Add staff</h3><p class="small">Staff create their own account, then enter this code. They join as Front desk; change their role above.</p>' +
        (SET && SET.code ? '<p>Join code: <b class="mono" id="joincode" style="font-size:18px">' + esc(SET.code) + '</b></p><button class="btn ghost small" data-action="newcode">New code</button><button class="btn ghost small" data-action="nocode">Turn off code</button>' :
          '<button class="btn small" data-action="newcode">Create join code</button>') : "") + "</div></div>" +
      '<div class="grid2"><div class="card" id="contact"><h2>Customer messages</h2>' +
        '<p class="small">Texting: <b>' + (S.notify && S.notify.checked ? (S.notify.sms ? "on" : "not switched on yet") : "checking…") + "</b> · Email: <b>" + (S.notify && S.notify.checked ? (S.notify.email ? "on" : "not switched on yet") : "checking…") + "</b></p>" +
        '<form data-form="shopcontact"><label for="sc-p">Shop phone (added to texts)</label><input id="sc-p" name="phone" type="tel" maxlength="40" value="' + esc(S.shop.contact_phone || "") + '"' + (owner ? "" : " disabled") + ">" +
        '<label for="sc-e">Reply-to email (customer replies go here)</label><input id="sc-e" name="reply" type="email" maxlength="200" value="' + esc(S.shop.reply_email || "") + '"' + (owner ? "" : " disabled") + ">" +
        (owner ? '<button class="btn" type="submit">Save</button>' : '<p class="small muted">Only the owner can change these.</p>') + "</form></div>" +
      '<div class="card" id="protection"><h2>🛡 Theft Protection plans</h2><p class="small">Sell owners a plan: you install a tamper-evident sticker and a hidden backup sticker, record the bike, and report it stolen the same day if it\'s taken. Default price and term for new plans:</p>' +
        '<form data-form="protectiondefaults"><div class="grid2"><div><label for="pd-p">Price ($)</label><input id="pd-p" name="price" inputmode="decimal" value="' + esc(Number(S.shop.protection_price || 29.95).toFixed(2)) + '"' + (owner ? "" : " disabled") + '></div>' +
        '<div><label for="pd-m">Term (months)</label><input id="pd-m" name="months" inputmode="numeric" value="' + esc(S.shop.protection_months || 24) + '"' + (owner ? "" : " disabled") + "></div></div>" +
        '<label class="inline"><input type="checkbox" name="renewal_emails"' + (S.shop.renewal_emails === false ? "" : " checked") + (owner ? "" : " disabled") + '> Email customers a renewal reminder about 30 days before their plan ends</label>' +
        (owner ? '<button class="btn" type="submit">Save</button>' : '<p class="small muted">Only the owner can change these.</p>') + "</form></div></div>" +
      kitPageCard(owner) + gearCard() +
      '<div class="grid2"><div class="card"><h2>Export your data</h2><p class="small muted">CSV files open in Excel, Numbers or Google Sheets.</p>' +
      ["customers", "bikes", "tickets", "estimates", "inventory", "movements"].map(function (w) { return '<button class="btn ghost small" data-action="export" data-what="' + w + '">' + w[0].toUpperCase() + w.slice(1) + "</button>"; }).join("") +
      '</div><div class="card"><h2>Shops</h2>' + (others.length ? '<label for="sw">Switch to</label><select id="sw" data-action-change="switchshop"><option value="">Choose…</option>' + others.map(function (m) {
        return '<option value="' + m.shop.id + '">' + esc(m.shop.name) + (m.shop.is_demo ? " (demo)" : "") + "</option>";
      }).join("") + "</select>" : "") +
      '<form data-form="joinshop" class="row" style="justify-content:flex-start;align-items:flex-end"><div style="flex:1 1 180px"><label for="jc2">Join another shop</label><input id="jc2" name="code" maxlength="12" placeholder="12-character code" autocomplete="off" required></div><button class="btn ghost" type="submit">Join</button></form>' +
      '<p><button class="btn ghost small" data-action="demo">Open a new demo shop</button> <span class="small muted">Practice data, kept apart from real shops.</span></p></div></div>' +
      '<div class="card"><h2>Account</h2><p>Signed in as <b>' + esc(S.user.email) + '</b></p><button class="btn ghost" data-action="signout">Sign out</button></div>' +
      '<div class="card"><h2>Coming later</h2><ul class="small"><li>Text messages to customers: waiting on carrier approval. Email works now.</li>' +
      "<li>Customers approving estimates themselves online: for now, staff record the customer's OK on the estimate.</li><li>Photos and file uploads on tickets.</li></ul></div>";
  }

  function notFound() { return '<div class="card"><h1>Not found</h1><p>That record isn\'t in this shop, or it was moved.</p><a class="btn" href="#/dashboard">Dashboard</a></div>'; }

  /* ---------------- render ---------------- */
  var renderSeq = 0;
  async function render() {
    window.__ebpStarted = true;
    var seq = ++renderSeq;
    if (!sb) return renderSetup();
    if (S.recovery) return renderRecovery();
    if (!S.user) return renderAuth();
    if (!S.shop) return renderNoShop();
    if (!S.loaded) { $root.innerHTML = '<div class="loading">Loading shop…</div>'; try { await withTimeout(reload(), 20000, "Loading your shop"); } catch (e) { $root.innerHTML = '<div class="auth"><div class="card banner err">' + esc(friendly(e)) + ' <button class="btn" data-action="retry">Try again</button></div></div>'; return; } }
    var r = route(), body;
    if (r.name !== "label") setLabelPage("");
    try {
      switch (r.name) {
        case "queue": body = vQueue(r.q); break;
        case "newticket": body = vNewTicket(r.q); break;
        case "ticket":
          if (!T || T.id !== r.id) setMain(r.name, '<div class="loading">Loading ticket…</div>'); // no flicker when refreshing the open ticket
          if (!(await loadTicket(r.id))) { body = notFound(); break; }
          if (seq !== renderSeq) return;
          body = vTicket(); break;
        case "customers": body = vCustomers(r.q); break;
        case "customer": body = vCustomer(r.id); break;
        case "bikes": body = vBikes(r.q); break;
        case "bike": body = vBike(r.id); break;
        case "label": body = vLabel(r.id, r.q || {}); break;
        case "certificate": body = vCertificate(r.id); break;
        case "card": body = vWalletCard(r.id); break;
        case "kitorders": body = vKitOrders(r.q || {}); break;
        case "kitprint": body = vKitPrint(r.id, r.q || {}); break;
        case "install": body = vInstallSheet(r.id); break;
        case "inventory": body = vInventory(r.q); break;
        case "item":
          setMain(r.name, '<div class="loading">Loading…</div>');
          await loadMovements(r.id); if (seq !== renderSeq) return;
          body = vItem(r.id); break;
        case "settings":
          setMain(r.name, '<div class="loading">Loading…</div>');
          await loadSettings(); if (seq !== renderSeq) return;
          body = vSettings();
          // Just back from Stripe checkout: re-check every 3 s (up to ~45 s) until the webhook unlocks the shop.
          if (r.q.paid === "1" && !(S.billing && (S.billing.plan_status === "active" || S.billing.plan_status === "past_due"))) {
            S.payPolls = (S.payPolls || 0) + 1;
            if (S.payPolls <= 15) setTimeout(function () { if (route().name === "settings") refresh().catch(function () {}); }, 3000);
          } else S.payPolls = 0;
          break;
        case "library": body = window.ERXLib ? window.ERXLib.view(r) : '<div class="card banner err">The Tech library didn\'t load. Reload the page.</div>'; break;
        case "admin":
          setMain(r.name, '<div class="loading">Loading…</div>');
          await loadAdmin(); if (seq !== renderSeq) return;
          body = vAdmin(r.q); break;
        default: body = vDashboard();
      }
    } catch (e) { body = '<div class="card banner err">' + esc(friendly(e)) + ' <button class="btn" data-action="retry">Try again</button></div>'; }
    if (seq !== renderSeq) return;
    var focusId = document.activeElement && document.activeElement.id;
    $root.innerHTML = shell(r.name, body);
    if (focusId === "scan" || focusId === "q") { var el = document.getElementById(focusId); if (el) { el.focus(); if (el.value) el.setSelectionRange(el.value.length, el.value.length); } }
    if (r.name === "bikes" || r.name === "customers") { if (r.q.new === "1") { var f = document.querySelector("form[data-form=add" + (r.name === "bikes" ? "bike" : "customer") + "] input, form[data-form=add" + (r.name === "bikes" ? "bike" : "customer") + "] select"); if (f && r.q.customer) { var n = document.querySelector("form[data-form=addbike] [name=brand]"); if (n) n.focus(); } else if (f) f.focus(); } }
  }
  function setMain(name, html) { if (document.getElementById("main")) document.getElementById("main").innerHTML = html; else $root.innerHTML = shell(name, html); }
  async function refresh() { await reload(); await render(); }

  /* ---------------- scanner ---------------- */
  var scanTimer;
  function handleScanText(v, refocus) {
    if (!String(v || "").trim()) return;
    S.scan = L.resolveScan(v, S);
    if (S.scan.kind === "ticket") { location.hash = "#/ticket/" + S.scan.ticket.id; }
    var p = L.parseScan(v), done = function () { return render().then(function () { if (refocus) { var s = document.getElementById("scan"); if (s) s.focus(); } }); };
    // Not one of ours: ask the network whether it's reported stolen anywhere.
    if (S.scan.kind === "none" && (p.type === "passport" || (p.type === "text" && p.text.replace(/[^A-Za-z0-9]/g, "").length >= 5))) {
      var mine = S.scan;
      return rpc("network_stolen_check", p.type === "passport" ? { p_code: p.code, p_serial: null } : { p_code: null, p_serial: p.text })
        .then(function (rows) { if (S.scan === mine && rows && rows[0] && !rows[0].own_shop) S.scan = { kind: "network", hit: rows[0] }; })
        .catch(function () {}).then(done);
    }
    done();
  }
  function doScan(el) { var v = el.value; el.value = ""; handleScanText(v, true); }

  /* ---------------- camera scanner (phone, tablet or webcam) ---------------- */
  // Uses the browser's built-in QR reader where it exists (Chrome on Android);
  // otherwise loads jsQR (iPhone/iPad Safari, desktop). Needs HTTPS + camera permission.
  var JSQR_URL = "vendor/erx-scan-140.js";
  var cam = null;
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var sc = document.createElement("script"); sc.src = src; sc.onload = res;
      sc.onerror = function () { rej(new Error("Couldn't load the scanner. Check the internet connection.")); };
      document.head.appendChild(sc);
    });
  }
  // The scanner library is built into the page (so phones that block script
  // downloads still get it); fall back to downloading it.
  function loadJsQR() {
    if (window.jsQR) return Promise.resolve();
    var src = document.getElementById("erx-scan-src");
    if (src && src.textContent.length > 1000) {
      try { var sc = document.createElement("script"); sc.text = src.textContent; document.head.appendChild(sc); } catch (e) {}
      if (window.jsQR) return Promise.resolve();
    }
    return loadScript(JSQR_URL).catch(function () { return loadScript("https://unpkg.com/jsqr@1.4.0/dist/jsQR.js"); });
  }
  function closeCamera() {
    if (!cam) return;
    cam.alive = false;
    try { cam.stream && cam.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
    cam.wrap.remove(); cam = null;
  }
  async function openCamera() {
    if (cam) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return toast("This browser can't use the camera. Open erideid.com/app in Chrome or Safari.", true);
    }
    var wrap = document.createElement("div");
    wrap.className = "camwrap"; wrap.setAttribute("role", "dialog"); wrap.setAttribute("aria-label", "Scan a QR code");
    wrap.innerHTML = '<div class="cambox"><div class="camview"><video playsinline muted autoplay></video><div class="camframe"></div></div>' +
      '<p id="camtext">Starting camera…</p><button class="btn ghost" type="button" data-action="closecam">Cancel</button></div>';
    document.body.appendChild(wrap);
    cam = { wrap: wrap, alive: true, stream: null };
    var video = wrap.querySelector("video"), info = wrap.querySelector("#camtext");
    try {
      cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    } catch (e) {
      closeCamera();
      return toast(/NotAllowed|Permission|denied/i.test((e && (e.name + " " + e.message)) || "")
        ? "Camera access is blocked. Allow the camera for erideid.com in your browser settings, then try again."
        : "Couldn't open the camera.", true);
    }
    if (!cam) { cam = null; return; }
    video.srcObject = cam.stream;
    try { await video.play(); } catch (e) {}
    var detector = null;
    if ("BarcodeDetector" in window) {
      try { var fm = await window.BarcodeDetector.getSupportedFormats(); if (fm.indexOf("qr_code") !== -1) detector = new window.BarcodeDetector({ formats: ["qr_code"] }); } catch (e) {}
    }
    if (!detector && !window.jsQR) {
      try { await loadJsQR(); } catch (e) { closeCamera(); return toast(e.message, true); }
    }
    if (!cam) return;
    info.textContent = "Point the camera at the bike's QR label";
    var canvas = document.createElement("canvas"), ctx = canvas.getContext("2d", { willReadFrequently: true });
    var fails = 0;
    async function tick() {
      if (!cam || !cam.alive) return;
      var text = null;
      if (video.readyState >= 2 && video.videoWidth) {
        if (detector) {
          try { var codes = await detector.detect(video); if (codes.length) text = codes[0].rawValue; fails = 0; }
          catch (e) { if (++fails > 5) { detector = null; if (!window.jsQR) { try { await loadJsQR(); } catch (x) {} } } }
        } else if (window.jsQR) {
          var w = video.videoWidth, h = video.videoHeight, sc = Math.min(1, 720 / Math.max(w, h));
          canvas.width = Math.round(w * sc); canvas.height = Math.round(h * sc);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          var img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          var r = window.jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" });
          if (r && r.data) text = r.data;
        }
      }
      if (text) {
        closeCamera();
        try { if (navigator.vibrate) navigator.vibrate(60); } catch (e) {}
        handleScanText(text, false);
        return;
      }
      setTimeout(tick, 150);
    }
    tick();
  }
  // USB/Bluetooth scanners "type" the code very fast and press Enter. Catch that
  // anywhere on the page (not only in the scan box), unless someone is typing in a field.
  var wedge = { buf: "", last: 0, fast: 0 };
  function editable(el) { return el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable); }
  document.addEventListener("keydown", function (e) {
    var el = e.target;
    if (el && el.id === "scan" && (e.key === "Enter" || e.key === "Tab")) { e.preventDefault(); clearTimeout(scanTimer); doScan(el); return; }
    if (!editable(el) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var now = Date.now(), gap = now - wedge.last;
      if (e.key.length === 1) {
        if (gap > 80) { wedge.buf = ""; wedge.fast = 0; } else wedge.fast++;
        wedge.buf += e.key; wedge.last = now;
        if (wedge.fast > 0) { e.preventDefault(); return; } // part of a scan: don't trigger shortcuts like "/"
      } else if ((e.key === "Enter" || e.key === "Tab") && gap < 120 && wedge.buf.length >= 4 && wedge.fast >= wedge.buf.length - 2) {
        e.preventDefault(); var code = wedge.buf; wedge.buf = ""; wedge.fast = 0; handleScanText(code, false); return;
      }
    }
    if (e.key === "Escape" && cam) { closeCamera(); return; }
    if (e.key === "F2") { var s = document.getElementById("scan"); if (s) { e.preventDefault(); s.focus(); } }
    if (e.key === "/" && !editable(el)) {
      // wait a moment: a scanned web address starts with letters then "/", typed in milliseconds
      setTimeout(function () { if (wedge.fast === 0 && !editable(document.activeElement)) { var q = document.getElementById("q"); if (q) q.focus(); } }, 60);
    }
  });
  // New ticket: suggest what to check while the complaint is typed.
  var sgTimer;
  document.addEventListener("input", function (e) {
    var el = e.target; if (!el || el.id !== "nt-p" || !window.ERXLib) return;
    clearTimeout(sgTimer);
    sgTimer = setTimeout(function () {
      var box = document.getElementById("nt-sg"); if (!box) return;
      var bs = document.getElementById("nt-b"), b = bs ? S.bikes.filter(function (x) { return x.id === bs.value; })[0] : null;
      var html = el.value.trim().length >= 4 ? window.ERXLib.suggestHtml(el.value, null, { drive: b && b.drive_system, vehicle: b && b.vehicle_type }, true) : "";
      box.innerHTML = html ? '<p class="small muted" style="margin:6px 0 2px">Suggested checks (they open in the Tech library):</p>' + html : "";
    }, 300);
  });
  // Scanners without an Enter suffix: resolve once typing stops on something code-shaped.
  document.addEventListener("input", function (e) {
    var el = e.target; if (!el || el.id !== "scan") return;
    clearTimeout(scanTimer);
    if (/EBP-[0-9A-F]{10}/i.test(el.value)) scanTimer = setTimeout(function () { doScan(el); }, 250);
  });

  /* ---------------- actions ---------------- */
  var busy = false;
  async function act(fn, okMsg) {
    if (busy) return; busy = true;
    try { await fn(); if (okMsg) toast(okMsg); } catch (e) { toast(friendly(e), true); if (e && (e.code || e instanceof TypeError || e instanceof ReferenceError)) reportError("save", e); } finally { busy = false; }
  }
  function num(s, label, allowNeg) {
    var c = L.toCents(s);
    if (!Number.isFinite(c) || (!allowNeg && c < 0)) throw new Error(label + " must be a number" + (allowNeg ? "" : " (0 or more)") + " with up to 2 decimals.");
    return c / 100;
  }

  document.addEventListener("click", function (e) {
    var a = e.target.closest("[data-action]");
    if (!a) {
      var row = e.target.closest("tr[data-href]");
      if (row && !e.target.closest("a,button,input,select")) location.hash = row.getAttribute("data-href");
      return;
    }
    var k = a.getAttribute("data-action"), id = a.getAttribute("data-id");
    switch (k) {
      case "sendmsg": return act(async function () { await sendMessage(a.getAttribute("data-template")); });
      case "libnote": return act(async function () {
        await run(sb.from("ticket_activity_log").insert({ shop_id: S.shop.id, ticket_id: a.getAttribute("data-ticket"), actor_id: S.user.id, action: "note", detail: { text: a.getAttribute("data-text").slice(0, 1000) } }));
        a.disabled = true; a.textContent = "Added ✓";
      }, "Added to the ticket's activity.");
      case "libchecklist": return act(async function () {
        var tid = a.getAttribute("data-ticket");
        var cur = await run(sb.from("ticket_inspections").select("findings").eq("ticket_id", tid));
        var old = cur[0] ? cur[0].findings : "";
        var field = document.getElementById("in-f");
        if (field && route().name === "ticket" && route().id === tid) old = field.value;
        await rpc("save_inspection", { p_ticket: tid, p_findings: (old ? old.replace(/\s+$/, "") + "\n\n" : "") + window.ERXLib.checklistText(a.getAttribute("data-kind")) });
        location.hash = "#/ticket/" + tid; await render();
      }, "Checklist added to inspection findings.");
      case "signup": return act(async function () {
        var f = a.form; if (!f.reportValidity()) return;
        var r = await sb.auth.signUp({ email: val(f, "email"), password: f.elements.password.value, options: { emailRedirectTo: location.origin + location.pathname } });
        if (r.error) throw r.error;
        if (r.data.session) { S.user = r.data.session.user; await loadMemberships(); await render(); }
        else document.getElementById("authmsg").textContent = "Account created. Check your email for the confirmation link, then sign in.";
      });
      case "reset": return act(async function () {
        var em = a.form.elements.email.value.trim(); if (!em) throw new Error("Type your email first.");
        var r = await sb.auth.resetPasswordForEmail(em, { redirectTo: location.origin + location.pathname }); if (r.error) throw r.error;
        document.getElementById("authmsg").textContent = "If that email has an account, a reset link is on its way.";
      });
      case "signout": return act(async function () { await sb.auth.signOut(); S.user = null; S.shop = null; S.loaded = false; S.scan = null; try { localStorage.removeItem("ebp.shop"); } catch (x) {} location.hash = ""; render(); });
      case "demo": return act(async function () { var s = await rpc("create_demo_shop"); await loadMemberships(); await useShop(s); location.hash = "#/dashboard"; await render(); }, "Demo shop opened.");
      case "retry": S.loaded = false; return render();
      case "clearscan": S.scan = null; return render();
      case "tipsread": return act(async function () { await rpc("mark_tips_read", { p_shop: S.shop.id }); await reload(); await render(); });
      case "refreshnow": return act(async function () { await reload(true); await render(); }, "Up to date.");
      case "camera": return openCamera();
      case "closecam": return closeCamera();
      case "print": return window.print();
      case "kitcreate": return act(async function () {
        var ko = byId(S.kitOrders, id) || {};
        var bid = await rpc("create_from_kit_order", { p_order: id, p_start: today() });
        await reload(true); location.hash = "#/label/" + bid + (ko.kit_code ? "?size=wallet" : "?size=all");
      }, "Bike and plan set up. Print the stickers and wallet card.");
      case "kitdismiss": return act(async function () {
        if (!confirm("Dismiss this kit order? (Use this for duplicates or orders that weren't paid. You can restore it later.)")) return;
        await rpc("dismiss_kit_order", { p_order: id, p_restore: false }); await reload(true); await render();
      }, "Dismissed.");
      case "kitmake": return act(async function () {
        var n = parseInt((document.getElementById("kc-n") || {}).value, 10) || 10;
        var b = await rpc("create_kit_codes", { p_shop: S.shop.id, p_count: n });
        await reload(true); location.hash = "#/kitprint/" + b;
      }, "Kit codes made. Print them.");
      case "kitrestore": return act(async function () { await rpc("dismiss_kit_order", { p_order: id, p_restore: true }); await reload(true); await render(); }, "Restored.");
      case "checkinlink": case "checkinnew": return act(async function () {
        var bid = a.getAttribute("data-id"), fresh = a.getAttribute("data-action") === "checkinnew";
        if (fresh && !confirm("Make a new check-in link? The old one stops working, so the rider will need to add the new one to their phone.")) return;
        var t = await rpc("bike_checkin_token", { p_bike: bid, p_new: fresh });
        S.checkin = S.checkin || {}; S.checkin[bid] = t; var bk = bikeById(bid); if (bk) bk.checkin_token = t; await render();
      }, "Ride check-in link ready.");
      case "copykit": return act(async function () {
        var u = a.getAttribute("data-url");
        try { await navigator.clipboard.writeText(u); } catch (x) { window.prompt("Copy this link:", u); return; }
      }, "Link copied.");
      case "cancelplan": return act(async function () {
        if (!confirm("Cancel this Theft Protection plan? Refund the customer in your register if needed.")) return;
        await rpc("cancel_protection", { p_plan: a.getAttribute("data-id") }); await reload(); await render();
      }, "Plan cancelled.");
      case "status": return act(async function () {
        var to = a.getAttribute("data-status"), note = (document.getElementById("st-note") || {}).value || null;
        if (to === "cancelled" && !confirm("Cancel ticket #" + T.ticket.ticket_number + "?")) return;
        if (to === "completed") {
          var pend = L.pendingDeductions(T.usage);
          if (pend.length && confirm(pend.length + " planned part(s) haven't been taken from stock. Take them out of stock now?")) {
            await rpc("consume_ticket_parts", { p_ticket: T.id });
          }
        }
        await rpc("set_ticket_status", { p_ticket: T.id, p_status: to, p_note: note });
        await refresh();
      }, "Status updated.");
      case "newversion": return act(async function () { await rpc("create_estimate_version", { p_ticket: T.id, p_change_order: null, p_copy_from: null }); await render(); });
      case "newcoversion": return act(async function () { await rpc("create_estimate_version", { p_ticket: T.id, p_change_order: a.getAttribute("data-co"), p_copy_from: null }); await render(); });
      case "delline": return act(async function () { await run(sb.from("estimate_items").delete().eq("id", id)); await render(); });
      case "submit": return act(async function () {
        if (!confirm("Lock this version? After this the lines can't be edited; you'd start a new version instead.")) return;
        await rpc("submit_estimate", { p_version: id }); await refresh();
      }, "Estimate locked and marked as sent.");
      case "consume": return act(async function () { await rpc("consume_part_usage", { p_usage: id }); await refresh(); }, "Taken from stock.");
      case "consumeall": return act(async function () { var n = await rpc("consume_ticket_parts", { p_ticket: T.id }); await refresh(); toast(n + " part line(s) taken from stock."); });
      case "removepart": return act(async function () { await rpc("remove_part_usage", { p_usage: id }); await render(); });
      case "archive": return act(async function () {
        var on = a.getAttribute("data-on") === "1", table = a.getAttribute("data-table");
        if (on && !confirm("Archive this record? It will be hidden from lists but kept, and you can restore it later.")) return;
        await run(sb.from(table).update({ archived_at: on ? new Date().toISOString() : null }).eq("id", id));
        await refresh();
      }, "Saved.");
      case "newcode": return act(async function () { await rpc("regenerate_join_code", { p_shop: S.shop.id }); await render(); }, "New join code created. The old one no longer works.");
      case "nocode": return act(async function () { await rpc("disable_join_code", { p_shop: S.shop.id }); await render(); }, "Join code turned off.");
      case "removemember": return act(async function () { if (!confirm("Remove this person from the shop?")) return; await rpc("remove_member", { p_shop: S.shop.id, p_user: a.getAttribute("data-user") }); await render(); }, "Removed.");
      case "export": return act(async function () { await exportCSV(a.getAttribute("data-what")); });
      case "export-queue": return act(async function () { exportTickets(queueList(route().q).list, "queue"); });
    }
  });

  document.addEventListener("change", function (e) {
    var el = e.target;
    var k = el.getAttribute("data-action-change");
    var form = el.form && el.form.getAttribute("data-form");
    if (form === "queuefilter" || form === "custfilter" || form === "bikefilter" || form === "invfilter") { if (el.type !== "search") applyFilter(el.form); return; }
    if (!k) return;
    if (k === "pickcustomer") { location.hash = "#/newticket?customer=" + el.value; return; }
    if (k === "linestock") {
      var opt = el.selectedOptions[0], f = el.form;
      if (el.value) { f.elements.kind.value = "part"; f.elements.description.value = opt.textContent.split(" · ")[0]; f.elements.unit_price.value = opt.getAttribute("data-price"); f.elements.taxable.checked = true; }
      return;
    }
    if (k === "linekind") { el.form.elements.taxable.checked = el.value !== "labor"; if (el.value !== "part") el.form.elements.inventory_item_id.value = ""; return; }
    if (k === "admindemo") { history.replaceState(null, "", "#/admin" + (el.checked ? "?demo=1" : "")); return render(); }
    if (k === "adminstatus" && el.value) {
      var v = el.value, shopId = el.getAttribute("data-shop");
      var label = { extend14: "extend this shop's trial by 14 days", comped: "make this shop free", suspended: "suspend this shop (it becomes read-only)", active: "mark this shop active without Stripe", canceled: "mark this shop canceled (read-only)" }[v];
      if (!confirm("Are you sure you want to " + label + "?")) { el.value = ""; return; }
      return act(async function () { await rpc("admin_set_shop", { p_shop: shopId, p_status: v === "extend14" ? null : v, p_extend_trial_days: v === "extend14" ? 14 : null }); await render(); }, "Shop updated.");
    }
    if (k === "reqstatus") { return act(async function () { await rpc("admin_set_request_status", { p_id: el.getAttribute("data-id"), p_status: el.value }); }, "Saved."); }
    if (k === "switchshop" && el.value) { return act(async function () { await useShop(el.value); location.hash = "#/dashboard"; await render(); }); }
    if (k === "role") { return act(async function () { await rpc("set_member_role", { p_shop: S.shop.id, p_user: el.getAttribute("data-user"), p_role: el.value }); await render(); }, "Role updated."); }
  });

  function applyFilter(f) {
    var name = { queuefilter: "queue", custfilter: "customers", bikefilter: "bikes", invfilter: "inventory" }[f.getAttribute("data-form")];
    var p = [];
    Array.prototype.forEach.call(f.elements, function (el) {
      if (!el.name) return;
      if (el.type === "checkbox") { if (el.checked) p.push(el.name + "=1"); }
      else if (el.value) p.push(el.name + "=" + encodeURIComponent(el.value));
    });
    var h = "#/" + name + (p.length ? "?" + p.join("&") : "");
    if (location.hash !== h) history.replaceState(null, "", h);
    render().then(function () {
      var again = document.querySelector("form[data-form=" + f.getAttribute("data-form") + "] input[type=search]");
      if (again && document.activeElement !== again && f.querySelector("input[type=search]") === document.activeElement) { again.focus(); }
    });
  }
  var filterTimer;
  document.addEventListener("input", function (e) {
    var el = e.target; var f = el.form && el.form.getAttribute("data-form");
    if (el.type === "search" && /filter$/.test(f || "")) {
      clearTimeout(filterTimer);
      filterTimer = setTimeout(function () {
        var pos = el.selectionStart, form = el.form, fname = f;
        var p = [];
        Array.prototype.forEach.call(form.elements, function (x) { if (!x.name) return; if (x.type === "checkbox") { if (x.checked) p.push(x.name + "=1"); } else if (x.value) p.push(x.name + "=" + encodeURIComponent(x.value)); });
        var name = { queuefilter: "queue", custfilter: "customers", bikefilter: "bikes", invfilter: "inventory" }[fname];
        history.replaceState(null, "", "#/" + name + (p.length ? "?" + p.join("&") : ""));
        render().then(function () { var again = document.querySelector("form[data-form=" + fname + "] input[type=search]"); if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (x) {} } });
      }, 220);
    }
  });

  document.addEventListener("submit", function (e) {
    var f = e.target, k = f.getAttribute("data-form");
    if (!k) return;
    e.preventDefault();
    var id = f.getAttribute("data-id");
    switch (k) {
      case "signin": return act(async function () {
        var r = await sb.auth.signInWithPassword({ email: val(f, "email"), password: f.elements.password.value });
        if (r.error) throw r.error;
        S.user = r.data.user; await loadMemberships(); if (!location.hash) location.hash = "#/dashboard"; await render();
      });
      case "newpass": return act(async function () {
        var r = await sb.auth.updateUser({ password: f.elements.password.value }); if (r.error) throw r.error;
        S.recovery = false; history.replaceState(null, "", location.pathname + "#/dashboard"); S.user = r.data.user; await loadMemberships(); await render();
      }, "Password saved.");
      case "createshop": return act(async function () { var s = await rpc("create_shop_workspace", { shop_name: val(f, "name") }); await loadMemberships(); await useShop(s); location.hash = "#/dashboard"; await render(); }, "Shop created.");
      case "joinshop": return act(async function () { var s = await rpc("join_shop_with_code", { p_code: val(f, "code").toUpperCase() }); await loadMemberships(); await useShop(s); location.hash = "#/dashboard"; await render(); }, "You joined the shop.");
      case "search": { var q = val(f, "q"); return go("#/queue" + (q ? "?q=" + encodeURIComponent(q) : "")); }
      case "libsearch": case "libcodes": case "librecalls": case "libdescribe": {
        var base = { libsearch: "#/library", libcodes: "#/library/codes", librecalls: "#/library/recalls", libdescribe: "#/library" }[k];
        var parts = []; Array.prototype.forEach.call(f.elements, function (el) { if (el.name && el.value) parts.push(encodeURIComponent(el.name) + "=" + encodeURIComponent(el.value.trim())); });
        return go(base + (parts.length ? "?" + parts.join("&") : ""));
      }
      case "shopcontact": return act(async function () {
        var ph = L.checkPhone(val(f, "phone")); if (!ph.ok) throw new Error(ph.message);
        await rpc("set_shop_contact", { p_shop: S.shop.id, p_phone: ph.value, p_reply_email: val(f, "reply") || null });
        await reload(true); await render();
      }, "Saved.");
      case "queuefilter": case "custfilter": case "bikefilter": case "invfilter": return applyFilter(f);
      case "reportstolen": return act(async function () {
        if (!confirm("Report this bike stolen? Anyone who scans its sticker will see a STOLEN warning.")) return;
        await rpc("report_stolen", { p_bike: id, p_police: val(f, "police") || null, p_note: val(f, "note") || null });
        await reload(); await render();
      }, "Reported stolen. The sticker now shows a STOLEN warning.");
      case "sellprotection": return act(async function () {
        var price = Number(String(val(f, "price")).replace(/[$,\s]/g, "")), months = parseInt(val(f, "months"), 10);
        if (!isFinite(price) || price < 0) throw new Error("Enter a price, like 29.95.");
        if (!(months >= 1 && months <= 120)) throw new Error("Enter a term between 1 and 120 months.");
        var pid = await rpc("sell_protection", { p_bike: id, p_price: price, p_months: months, p_hidden: !!(f.elements.hidden && f.elements.hidden.checked), p_marks: val(f, "marks") || null, p_start: today(), p_owner_install: !!(f.elements.kit && f.elements.kit.checked) });
        await reload(); location.hash = "#/certificate/" + pid;
      }, "Plan recorded. Print the certificate for the customer.");
      case "crashid": return act(async function () {
        var row = { crash_contact_name: val(f, "name") || null, crash_contact_relation: val(f, "relation") || null, crash_contact_phone: val(f, "phone") || null, crash_note: val(f, "note") || null, crash_public: !!f.elements.public.checked };
        if (row.crash_contact_phone && String(row.crash_contact_phone).replace(/\D/g, "").length < 7) throw new Error("Enter the emergency contact's full phone number.");
        if (row.crash_public && !(row.crash_contact_name && row.crash_contact_phone)) throw new Error("Add the contact's name and phone first.");
        await run(sb.from("bikes").update(row).eq("id", id)); await refresh();
      }, "Crash ID saved.");
      case "kitpage": return act(async function () {
        var offers = [0, 1, 2].map(function (i) {
          var pr = String(val(f, "price" + i) || "").replace(/[$,\s]/g, ""), mo = String(val(f, "months" + i) || "").trim(), url = String(val(f, "url" + i) || "").trim(), lb = String(val(f, "label" + i) || "").trim();
          if (!pr && !url) return null;
          if (!pr) throw new Error("Offer " + (i + 1) + " needs a price.");
          if (!/^\d+(\.\d{1,2})?$/.test(pr)) throw new Error("Offer " + (i + 1) + ": enter a price like 24.95.");
          if (!/^\d+$/.test(mo)) throw new Error("Offer " + (i + 1) + " needs a number of months, like 12.");
          return { label: lb, price: Number(pr), months: parseInt(mo, 10), url: url || null };
        }).filter(Boolean);
        await rpc("set_kit_page", { p_shop: S.shop.id, p_enabled: !!f.elements.enabled.checked, p_slug: val(f, "slug"), p_offers: offers, p_note: val(f, "note") || null });
        await rpc("set_kit_reach", { p_shop: S.shop.id, p_zip: val(f, "zip") || null, p_city: val(f, "city") || null, p_ships: !!f.elements.ships.checked });
        await reload(true); await render();
      }, "Kit page saved.");
      case "protectiondefaults": return act(async function () {
        var price = Number(String(val(f, "price")).replace(/[$,\s]/g, "")), months = parseInt(val(f, "months"), 10);
        await rpc("set_protection_defaults", { p_shop: S.shop.id, p_price: price, p_months: months });
        if (f.elements.renewal_emails) await rpc("set_renewal_emails", { p_shop: S.shop.id, p_on: !!f.elements.renewal_emails.checked });
        await reload(true); await render();
      }, "Saved.");
      case "recovered": return act(async function () {
        await rpc("mark_recovered", { p_bike: id, p_note: val(f, "note") || null }); await reload(); await render();
      }, "Marked recovered.");
      case "newticket": return act(async function () {
        var bike = bikeById(val(f, "bike_id")); if (!bike) throw new Error("Choose a bike.");
        var rows = await run(sb.from("repair_tickets").insert({ shop_id: S.shop.id, customer_id: bike.customer_id, bike_id: bike.id, complaint: val(f, "complaint"),
          intake_condition: val(f, "intake_condition") || null, safety_flag: val(f, "safety_flag"), priority: val(f, "rush") ? "rush" : "normal" }).select());
        await reload(); S.scan = null; location.hash = "#/ticket/" + rows[0].id;
      }, "Bike checked in.");
      case "ticketdetails": return act(async function () {
        await run(sb.from("repair_tickets").update({ complaint: val(f, "complaint"), intake_condition: val(f, "intake_condition") || null, safety_flag: val(f, "safety_flag"), priority: val(f, "rush") ? "rush" : "normal" }).eq("id", T.id));
        await refresh();
      }, "Saved.");
      case "inspection": return act(async function () {
        await rpc("save_inspection", { p_ticket: T.id, p_findings: f.elements.findings.value });
        if (T.ticket.status === "checked_in" && confirm("Move the ticket to Inspection?")) await rpc("set_ticket_status", { p_ticket: T.id, p_status: "inspection", p_note: null });
        await refresh();
      }, "Findings saved.");
      case "addline": return act(async function () {
        var q = num(val(f, "qty"), "Quantity"); if (q <= 0) throw new Error("Quantity must be more than zero.");
        var price = num(val(f, "unit_price"), "Price");
        await run(sb.from("estimate_items").insert({ shop_id: S.shop.id, estimate_version_id: f.getAttribute("data-version"), kind: val(f, "kind"), description: val(f, "description"),
          inventory_item_id: val(f, "inventory_item_id") || null, qty: q, unit_price: price, taxable: val(f, "taxable"), sort: itemsOf(f.getAttribute("data-version")).length + 1 }));
        await render();
      });
      case "taxrate": return act(async function () {
        var r = L.percentToRate(val(f, "pct")); if (r == null) throw new Error("Enter the tax rate as a percent, like 6.5");
        await rpc("set_estimate_tax_rate", { p_version: f.getAttribute("data-version"), p_rate: Number(r) }); await render();
      }, "Tax rate set.");
      case "decision": return act(async function () {
        var d = (e.submitter && e.submitter.value) || "approved";
        var label = { approved: "approval", declined: "decline", change_requested: "request for changes" }[d];
        if (!confirm("Record the customer's " + label + " for this version? This is kept permanently in the ticket history.")) return;
        await rpc("record_approval", { p_version: f.getAttribute("data-version"), p_decision: d, p_note: val(f, "note") || null });
        await refresh();
      }, "Decision recorded.");
      case "newco": return act(async function () { await rpc("create_change_order", { p_ticket: T.id, p_reason: val(f, "reason") }); await render(); }, "Change order added. Add its lines below.");
      case "addpart": return act(async function () {
        var q = num(val(f, "qty"), "Quantity"); if (q <= 0) throw new Error("Quantity must be more than zero.");
        await rpc("add_part_usage", { p_ticket: T.id, p_item: val(f, "item"), p_qty: q }); await render();
      }, "Part added (planned).");
      case "note": return act(async function () {
        await run(sb.from("ticket_activity_log").insert({ shop_id: S.shop.id, ticket_id: T.id, actor_id: S.user.id, action: "note", detail: { text: val(f, "note") } }));
        await render();
      }, "Note added.");
      case "addcustomer": return act(async function () {
        var ph = L.checkPhone(val(f, "phone")); if (!ph.ok) throw new Error(ph.message);
        var dup = ph.value && L.samePhone(S.customers, ph.value);
        if (dup && !val(f, "dupok")) {
          var w = f.querySelector(".dupwarn") || f.appendChild(document.createElement("div"));
          w.className = "banner pilot small dupwarn"; w.setAttribute("role", "alert");
          w.innerHTML = "<b>Already a customer with this phone:</b> <a href=\"#/customer/" + dup.id + "\">" + esc(dup.name) + "</a>. " +
            '<label style="display:inline-flex;gap:6px;align-items:center;margin-left:6px"><input type="checkbox" name="dupok"> Save as a new customer anyway</label>';
          throw new Error("This phone number belongs to " + dup.name + ". Open them, or tick “Save as a new customer anyway”.");
        }
        var rows = await run(sb.from("customers").insert({ shop_id: S.shop.id, name: val(f, "name"), phone: ph.value, email: val(f, "email") || null, sms_ok: !!val(f, "sms_ok"), email_ok: !!val(f, "email_ok") }).select());
        await reload(); location.hash = "#/customer/" + rows[0].id;
      }, "Customer saved.");
      case "editcustomer": return act(async function () {
        var ph = L.checkPhone(val(f, "phone")); if (!ph.ok) throw new Error(ph.message);
        var upd = { name: val(f, "name"), phone: ph.value, email: val(f, "email") || null, notes: val(f, "notes") || null, email_ok: !!val(f, "email_ok") };
        if (f.elements.sms_ok && !f.elements.sms_ok.disabled) upd.sms_ok = !!val(f, "sms_ok");
        await run(sb.from("customers").update(upd).eq("id", id)); await refresh();
        var other = ph.value && L.samePhone(S.customers, ph.value, id);
        if (other) toast("Saved. Note: " + other.name + " has the same phone number.");
      }, "Saved.");
      case "addbike": case "editbike": return act(async function () {
        var brand = val(f, "brand"), model = val(f, "model");
        if (!brand && !model) throw new Error("Enter at least a brand or a model.");
        var odo = val(f, "odometer");
        var row = { customer_id: val(f, "customer_id"), brand: brand || null, model: model || null, name: [brand, model].filter(Boolean).join(" "),
          model_year: val(f, "model_year") || null, bike_type: val(f, "bike_type") || null, serial_number: val(f, "serial_number") || null,
          odometer: odo === "" ? null : num(odo, "Odometer"), odometer_unit: val(f, "odometer_unit"),
          vehicle_type: val(f, "vehicle_type") || "ebike", drive_system: val(f, "drive_system") || null };
        var color = val(f, "color"); if (color || (k === "editbike" && bikeById(id) && bikeById(id).color)) row.color = color || null;
        // Network check: is this serial reported stolen by any eRideID shop?
        if (row.serial_number && !(k === "editbike" && bikeById(id) && bikeById(id).serial_number === row.serial_number)) {
          var hit = null; try { hit = (await rpc("network_stolen_check", { p_code: null, p_serial: row.serial_number }))[0]; } catch (e) {}
          if (hit && !hit.own_shop && !(f.elements.stolenok && f.elements.stolenok.checked)) {
            var w = f.querySelector(".stolenwarn"); if (w) w.remove();
            w = document.createElement("div"); w.className = "banner err stolenwarn"; w.setAttribute("role", "alert");
            w.innerHTML = "<b>⚠ This serial number matches a bike reported stolen</b> on " + esc(when(hit.reported_at)) + " by " + esc(hit.reporting_shop) +
              (hit.reporting_shop_phone ? " (" + esc(hit.reporting_shop_phone) + ")" : "") + ": " + esc(hit.vehicle) + (hit.color ? ", " + esc(hit.color) : "") +
              (hit.police_report ? ". Police report " + esc(hit.police_report) : "") + ". Don\'t hand the bike back or buy it. Call that shop or the police first." +
              '<label class="inline"><input type="checkbox" name="stolenok"> I\'ve checked this and want to save the bike anyway</label>';
            f.querySelector("button[type=submit]").before(w);
            throw new Error("Serial number matches a stolen bike. See the red warning.");
          }
        }
        if (k === "editbike") {
          row.notes = val(f, "notes") || null;
          var pc = val(f, "passport_code").toUpperCase(); if (pc) row.passport_code = pc;
          await run(sb.from("bikes").update(row).eq("id", id)); await refresh();
        } else {
          row.shop_id = S.shop.id;
          var rows = await run(sb.from("bikes").insert(row).select());
          await reload(); location.hash = "#/bike/" + rows[0].id;
        }
      }, "Bike saved.");
      case "additem": return act(async function () {
        var rows = await run(sb.from("inventory_items").insert({ shop_id: S.shop.id, name: val(f, "name"), sku: val(f, "sku") || null, supplier: val(f, "supplier") || null,
          cost: num(val(f, "cost") || "0", "Cost"), sale_price: num(val(f, "sale_price") || "0", "Sale price"), qty_on_hand: num(val(f, "qty_on_hand") || "0", "Starting quantity"),
          low_stock_threshold: num(val(f, "low_stock_threshold") || "0", "Reorder level") }).select());
        await reload(); location.hash = "#/item/" + rows[0].id;
      }, "Stock item saved.");
      case "edititem": return act(async function () {
        await run(sb.from("inventory_items").update({ name: val(f, "name"), sku: val(f, "sku") || null, supplier: val(f, "supplier") || null,
          cost: num(val(f, "cost") || "0", "Cost"), sale_price: num(val(f, "sale_price") || "0", "Sale price"), low_stock_threshold: num(val(f, "low_stock_threshold") || "0", "Reorder level") }).eq("id", id));
        await refresh();
      }, "Saved.");
      case "receive": case "adjust": return act(async function () {
        var q = num(val(f, "qty"), "Quantity", k === "adjust"); if (q === 0) throw new Error("Enter a quantity.");
        await rpc("adjust_inventory", { p_item: id, p_delta: q, p_reason: k, p_note: val(f, "note") || null }); await refresh();
      }, k === "receive" ? "Stock received." : "Count corrected.");
      case "shopsettings": return act(async function () {
        var r = L.percentToRate(val(f, "pct")); if (r == null) throw new Error("Enter the tax rate as a percent, like 6.5");
        await rpc("update_shop_settings", { p_shop: S.shop.id, p_name: val(f, "name"), p_tax_rate: Number(r) });
        await loadMemberships(); await render();
      }, "Shop settings saved.");
    }
  });

  /* ---------------- CSV export ---------------- */
  function exportTickets(list, name) {
    download("tickets-" + name + "-" + stamp() + ".csv", L.toCSV(list, [
      { label: "Ticket", key: "ticket_number" }, { label: "Status", get: function (t) { return L.statusLabel(t.status); } },
      { label: "Safety flag", get: function (t) { return t.safety_flag ? "yes" : ""; } }, { label: "Priority", key: "priority" },
      { label: "Customer", get: function (t) { return custName(t.customer_id); } }, { label: "Phone", get: function (t) { var c = byId(S.customers, t.customer_id); return c ? c.phone : ""; } },
      { label: "Bike", get: function (t) { return bikeName(bikeById(t.bike_id)); } }, { label: "Serial", get: function (t) { var b = bikeById(t.bike_id); return b ? b.serial_number : ""; } },
      { label: "Complaint", key: "complaint" }, { label: "Condition at drop-off", key: "intake_condition" },
      { label: "Checked in", key: "created_at" }, { label: "Updated", key: "updated_at" }, { label: "Completed", key: "completed_at" }, { label: "Archived", key: "archived_at" }
    ]));
  }
  async function exportCSV(what) {
    if (what === "tickets") return exportTickets(S.tickets, "all");
    if (what === "customers") return download("customers-" + stamp() + ".csv", L.toCSV(S.customers, [
      { label: "Name", key: "name" }, { label: "Phone", key: "phone" }, { label: "Email", key: "email" }, { label: "Notes", key: "notes" }, { label: "Added", key: "created_at" }, { label: "Archived", key: "archived_at" }]));
    if (what === "bikes") return download("bikes-" + stamp() + ".csv", L.toCSV(S.bikes, [
      { label: "Passport code", key: "passport_code" }, { label: "Owner", get: function (b) { return custName(b.customer_id); } }, { label: "Brand", key: "brand" }, { label: "Model", key: "model" },
      { label: "Year", key: "model_year" }, { label: "Type", key: "bike_type" }, { label: "Serial", key: "serial_number" }, { label: "Odometer", key: "odometer" }, { label: "Units", key: "odometer_unit" },
      { label: "Notes", key: "notes" }, { label: "Added", key: "created_at" }, { label: "Archived", key: "archived_at" }]));
    if (what === "inventory") return download("inventory-" + stamp() + ".csv", L.toCSV(S.items, [
      { label: "Name", key: "name" }, { label: "SKU", key: "sku" }, { label: "Supplier", key: "supplier" }, { label: "Cost", key: "cost" }, { label: "Sale price", key: "sale_price" },
      { label: "On hand", key: "qty_on_hand" }, { label: "Reorder at", key: "low_stock_threshold" }, { label: "Archived", key: "archived_at" }]));
    if (what === "movements") {
      var mv = await fetchAll("inventory_movements");
      return download("stock-history-" + stamp() + ".csv", L.toCSV(mv, [
        { label: "When", key: "created_at" }, { label: "Item", get: function (m) { var i = byId(S.items, m.inventory_item_id); return i ? i.name : m.inventory_item_id; } },
        { label: "SKU", get: function (m) { var i = byId(S.items, m.inventory_item_id); return i ? i.sku : ""; } }, { label: "Reason", key: "reason" }, { label: "Change", key: "delta" },
        { label: "On hand after", key: "qty_after" }, { label: "Ticket", get: function (m) { var t = m.ticket_id ? byId(S.tickets, m.ticket_id) : null; return t ? t.ticket_number : ""; } }, { label: "Note", key: "note" }]));
    }
    if (what === "estimates") {
      var vs = await fetchAll("estimate_versions"), its = await fetchAll("estimate_items");
      var vmap = {}; vs.forEach(function (v) { vmap[v.id] = v; });
      return download("estimate-lines-" + stamp() + ".csv", L.toCSV(its.filter(function (i) { return vmap[i.estimate_version_id]; }), [
        { label: "Ticket", get: function (i) { var t = byId(S.tickets, vmap[i.estimate_version_id].ticket_id); return t ? t.ticket_number : ""; } },
        { label: "Version", get: function (i) { return vmap[i.estimate_version_id].version_no; } }, { label: "Kind", get: function (i) { return vmap[i.estimate_version_id].kind; } },
        { label: "Version status", get: function (i) { return vmap[i.estimate_version_id].status; } }, { label: "Line type", key: "kind" }, { label: "Description", key: "description" },
        { label: "Qty", key: "qty" }, { label: "Price each", key: "unit_price" }, { label: "Taxable", get: function (i) { return i.taxable ? "yes" : "no"; } },
        { label: "Line amount", get: function (i) { return (L.lineCents(i.qty, i.unit_price) / 100).toFixed(2); } }]));
    }
  }

  /* ---------------- keep lists current across devices ---------------- */
  // Only refreshes list screens (dashboard, queue), never while someone is typing in a form.
  var refreshing = false;
  async function autoRefresh() {
    if (refreshing || busy || document.hidden || cam || !S.user || !S.shop || !S.loaded) return;
    var r = route(); if (r.name !== "dashboard" && r.name !== "queue" && r.name !== "ticket" && r.name !== "kitorders") return;
    var a = document.activeElement;
    if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && (a.value || (a.id !== "q" && a.id !== "scan"))) return;
    refreshing = true;
    try {
      await reload();
      // render() reloads an open ticket too, e.g. so a customer's approval through their link shows up
      if (route().name === r.name && route().id === r.id) await render();
    } catch (e) {} finally { refreshing = false; }
  }
  setInterval(autoRefresh, 30000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) autoRefresh(); });
  window.addEventListener("focus", autoRefresh);

  boot().catch(function (e) { window.__ebpStarted = true; reportError("startup", e); $root.innerHTML = '<div class="auth"><div class="card banner err">' + esc(friendly(e)) + "</div></div>"; });
})();
