/* ==========================================================
   eRideID checks: run with  node tests/run.js
   No dependencies. Exits non-zero if anything fails.
   ========================================================== */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
let failed = 0;
const fail = msg => { failed++; console.log("  FAIL  " + msg); };
const ok = msg => console.log("  ok    " + msg);

/* ---------- 0. every app script parses (a typo here blanks the whole app) ---------- */
{
  const files = fs.readdirSync(path.join(ROOT, "app")).filter(f => /\.js$/.test(f) && f !== "config.js");
  const bad = files.filter(f => { try { new (require("vm").Script)(fs.readFileSync(path.join(ROOT, "app", f), "utf8"), { filename: f }); return false; } catch (e) { fail("app/" + f + " has a syntax error: " + e.message); return true; } });
  if (!bad.length) ok("all " + files.length + " app scripts parse");
}

/* ---------- 1. app rules ---------- */
console.log("Shop app");
{
  const S = require("../app/logic.js");
  let sBad = 0; const check = (c, m) => { if (!c) { sBad++; fail("shop: " + m); } };
  // money: whole cents, same rounding as the database
  check(S.toCents("24.99") === 2499 && S.toCents("$1,024.5") === 102450 && Number.isNaN(S.toCents("12.345")) && Number.isNaN(S.toCents("abc")), "prices parse to whole cents and reject bad input");
  check(S.lineCents("1.5", "19.99") === 2999, "1.5 x $19.99 rounds half up to $29.99");
  check(S.lineCents("3", "0.10") === 30 && S.lineCents("0.33", "3.00") === 99, "line amounts don't drift");
  const t = S.totals([{ qty: 2, unit_price: "24.99", taxable: true }, { qty: 1, unit_price: "45.00", taxable: false }], "0.065");
  check(t.subtotal === 9498 && t.taxable === 4998 && t.tax === 325 && t.total === 9823, "estimate 2 x 24.99 + 45 labor at 6.5% = $98.23 (matches 003_rls_tests.sql)");
  check(S.totals([], "0.07").total === 0, "an empty estimate totals $0.00");
  check(S.totals([{ qty: 1, unit_price: "0.07", taxable: true }], "0.0700").tax === 0 && S.totals([{ qty: 1, unit_price: "7.15", taxable: true }], "0.0700").tax === 50, "tax rounds to the nearest cent, half up");
  check(S.percentToRate("6.5") === "0.0650" && S.percentToRate("7") === "0.0700" && S.percentToRate("abc") === null && S.percentToRate("150") === null, "tax percent converts to a rate");
  check(S.fmt(9823) === "$98.23" && S.fmt(123456789) === "$1,234,567.89" && S.fmt(5) === "$0.05", "money displays correctly");
  // workflow: logic.js must match the database's allowed moves exactly
  const sqlText = fs.readFileSync(path.join(ROOT, "sql/002_build28.sql"), "utf8");
  const block = (sqlText.match(/insert into public\.ticket_status_transitions[\s\S]*?on conflict do nothing;/) || [""])[0];
  const fromSql = [...block.matchAll(/\('([a-z_]+)','([a-z_]+)'\)/g)].map(m => m[1] + ">" + m[2]).sort();
  const fromJs = Object.entries(S.TRANSITIONS).flatMap(([f, tos]) => tos.map(x => f + ">" + x)).sort();
  check(fromSql.length > 10 && JSON.stringify(fromSql) === JSON.stringify(fromJs), "status moves in app/logic.js match the database exactly");
  check(!S.canMove("checked_in", "completed") && !S.canMove("completed", "in_progress") && S.canMove("ready_pickup", "completed"), "a ticket can't skip ahead or reopen once completed");
  check(S.STATUSES.every(s => S.TRANSITIONS[s.key]) && Object.keys(S.TRANSITIONS).length === S.STATUSES.length, "every status has a rule");
  // stock: only not-yet-deducted parts are offered for deduction
  const usage = [{ id: 1, consumed_at: null }, { id: 2, consumed_at: "2026-11-30T10:00:00Z" }];
  check(S.pendingDeductions(usage).map(u => u.id).join() === "1" && S.pendingDeductions(S.pendingDeductions(usage).map(u => ({ ...u, consumed_at: "x" }))).length === 0, "already-deducted parts are never offered again");
  check(/inventory_movements_one_consume_per_usage[\s\S]*where reason = 'consume'/.test(sqlText), "the database blocks a second deduction of the same part");
  check(S.isLowStock({ qty_on_hand: 2, low_stock_threshold: 3 }) && !S.isLowStock({ qty_on_hand: 5, low_stock_threshold: 3 }) && !S.isLowStock({ qty_on_hand: 0, low_stock_threshold: 0 }), "low-stock rule");
  // scanner
  const data = { bikes: [{ id: "b1", passport_code: "EBP-1A2B3C4D5E", serial_number: "SN 77" }], tickets: [{ id: "t1", ticket_number: 12 }] };
  check(S.resolveScan("EBP-1A2B3C4D5E\r", data).kind === "bike", "a scanned passport code (with Enter) finds the bike");
  check(S.resolveScan("https://ebikebuy.com/p/ebp-1a2b3c4d5e", data).kind === "bike", "a passport code inside a link still works");
  check(S.resolveScan("#12", data).kind === "ticket" && S.resolveScan("12", data).kind === "ticket", "ticket numbers resolve");
  check(S.resolveScan("sn77", data).kind === "bike", "serial numbers resolve, ignoring spaces and case");
  check(S.resolveScan("EBP-FFFFFFFFFF", data).kind === "none" && S.resolveScan("", data).kind === "none" && S.resolveScan("T-99", data).kind === "none", "unknown scans get a friendly 'not found'");
  // search
  const sd = { customers: [{ id: "c1", name: "Pat Rider", phone: "(772) 555-0199" }], bikes: [{ id: "b1", brand: "Lectric", model: "XP 3.0", name: "Lectric XP 3.0", serial_number: "LXP3-99" }],
    tickets: [{ id: "t1", ticket_number: 7, customer_id: "c1", bike_id: "b1", complaint: "Brakes" }, { id: "t2", ticket_number: 8, customer_id: "x", bike_id: "y", complaint: "Flat" }] };
  check(["#7", "7", "0199", "pat", "lectric xp", "LXP3"].every(q => S.searchTickets(q, sd).map(x => x.id).join() === "t1"), "search by ticket, phone digits, name, bike and serial");
  check(S.searchTickets("", sd).length === 2 && S.searchTickets("zzz", sd).length === 0, "empty search shows all, no match shows none");
  // CSV
  const csv = S.toCSV([{ a: 'Say "hi", ok', b: "=HYPERLINK(1)" }], [{ label: "A", key: "a" }, { label: "B", key: "b" }]);
  check(csv === 'A,B\r\n"Say ""hi"", ok",\'=HYPERLINK(1)\r\n', "CSV quotes text and stops formulas running in Excel");
  // the phone app page is built from its parts (node tools/build-app.js)
  check(require("../tools/build-app.js").build() === fs.readFileSync(path.join(ROOT, "app/index.html"), "utf8"), "app/index.html is up to date (run: node tools/build-app.js)");
  check(!/<script[^>]+src=/.test(fs.readFileSync(path.join(ROOT, "app/index.html"), "utf8")), "app page has every script built in (no separate downloads)");
  check(require("../tools/build-app.js").buildApprove() === fs.readFileSync(path.join(ROOT, "approve/index.html"), "utf8"), "approve/index.html is up to date (run: node tools/build-app.js)");
  check(require("../tools/build-app.js").buildPassport() === fs.readFileSync(path.join(ROOT, "p/index.html"), "utf8"), "p/index.html is up to date (run: node tools/build-app.js)");
  check(require("../tools/build-app.js").buildCheck() === fs.readFileSync(path.join(ROOT, "check/index.html"), "utf8"), "check/index.html is up to date (run: node tools/build-app.js)");
  check(require("../tools/build-app.js").buildKit() === fs.readFileSync(path.join(ROOT, "kit/index.html"), "utf8"), "kit/index.html is up to date (run: node tools/build-app.js)");
  check(require("../tools/build-app.js").buildProtect() === fs.readFileSync(path.join(ROOT, "protect/index.html"), "utf8"), "protect/index.html is up to date (run: node tools/build-app.js)");
  check(require("../tools/build-app.js").buildRegister() === fs.readFileSync(path.join(ROOT, "register/index.html"), "utf8"), "register/index.html is up to date (run: node tools/build-app.js)");
  check(require("../tools/build-app.js").buildLock() === fs.readFileSync(path.join(ROOT, "lock/index.html"), "utf8"), "lock/index.html is up to date (run: node tools/build-app.js)");
  check(require("../tools/build-app.js").buildRide() === fs.readFileSync(path.join(ROOT, "ride/index.html"), "utf8"), "ride/index.html is up to date (run: node tools/build-app.js)");
  { const cp = fs.readFileSync(path.join(ROOT, "check/index.html"), "utf8");
    check(!/noindex/.test(cp) && !/<script[^>]+src=/.test(cp) && !/sb_secret_|service_role/.test(cp), "check page: findable by search engines, no secret keys"); }
  { const pp = fs.readFileSync(path.join(ROOT, "p/index.html"), "utf8");
    check(/noindex/.test(pp) && /no-referrer/.test(pp) && !/<script[^>]+src=/.test(pp) && !/sb_secret_|service_role/.test(pp), "sticker page: hidden from search, no secret keys"); }
  { const ap = fs.readFileSync(path.join(ROOT, "approve/index.html"), "utf8");
    check(/noindex/.test(ap) && /no-referrer/.test(ap) && !/<script[^>]+src=/.test(ap) && !/sb_secret_|service_role/.test(ap), "approve page: hidden from search, link not leaked to other sites, no secret keys"); }
  // no secrets in the browser files
  const shopFiles = ["app/index.src.html", "app/app.js", "app/logic.js", "app/config.js", "index.html"].map(f => [f, fs.readFileSync(path.join(ROOT, f), "utf8")]);
  shopFiles.forEach(([f, txt]) => {
    if (/service_role|sb_secret_/i.test(txt.replace(/\/\/.*$/gm, "").replace(/never[^\n]*/gi, ""))) { sBad++; fail(`shop: ${f} mentions a service_role / secret key`); }
    (txt.match(/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+/g) || []).forEach(j => {
      try { if (JSON.parse(Buffer.from(j.split(".")[1], "base64").toString()).role !== "anon") { sBad++; fail(`shop: ${f} contains a key that isn't the public anon key`); } } catch (e) {}
    });
  });
  
  check(!/\bdelete\s+on\s+public\.(repair_tickets|approval_events|inventory_movements|ticket_activity_log)\s+to\s+authenticated/i.test(sqlText), "tickets, approvals, stock history and activity can't be deleted");
  if (!sBad) ok("money, status rules, stock guard, scanner, search, CSV and no secret keys");
}


/* ---------- 2. site pages ---------- */
console.log("Site");
{
  let bad = 0; const check = (c, m) => { if (!c) { bad++; fail("site: " + m); } };
  const pages = ["index.html", "privacy.html", "terms.html", "404.html", "app/index.html", "app/manifest.webmanifest", "supabase/functions/stripe-webhook/index.ts"];
  pages.forEach(p => check(fs.existsSync(path.join(ROOT, p)), p + " exists"));
  ["index.html", "privacy.html", "terms.html"].forEach(p => {
    const t = fs.readFileSync(path.join(ROOT, p), "utf8");
    for (const m of t.matchAll(/(?:href|src)="([^"#:?]+)(?:[#?][^"]*)?"/g)) {
      if (/^(https?:|mailto:|tel:|\/\/)/.test(m[1]) || m[1].startsWith("/")) continue;
      let target = path.join(ROOT, m[1]); if (m[1].endsWith("/")) target = path.join(target, "index.html");
      check(fs.existsSync(target), `${p} links to ${m[1]} which exists`);
    }
  });
  const robots = fs.readFileSync(path.join(ROOT, "robots.txt"), "utf8");
  check(/Disallow: \/app\//.test(robots), "robots.txt keeps the staff app out of search engines");
  check(/noindex/.test(fs.readFileSync(path.join(ROOT, "app/index.html"), "utf8")), "staff app page is noindex");
  for (const m of fs.readFileSync(path.join(ROOT, "sitemap.xml"), "utf8").matchAll(/erideid\.com\/([^<]*)</g)) {
    check(fs.existsSync(path.join(ROOT, m[1] || "index.html")), "sitemap entry " + (m[1] || "/") + " exists");
  }
  const landing = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  check(/name="website"/.test(landing) && /class="hp"/.test(landing), "request form has the hidden anti-spam field");
  check(!/ebikebuy/i.test(landing.replace(/EBIKEBUY_CONFIG/g, "")), "landing page has no EbikeBuy branding");
  const req = fs.readFileSync(path.join(ROOT, "sql/005_access_requests.sql"), "utf8");
  check(/revoke all on public\.access_requests from anon, authenticated/.test(req) && !/grant select[^;]*access_requests/i.test(req), "visitors can add a request but never read them");
  if (!bad) ok("pages, links, sitemap, robots, request form and its table");
}

/* ---------- 3. billing ---------- */
console.log("Billing");
{
  let bad = 0; const check = (c, m) => { if (!c) { bad++; fail("billing: " + m); } };
  const b = fs.readFileSync(path.join(ROOT, "sql/006_billing_admin.sql"), "utf8");
  ["customers", "bikes", "repair_tickets", "estimate_items", "inventory_movements", "ticket_part_usage"].forEach(t => check(b.includes("'" + t + "'"), "read-only gate covers " + t));
  check(/revoke insert, update, delete on public\.shops from anon, authenticated/.test(b), "shops can't change their own plan");
  const cfgTxt = fs.readFileSync(path.join(ROOT, "app/config.js"), "utf8");
  check(!/sk_(live|test)_|rk_(live|test)_|whsec_/.test(cfgTxt), "no Stripe secret or webhook key in browser config");
  const landing = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  check(/\$39/.test(landing) && /\$390/.test(landing) && /14-day free trial/i.test(landing), "pricing on the landing page matches the plan ($39 / $390 / 14 days)");
  try { require("child_process").execFileSync("node", [path.join(ROOT, "tests/webhook.test.mjs")], { stdio: "pipe" }); } catch (e) { bad++; fail("webhook logic tests failed:\n" + String(e.stdout)); }
  try { require("child_process").execFileSync("node", [path.join(ROOT, "tests/notify.test.mjs")], { stdio: "pipe" }); } catch (e) { bad++; fail("notify logic tests failed:\n" + String(e.stdout)); }
  for (const f of ["supabase/functions/notify/index.ts", "supabase/functions/notify/logic.js"]) {
    const src = fs.readFileSync(path.join(ROOT, f), "utf8");
    if (/AC[0-9a-f]{32}|SK[0-9a-f]{32}|re_[A-Za-z0-9]{20,}/.test(src)) { bad++; fail(f + " contains what looks like a real Twilio/Resend key"); }
  }
  if (!bad) ok("read-only gate, plan protection, no secret keys, pricing copy, Stripe webhook logic");
}


/* ---------- 3b. phone numbers ---------- */
console.log("Phone numbers");
{
  const L = require("../app/logic.js"); let bad = 0; const eq = (a, b, m) => { if (a !== b) { bad++; fail("phone: " + m + " → got " + JSON.stringify(a)); } };
  eq(L.checkPhone("7725550142").value, "(772) 555-0142", "10 digits tidied");
  eq(L.checkPhone("1-772-555-0142").value, "(772) 555-0142", "leading 1 dropped");
  eq(L.checkPhone("(772) 555-0142 ext 12").value, "(772) 555-0142 ext 12", "extension kept");
  eq(L.checkPhone("+44 20 7946 0958").value, "+44 20 7946 0958", "international kept as typed");
  eq(L.checkPhone("").value, null, "blank allowed");
  eq(L.checkPhone("555-12").ok, false, "too short refused");
  eq(L.checkPhone("call me").ok, false, "letters refused");
  eq(L.checkPhone("1234567890123456").ok, false, "too long refused");
  const cs = [{ id: "a", name: "Ann", phone: "(772) 555-0142" }, { id: "b", name: "Old", phone: "7725550199", archived_at: "2026-01-01" }];
  eq((L.samePhone(cs, "772.555.0142") || {}).name, "Ann", "same number in another format found");
  eq(L.samePhone(cs, "772.555.0142", "a"), null, "the customer being edited isn't their own duplicate");
  eq(L.samePhone(cs, "7725550199"), null, "archived customers ignored");
  if (!bad) ok("phone numbers checked and tidied; duplicate phones spotted");
}

/* ---------- 4. tech library ---------- */
console.log("Tech library");
{
  let bad = 0; const check = (c, m) => { if (!c) { bad++; fail("library: " + m); } };
  const built = require("../tools/build-library.js").build();
  const onDisk = fs.readFileSync(path.join(ROOT, "app/library-data.js"), "utf8");
  const fresh = JSON.stringify(built).replace(/<\//g, "<\\/").replace(/<!--/g, "<\\u0021--");
  check(onDisk.replace(/"built":"[0-9-]+"/, "") .includes(fresh.replace(/"built":"[0-9-]+"/, "")), "app/library-data.js is up to date (run: node tools/build-library.js)");
  // every code has a source on the maker's own site and a check date
  built.codes.codes.forEach(c => {
    const sys = built.codes.systems[c.system];
    check(sys, "code " + c.code + " has a known system");
    if (!sys) return;
    let host = ""; try { host = new URL(c.source_url).hostname; } catch (e) {}
    check(sys.source_domains.some(d => host === d || host.endsWith("." + d)), c.system + " " + c.code + " source is on the maker's site (" + host + ")");
    check(/^\d{4}-\d{2}-\d{2}$/.test(c.verified_on || ""), c.system + " " + c.code + " has a check date");
  });
  const keys = built.codes.codes.map(c => c.system + "~" + c.code);
  check(new Set(keys).size === keys.length, "no duplicate codes");
  // diagnosis flows: every path leads somewhere real and starts with the battery check
  const dx = built.diagnose;
  dx.start.options.forEach(o => check(dx.flows[o.flow], "start option points at flow " + o.flow));
  Object.entries(dx.flows).forEach(([fid, f]) => {
    check(f.steps[f.first] || dx.shared[f.first], fid + " first step exists");
    Object.entries(f.steps).forEach(([sid, st]) => {
      (st.options || []).forEach(o => check(o.next === "@flow" || f.steps[o.next] || dx.shared[o.next], fid + "/" + sid + " -> " + o.next + " exists"));
      (st.links || []).forEach(l => check(l.flow ? dx.flows[l.flow] : /^(#\/library|https:)/.test(l.href), fid + "/" + sid + " link " + (l.flow || l.href)));
    });
  });
  // links inside the app go to library screens that exist
  const routes = ["", "codes", "code", "articles", "article", "diagnose", "recalls", "checklists", "safety", "ride"];
  const slugs = new Set(built.articles.map(a => a.slug));
  const internal = [];
  built.articles.forEach(a => (a.links || []).forEach(l => internal.push(l.href)));
  Object.values(built.pages).forEach(pg => { for (const m of pg.html.matchAll(/href="([^"]+)"/g)) internal.push(m[1]); });
  internal.filter(h => h.startsWith("#/")).forEach(h => {
    const parts = h.split("?")[0].split("/");
    check(parts[1] === "library" && routes.includes(parts[2] || "") && (parts[2] !== "article" || slugs.has(parts[3])), "in-app link " + h + " goes to a real screen");
  });
  built.articles.forEach(a => check(a.slug && a.title && a.what && a.category, "article " + a.slug + " has title, summary and category"));
  check(built.articles.some(a => a.category === "Scooters"), "scooter articles are included");
  check(built.checklists.ebike && built.checklists.escooter, "e-bike and scooter checklists exist");
  built.recalls.items.forEach(r => check(/^https:\/\/www\.cpsc\.gov\//.test(r.url), "recall " + r.brand + " links to cpsc.gov"));
  // shop-neutral: no state-only law content, no single-shop branding
  const txt = JSON.stringify(built);
  check(!/florida/i.test(txt), "no Florida-only content");
  check(!/bikes plus|772-692|7726925505/i.test(txt), "no Bikes Plus branding or phone number");
  check(!/<script|on[a-z]+=/i.test(Object.values(built.pages).map(p => p.html).join("")), "reference pages contain no scripts");
  const app = fs.readFileSync(path.join(ROOT, "app/app.js"), "utf8");
  const v = fs.readFileSync(path.join(ROOT, "sql/008_vehicles.sql"), "utf8");
  check(/'ebike', 'escooter', 'other'/.test(v) && /\["ebike", "E-bike"\], \["escooter", "E-scooter"\], \["other"/.test(app), "vehicle types match between app and database");
  if (!bad) ok(built.codes.codes.length + " codes with maker sources, " + Object.keys(dx.flows).length + " diagnosis flows, " + built.articles.length + " articles, " + built.recalls.items.length + " recalls, links all resolve");
}

/* ---------- 5. "describe the problem" helper ---------- */
console.log("Describe-the-problem helper");
{
  let bad = 0; const check = (c, m) => { if (!c) { bad++; fail("helper: " + m); } };
  const g = globalThis; const prevWin = g.window; g.window = {};
  new Function(fs.readFileSync(path.join(ROOT, "app/library-data.js"), "utf8")).call(g);
  new Function(fs.readFileSync(path.join(ROOT, "app/library.js"), "utf8")).call(g);
  const X = g.window.ERXLib; g.window = prevWin;
  const ids = r => ({ f: r.flows.map(x => x.id), c: r.codes.map(x => x.id), a: r.articles.map(x => x.id) });
  let r = ids(X.suggest("motor cuts out going up hills and display shows 503", {}));
  check(r.c.includes("bosch-classic~503") && r.f.includes("no-assist") && r.a.includes("motor-cutoff"), "cut-out + 503");
  check(X.suggest("battery is swollen and smells like burning", {}).danger, "battery danger flagged");
  check(ids(X.suggest("won't charge, charger light blinks", {})).f[0] === "no-charge", "won't charge → charging diagnosis");
  check(ids(X.suggest("dead, nothing happens", {})).f[0] === "no-power", "dead → no-power diagnosis");
  r = ids(X.suggest("E010 on the display", {}));
  check(r.c.length === 1 && r.c[0] === "shimano~E010", "E010 matches only Shimano E010 (not W010)");
  check(ids(X.suggest("error 10", { drive: "bafang" })).c[0] === "bafang~10", "bare number uses the bike's motor system");
  check(ids(X.suggest("squeaky brakes", { vehicle: "ebike" })).a[0] !== "scooter-brakes", "e-bike tickets rank bike articles first");
  check(ids(X.suggest("squeaky brakes", { vehicle: "escooter" })).a[0] === "scooter-brakes", "scooter tickets rank scooter articles first");
  check(ids(X.suggest("48v battery 20 mph", {})).c.length === 0, "voltages and speeds aren't mistaken for error codes");
  const html = X.suggestHtml("<img src=x onerror=alert(1)> cuts out", null, {}, false);
  check(!/<img/i.test(html), "typed text never becomes page code");
  if (!bad) ok("plain-word complaints point to the right diagnosis, codes and parts");
}

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
