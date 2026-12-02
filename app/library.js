/* eRideID · Tech library screens (#/library/...).
   Data comes from window.ERX_LIB (app/library-data.js, built by tools/build-library.js).
   Every view returns HTML; all text from the data is escaped except the three
   reference pages, which are our own reviewed HTML in library/pages/. */
(function () {
  var D = window.ERX_LIB;
  function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function qs(q, extra) {
    var o = {}; if (q.ticket) o.ticket = q.ticket; Object.keys(extra || {}).forEach(function (k) { if (extra[k] != null && extra[k] !== "") o[k] = extra[k]; });
    var s = Object.keys(o).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(o[k]); }).join("&");
    return s ? "?" + s : "";
  }
  function link(path, q, extra) { return "#/library" + (path ? "/" + path : "") + qs(q, extra); }
  function head(title, q, back) {
    var t = q.ticket ? '<a class="btn lime" href="#/ticket/' + esc(q.ticket) + '">Back to ticket</a>' : "";
    return '<div class="row" style="margin-bottom:12px"><h1>' + esc(title) + '</h1><span>' + (back ? '<a class="btn ghost" href="' + back + '">Back</a>' : "") + t + "</span></div>" +
      (q.ticket ? '<div class="banner pilot small">Working on a ticket: use <b>Add to ticket</b> to save what you find to its activity.</div>' : "");
  }
  // "Add to ticket" button: the app's click handler saves data-text as a ticket note.
  function addBtn(q, text) {
    if (!q.ticket) return "";
    return ' <button class="btn lime small no-print" type="button" data-action="libnote" data-ticket="' + esc(q.ticket) + '" data-text="' + esc(text.slice(0, 1000)) + '">Add to ticket</button>';
  }
  function sevPill(s) { return '<span class="pill lib-' + esc(s || "check") + '">' + esc({ danger: "Danger", stop: "Stop riding", check: "Check" }[s] || s || "Check") + "</span>"; }
  function list(items) { return items && items.length ? "<ul>" + items.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>" : ""; }
  function linksHtml(links, q) {
    return (links || []).map(function (l) {
      if (l.flow) return '<a class="btn ghost small" href="' + link("diagnose/" + l.flow + "/battery-check", q) + '">' + esc(l.label) + "</a>";
      var ext = /^https?:/.test(l.href);
      return '<a class="btn ghost small" href="' + esc(ext ? l.href : l.href + (q.ticket ? (l.href.indexOf("?") === -1 ? "?" : "&") + "ticket=" + encodeURIComponent(q.ticket) : "")) + '"' + (ext ? ' target="_blank" rel="noopener"' : "") + ">" + esc(l.label) + (ext ? " ↗" : "") + "</a>";
    }).join(" ");
  }
  function sysName(id) { var s = D.codes.systems[id]; return s ? s.name : id; }

  /* ---------- home + search ---------- */
  function vHome(q) {
    var term = (q.s || "").trim().toLowerCase();
    var tiles = [
      ["diagnose", "Guided diagnosis", "Step-by-step questions for no power, no assist, won't charge and warning lights."],
      ["codes", "Error codes", D.codes.codes.length + " codes for " + Object.keys(D.codes.systems).map(sysName).join(", ") + ", each checked against the maker's own documentation."],
      ["articles", "Parts & how they work", D.articles.length + " plain-English articles: motors, batteries, sensors, brakes, scooters."],
      ["recalls", "Recalls & warnings", D.recalls.items.length + " U.S. CPSC recalls and warnings for e-bikes and batteries."],
      ["safety", "Battery safety", "Warning signs, what to do with a damaged battery, charging and storage."],
      ["checklists", "Intake checklists", "E-bike and e-scooter inspection lists you can drop into a ticket."],
      ["ride", "Pre-ride check", "A printable handout for customers at pickup."]
    ];
    var res = "";
    if (term) {
      var words = term.split(/\s+/);
      var hit = function (text) { text = text.toLowerCase(); return words.every(function (w) { return text.indexOf(w) !== -1; }); };
      var codes = D.codes.codes.filter(function (c) { return hit([sysName(c.system), c.system, c.code, c.title, c.plain, c.maker_says].join(" ")); }).slice(0, 25);
      var arts = D.articles.filter(function (a) { return hit([a.title, a.category, (a.aka || []).join(" "), (a.keywords || []).join(" "), a.what, (a.symptoms || []).join(" ")].join(" ")); }).slice(0, 25);
      var recs = D.recalls.items.filter(function (r) { return hit([r.brand, r.product, r.hazard].join(" ")); }).slice(0, 15);
      res = '<div class="card"><h2>Results for “' + esc(q.s) + '”</h2>' +
        (codes.length ? "<h3>Error codes</h3><ul>" + codes.map(function (c) { return '<li><a href="' + link("code/" + c.system + "~" + c.code, q) + '">' + esc(sysName(c.system)) + " " + esc(c.code) + "</a>: " + esc(c.title) + "</li>"; }).join("") + "</ul>" : "") +
        (arts.length ? "<h3>Articles</h3><ul>" + arts.map(function (a) { return '<li><a href="' + link("article/" + a.slug, q) + '">' + esc(a.title) + '</a> <span class="muted small">' + esc(a.category) + "</span></li>"; }).join("") + "</ul>" : "") +
        (recs.length ? "<h3>Recalls</h3><ul>" + recs.map(function (r) { return "<li>" + esc(r.brand) + ": " + esc(r.product) + ' <a href="' + esc(r.url) + '" target="_blank" rel="noopener">cpsc.gov ↗</a></li>'; }).join("") + "</ul>" : "") +
        (codes.length + arts.length + recs.length ? "" : '<div class="empty">Nothing matches. Try fewer words, a code number, or a part name.</div>') + "</div>";
    }
    var describe = '<div class="card"><h2>Describe the problem</h2><form data-form="libdescribe"><label for="ld">What the customer says, in plain words</label>' +
      '<textarea id="ld" name="t" rows="2" maxlength="400" placeholder="e.g. motor cuts out going up hills and the display shows 503">' + esc(q.t || "") + "</textarea>" +
      (q.ticket ? '<input type="hidden" name="ticket" value="' + esc(q.ticket) + '">' : "") + '<div class="row" style="justify-content:flex-start;margin-top:8px"><button class="btn" type="submit">Suggest what to check</button></div></form>' +
      (q.t ? '<div class="sgwrap" id="sgres">' + suggestHtml(q.t, q, {}) + "</div>" : "") + "</div>";
    return head("Tech library", q) + describe +
      '<div class="card"><form data-form="libsearch" role="search"><label for="ls">Search codes, parts, symptoms and recalls</label><div class="row" style="justify-content:flex-start"><input id="ls" name="s" type="search" value="' + esc(q.s || "") + '" placeholder="e.g. 503, torque sensor, won\'t charge, Rad Power" style="flex:1 1 260px">' +
      (q.ticket ? '<input type="hidden" name="ticket" value="' + esc(q.ticket) + '">' : "") + '<button class="btn" type="submit">Search</button></div></form></div>' + res +
      '<div class="libtiles">' + tiles.map(function (t) { return '<a class="card libtile" href="' + link(t[0], q) + '"><b>' + esc(t[1]) + '</b><span class="small muted">' + esc(t[2]) + "</span></a>"; }).join("") + "</div>" +
      '<p class="small muted">General reference, not a substitute for the maker\'s service documentation. Error codes link to the maker\'s source. Library updated ' + esc(D.built) + ".</p>";
  }


  /* ---------- "describe the problem" helper ----------
     Plain-word complaint in, ranked suggestions out: which guided diagnosis to run,
     which error codes match, and which articles explain the likely parts.
     Simple word matching on our own library: nothing is sent anywhere. */
  var SAME = [ // ways customers say the same thing → one word the library uses
    [/\b(dead|won'?t (turn|switch|power) on|doesn'?t (turn|switch) on|no power at all|nothing happens|won'?t start|display (is )?(off|blank|dark))\b/g, " nopower "],
    [/\b(no assist|motor (won'?t|doesn'?t|isn'?t) (help|work|run|kick in)|no motor|assist (stopped|not working|gone)|pedal assist (stopped|not working)|no boost|feels like a regular bike)\b/g, " noassist "],
    [/\b(cuts? (out|off)|shuts? (off|down)|turns? off (by itself|while riding)|dies|stalls|keeps stopping|intermittent|in and out)\b/g, " cutout "],
    [/\b(won'?t charge|not charging|doesn'?t charge|stopped charging|charger (light|blink|flash)\w*|charging light)\b/g, " nocharge "],
    [/\b(error|err|fault|warning|code)\b/g, " errcode "],
    [/\b(weak|sluggish|slow on hills|struggles? (up )?hills?|less power|no power (up )?hills?|jerky|surges?|lags?|delayed?)\b/g, " weakassist "],
    [/\b(range (dropped|is down|worse)|doesn'?t last|dies? fast|battery drains?|loses charge|short range)\b/g, " rangeloss "],
    [/\b(swell\w*|swollen|bulg\w*|smok\w*|burn(ing|t)? smell|hot battery|battery (is )?hot|melt\w*|hiss\w*|fire|sparks?)\b/g, " danger "],
    [/\b(squeal\w*|squeak\w*|grind\w*|spongy|soft lever|won'?t stop|brakes? (weak|bad))\b/g, " brakes "],
    [/\b(click\w*|knock\w*|clunk\w*|grind(ing)? noise|rattl\w*|noise)\b/g, " noise "],
    [/\b(wobbl\w*|loose (stem|handlebar|bars)|stem play|folding)\b/g, " wobble "],
    [/\b(flat|puncture\w*|tire (keeps )?going flat|low tire)\b/g, " flat "],
    [/\b(speed (shows|reads|stuck at) (0|zero)|speedometer|no speed)\b/g, " speedzero "],
    [/\b(wet|rain|washed|puddle|water)\b/g, " water "],
    [/\b(throttle)\b/g, " throttle "],
    [/\b(shifting|skips?|skipping|gears?|derailleur)\b/g, " gears "]
  ];
  var CONCEPTS = { // concept → [flows, article slugs] it points to
    nopower: [["no-power"], ["display", "lithium-ion-battery", "battery-connectors", "bms"]],
    noassist: [["no-assist"], ["pedal-assist", "cadence-sensor", "torque-sensor", "motor-cutoff", "speed-sensor"]],
    cutout: [["no-assist", "no-power"], ["motor-cutoff", "bms", "battery-connectors", "motor-controller"]],
    nocharge: [["no-charge"], ["charger", "battery-connectors", "bms", "battery-aging"]],
    errcode: [["error-code"], ["error-codes", "display", "firmware"]],
    weakassist: [["no-assist"], ["torque-sensor", "cadence-sensor", "battery-aging", "torque-output"]],
    rangeloss: [[], ["battery-aging", "watt-hours", "tire-pressure", "battery-storage"]],
    danger: [["no-charge"], ["lithium-ion-battery", "bms", "water-exposure"]],
    brakes: [[], ["brake-pads", "hydraulic-disc-brakes", "rotors", "scooter-brakes"]],
    noise: [[], ["hub-motor", "mid-drive-motor", "chain", "derailleur"]],
    wobble: [[], ["scooter-folding-stem"]],
    flat: [[], ["tire-pressure", "scooter-tires"]],
    speedzero: [["no-assist"], ["speed-sensor"]],
    water: [[], ["water-exposure", "scooter-water"]],
    throttle: [["no-assist"], ["throttle", "motor-cutoff"]],
    gears: [[], ["derailleur", "chain"]]
  };
  var STOP = /\b(the|a|an|my|it|its|is|was|and|or|to|of|on|in|at|when|with|but|bike|ebike|e-bike|scooter|customer|says|said|that|this|for|just|very|really|now|then|after|sometimes|keeps?|has|have|had|be|been|not|no|won't|wont|doesn't|doesnt|isn't|working|works|work|anymore|any|all|bit|lot|little|going|goes|gets?|got|shows?|showing)\b/g;
  function suggest(text, ctx) {
    ctx = ctx || {};
    var raw = String(text || "").toLowerCase().replace(/[’`]/g, "'"), t = " " + raw + " ";
    SAME.forEach(function (rule) { t = t.replace(rule[0], rule[1]); });
    var concepts = Object.keys(CONCEPTS).filter(function (c) { return t.indexOf(" " + c + " ") !== -1; });
    var score = {}, why = {};
    function add(key, n, reason) { score[key] = (score[key] || 0) + n; if (reason && !why[key]) why[key] = reason; }
    concepts.forEach(function (c) {
      CONCEPTS[c][0].forEach(function (f, i) { add("flow:" + f, 10 - i * 3, c); });
      CONCEPTS[c][1].forEach(function (a, i) { add("article:" + a, 6 - Math.min(i, 3), c); });
    });
    // error code numbers typed in (e.g. 503, E010, "error 21")
    var nums = raw.match(/\b[ew]?\d{2,3}\b/gi) || [];
    nums.forEach(function (n) {
      var u = n.toUpperCase(), bare = u.replace(/^[EW]/, "");
      D.codes.codes.forEach(function (c) {
        var cc = String(c.code).toUpperCase();
        var typedLetter = /^[EW]/.test(u), codeLetter = /^[EW]/.test(cc);
        var match = cc === u || (!typedLetter && !codeLetter && cc.replace(/^0+/, "") === bare.replace(/^0+/, "")) ||
          (typedLetter && codeLetter && cc[0] === u[0] && cc.slice(1).replace(/^0+/, "") === bare.replace(/^0+/, ""));
        if (match) {
          add("code:" + c.system + "~" + c.code, ctx.drive && ctx.drive !== c.system ? 4 : 14, "code");
        }
      });
      if (nums.length) add("flow:error-code", 3, "errcode");
    });
    // a matched code names a part ("Speed sensor error") → suggest that part's article
    Object.keys(score).filter(function (k) { return k.indexOf("code:") === 0; }).forEach(function (k) {
      var kk = k.slice(5).split("~"), c = D.codes.codes.filter(function (x) { return x.system === kk[0] && String(x.code) === kk[1]; })[0];
      if (!c) return;
      var ct = (c.title + " " + c.plain).toLowerCase();
      D.articles.forEach(function (a) {
        var name = a.title.toLowerCase().replace(/\(.*?\)/g, "").trim();
        if (name.length > 4 && ct.indexOf(name) !== -1) add("article:" + a.slug, 9, "code");
      });
    });
    // plain word overlap with article keywords and names
    var words = t.replace(STOP, " ").split(/[^a-z0-9']+/).filter(function (w) { return w.length > 2 && !CONCEPTS[w]; });
    D.articles.forEach(function (a) {
      var hay = " " + [a.title, (a.aka || []).join(" "), (a.keywords || []).join(" ")].join(" ").toLowerCase() + " ";
      (a.keywords || []).concat(a.aka || []).forEach(function (k) { if (k.length > 3 && raw.indexOf(k.toLowerCase()) !== -1) add("article:" + a.slug, 5, "words"); });
      words.forEach(function (w) { if (hay.indexOf(" " + w) !== -1) add("article:" + a.slug, 1, "words"); });
      if (score["article:" + a.slug] && a.category === "Scooters" && ctx.vehicle) add("article:" + a.slug, ctx.vehicle === "escooter" ? 3 : -4);
    });
    var out = Object.keys(score).filter(function (k) { return score[k] >= 2; }).map(function (k) {
      var i = k.indexOf(":"), type = k.slice(0, i), id = k.slice(i + 1), item = { type: type, id: id, score: score[k], why: why[k] };
      if (type === "flow") { item.title = DX.flows[id] ? DX.flows[id].title : id; item.path = "diagnose/" + id + "/battery-check"; }
      if (type === "article") { var a = D.articles.filter(function (x) { return x.slug === id; })[0]; if (!a) return null; item.title = a.title; item.sub = a.what; item.path = "article/" + id; }
      if (type === "code") { var kk = id.split("~"), c = D.codes.codes.filter(function (x) { return x.system === kk[0] && String(x.code) === kk[1]; })[0]; if (!c) return null; item.title = sysName(c.system) + " " + c.code + ": " + c.title; item.sub = c.plain; item.path = "code/" + id; item.severity = c.severity; }
      return item;
    }).filter(Boolean).sort(function (a, b) { return b.score - a.score; });
    return { danger: concepts.indexOf("danger") !== -1, flows: out.filter(function (x) { return x.type === "flow"; }).slice(0, 2),
      codes: out.filter(function (x) { return x.type === "code"; }).slice(0, 4), articles: out.filter(function (x) { return x.type === "article"; }).slice(0, 5) };
  }
  function suggestHtml(text, q, ctx, compact) {
    var r = suggest(text, ctx);
    if (!r.flows.length && !r.codes.length && !r.articles.length && !r.danger) return compact ? "" : '<div class="empty">No match yet. Try the symptom in a few words, like "won\'t charge", "cuts out on hills" or an error code.</div>';
    var li = function (x) { return '<li><a href="' + link(x.path, q) + '">' + esc(x.title) + "</a>" + (x.sub && !compact ? '<br><span class="small muted">' + esc(x.sub) + "</span>" : "") + "</li>"; };
    return (r.danger ? '<div class="banner err small"><b>Possible battery danger.</b> Swelling, heat, smoke, a burning smell or hissing: keep it away from people and anything flammable, don\'t charge it, and call 911 if it smokes or catches fire. <a href="' + link("safety", q) + '">Battery safety</a></div>' : "") +
      (r.flows.length ? '<div class="sg"><b class="small">Start with</b><ul>' + r.flows.map(li).join("") + "</ul></div>" : "") +
      (r.codes.length ? '<div class="sg"><b class="small">Matching error codes</b><ul>' + r.codes.map(li).join("") + "</ul></div>" : "") +
      (r.articles.length ? '<div class="sg"><b class="small">Likely parts to check</b><ul>' + r.articles.map(li).join("") + "</ul></div>" : "");
  }

  /* ---------- error codes ---------- */
  function vCodes(q) {
    var sys = q.sys && D.codes.systems[q.sys] ? q.sys : "";
    var term = (q.c || "").trim().toLowerCase();
    var rows = D.codes.codes.filter(function (c) { return (!sys || c.system === sys) && (!term || (c.code + " " + c.title + " " + c.plain).toLowerCase().indexOf(term) !== -1); });
    var s = sys ? D.codes.systems[sys] : null;
    return head("Error codes", q, link("", q)) +
      '<div class="card"><p class="small">A code number means nothing on its own: <b>503 on a Bosch is not 503 on anything else.</b> Pick the motor system first.</p><div class="row" style="justify-content:flex-start;flex-wrap:wrap">' +
      '<a class="btn' + (sys ? " ghost" : "") + ' small" href="' + link("codes", q, { c: q.c }) + '">All</a>' +
      Object.keys(D.codes.systems).map(function (id) { return '<a class="btn' + (sys === id ? "" : " ghost") + ' small" href="' + link("codes", q, { sys: id, c: q.c }) + '">' + esc(sysName(id)) + "</a>"; }).join("") + "</div>" +
      '<form data-form="libcodes" class="row" style="justify-content:flex-start;margin-top:10px"><input type="hidden" name="sys" value="' + esc(sys) + '">' + (q.ticket ? '<input type="hidden" name="ticket" value="' + esc(q.ticket) + '">' : "") +
      '<div style="flex:1 1 220px"><label for="lc">Code or words</label><input id="lc" name="c" value="' + esc(q.c || "") + '" placeholder="e.g. 503 or E010"></div><button class="btn" type="submit">Find</button></form>' +
      (s ? '<p class="small"><b>' + esc(s.label) + ".</b> Applies to " + esc(s.applies) + ' <a href="' + esc(s.official) + '" target="_blank" rel="noopener">' + esc(s.official_label) + " ↗</a></p>" + (s.display_warning ? '<p class="small banner pilot">' + esc(s.display_warning) + "</p>" : "") : "") + "</div>" +
      '<div class="card">' + (rows.length ? '<div class="tablewrap"><table><thead><tr><th>System</th><th>Code</th><th>Meaning</th><th>Level</th></tr></thead><tbody>' + rows.map(function (c) {
        var h = link("code/" + c.system + "~" + c.code, q);
        return '<tr class="click" data-href="' + h + '"><td>' + esc(sysName(c.system)) + '</td><td class="mono"><a href="' + h + '">' + esc(c.code) + "</a></td><td>" + esc(c.title) + "</td><td>" + sevPill(c.severity) + "</td></tr>";
      }).join("") + "</tbody></table></div>" : '<div class="empty">No codes match. The library covers ' + Object.keys(D.codes.systems).map(sysName).join(", ") + " so far; for other systems use the maker's documentation.</div>") + "</div>";
  }
  function vCode(id, q) {
    var k = (id || "").split("~"), c = D.codes.codes.filter(function (x) { return x.system === k[0] && String(x.code) === k[1]; })[0];
    if (!c) return head("Code not found", q, link("codes", q));
    var s = D.codes.systems[c.system] || {};
    var note = "Error code " + sysName(c.system) + " " + c.code + ": " + c.title + ". " + c.plain + " Maker's fix: " + (c.maker_fix || []).join(" ") + " Source: " + c.source_url;
    return head(sysName(c.system) + " " + c.code, q, link("codes", q, { sys: c.system })) +
      '<div class="card"><h2>' + esc(c.title) + " " + sevPill(c.severity) + addBtn(q, note) + "</h2><p>" + esc(c.plain) + "</p>" +
      "<h3>What " + esc(s.name || "the maker") + " says</h3><p>" + esc(c.maker_says) + "</p>" +
      (c.maker_fix && c.maker_fix.length ? "<h3>Maker's suggested fix</h3>" + list(c.maker_fix) : "") +
      '<p class="small muted">Source: <a href="' + esc(c.source_url) + '" target="_blank" rel="noopener">' + esc(c.source_label || s.official_label || c.source_url) + " ↗</a>, checked " + esc(c.verified_on) + ". Follow the maker's page for exact wording.</p></div>";
  }

  /* ---------- articles ---------- */
  function vArticles(q) {
    var cats = {};
    D.articles.forEach(function (a) { (cats[a.category] = cats[a.category] || []).push(a); });
    return head("Parts & how they work", q, link("", q)) + Object.keys(cats).map(function (cat) {
      return '<div class="card"><h2>' + esc(cat) + '</h2><div class="libtiles">' + cats[cat].map(function (a) {
        return '<a class="libtile small" href="' + link("article/" + a.slug, q) + '"><b>' + esc(a.title) + '</b><span class="muted">' + esc(a.what) + "</span></a>";
      }).join("") + "</div></div>";
    }).join("");
  }
  function vArticle(slug, q) {
    var a = D.articles.filter(function (x) { return x.slug === slug; })[0];
    if (!a) return head("Article not found", q, link("articles", q));
    var bySlug = {}; D.articles.forEach(function (x) { bySlug[x.slug] = x; });
    return head(a.title, q, link("articles", q)) +
      '<div class="card"><p class="muted small">' + esc(a.category) + (a.aka && a.aka.length ? " · also called " + esc(a.aka.join(", ")) : "") + "</p>" +
      "<p><b>" + esc(a.what) + "</b></p><p>" + esc(a.does) + "</p>" +
      (a.symptoms && a.symptoms.length ? "<h3>Signs of trouble</h3>" + list(a.symptoms) : "") +
      (a.checks && a.checks.length ? "<h3>Checks</h3>" + list(a.checks) : "") +
      (a.care && a.care.length ? "<h3>Care</h3>" + list(a.care) : "") +
      (a.diagnose && D.diagnose.flows[a.diagnose] ? '<p><a class="btn small" href="' + link("diagnose/" + a.diagnose + "/battery-check", q) + '">Run the diagnosis: ' + esc(D.diagnose.flows[a.diagnose].title) + "</a></p>" : "") +
      (a.links && a.links.length ? "<p>" + linksHtml(a.links, q) + "</p>" : "") +
      (a.related && a.related.length ? '<p class="small">Related: ' + a.related.map(function (r) { return bySlug[r] ? '<a href="' + link("article/" + r, q) + '">' + esc(bySlug[r].title) + "</a>" : ""; }).filter(Boolean).join(" · ") + "</p>" : "") + "</div>";
  }

  /* ---------- guided diagnosis ---------- */
  var DX = D.diagnose;
  function step(flow, id) { return DX.shared[id] || (DX.flows[flow] && DX.flows[flow].steps[id]); }
  // Customer-facing calls to action ("bring it in", "call us") don't apply inside a shop.
  function shopHelp(t) { return t && !/\b(us|we|we'll|we're|our)\b|bring it/i.test(t) ? t : ""; }
  function vDiagnose(parts, q) {
    var path = parts.slice(2), base = link("diagnose", q);
    if (!path.length || !DX.flows[path[0]]) {
      return head("Guided diagnosis", q, link("", q)) + '<div class="card"><h2>What\'s happening with the vehicle?</h2><p class="small muted">Works for e-bikes and e-scooters: battery, charging, power and warning-light problems. Every path starts with the battery safety check.</p><div class="dxopts">' +
        DX.start.options.map(function (o) { return '<a class="btn ghost dxopt" href="' + link("diagnose/" + o.flow + "/battery-check", q) + '">' + esc(o.label) + "</a>"; }).join("") + "</div></div>";
    }
    var flow = path[0], ids = path.slice(1);
    if (!ids.length) ids = ["battery-check"];
    for (var i = 0; i < ids.length; i++) if (!step(flow, ids[i])) return head("Guided diagnosis", q, base) + '<div class="card empty">That step doesn\'t exist. <a href="' + base + '">Start over</a></div>';
    var st = step(flow, ids[ids.length - 1]);
    var here = "diagnose/" + [flow].concat(ids).map(encodeURIComponent).join("/");
    var back = ids.length > 1 ? link("diagnose/" + [flow].concat(ids.slice(0, -1)).join("/"), q) : base;
    var trail = '<p class="small muted">' + esc(DX.flows[flow].title) + " · step " + ids.length + ' · <a href="' + base + '">Start over</a></p>';
    if (!st.result) {
      var help = shopHelp(st.help);
      return head("Guided diagnosis", q, back) + '<div class="card">' + trail + "<h2>" + esc(st.q) + "</h2>" + (help ? '<p class="muted">' + esc(help) + "</p>" : "") +
        '<div class="dxopts">' + st.options.map(function (o) {
          var nx = o.next === "@flow" ? DX.flows[flow].first : o.next;
          return '<a class="btn ghost dxopt" href="' + link(here + "/" + encodeURIComponent(nx), q) + '">' + esc(o.label) + "</a>";
        }).join("") + "</div></div>";
    }
    var asked = ids.slice(0, -1).map(function (id, n) {
      var s = step(flow, id), nextId = ids[n + 1];
      var opt = (s.options || []).filter(function (o) { return (o.next === "@flow" ? DX.flows[flow].first : o.next) === nextId; })[0];
      return s.q + " " + (opt ? opt.label : "");
    });
    var note = "Diagnosis (" + DX.flows[flow].title + "): " + st.title + " [" + st.confidence + "]. " + st.why + " Checks: " + (st.checks || []).join(" ") + " Answers: " + asked.join(" / ");
    return head("Guided diagnosis", q, back) +
      '<div class="card dxresult lib-' + esc(st.level) + '">' + trail + (st.call911 ? '<p class="banner err"><b>Smoke, flames, hissing or popping: get everyone away and call 911.</b></p>' : "") +
      "<h2>" + esc(st.title) + " " + sevPill(st.level) + ' <span class="pill">' + esc(st.confidence) + "</span>" + addBtn(q, note) + "</h2><p>" + esc(st.why) + "</p>" +
      (st.checks && st.checks.length ? "<h3>Do this</h3>" + list(st.checks) : "") +
      (st.links && st.links.length ? "<p>" + linksHtml(st.links, q) + "</p>" : "") +
      '<details class="small"><summary>Answers given</summary>' + list(asked) + "</details></div>";
  }

  /* ---------- recalls ---------- */
  function vRecalls(q) {
    var term = (q.s || "").toLowerCase();
    var rows = D.recalls.items.filter(function (r) { return !term || [r.brand, r.product, r.hazard, r.remedy].join(" ").toLowerCase().indexOf(term) !== -1; });
    return head("Recalls & warnings", q, link("", q)) +
      D.recalls.notices.map(function (n) { return '<div class="banner pilot small"><b>' + esc(n.title) + ".</b> " + esc(n.detail) + ' <a href="' + esc(n.url) + '" target="_blank" rel="noopener">cpsc.gov ↗</a></div>'; }).join("") +
      '<div class="card"><form data-form="librecalls" class="row" style="justify-content:flex-start">' + (q.ticket ? '<input type="hidden" name="ticket" value="' + esc(q.ticket) + '">' : "") +
      '<div style="flex:1 1 240px"><label for="lr">Brand or model</label><input id="lr" name="s" value="' + esc(q.s || "") + '" placeholder="e.g. Rad, Jetson, battery"></div><button class="btn" type="submit">Find</button></form>' +
      '<p class="small muted">From cpsc.gov, checked ' + esc(D.recalls.checked_on) + '. Always confirm on <a href="https://www.cpsc.gov/Recalls" target="_blank" rel="noopener">cpsc.gov/Recalls ↗</a>; new recalls appear every month.</p>' +
      (rows.length ? '<div class="tablewrap"><table><thead><tr><th>Date</th><th>Brand</th><th>Product</th><th>Hazard</th><th>Remedy</th></tr></thead><tbody>' + rows.map(function (r) {
        return "<tr><td class=small>" + esc(r.date) + (r.type === "warning" ? ' <span class="pill lib-danger">Warning</span>' : "") + "</td><td>" + esc(r.brand) + "</td><td>" + esc(r.product) + "</td><td>" + esc(r.hazard) + '</td><td class="small">' + esc(r.remedy) + ' <a href="' + esc(r.url) + '" target="_blank" rel="noopener">↗</a>' +
          addBtn(q, "Recall check: " + r.brand + " " + r.product + ". Hazard: " + r.hazard + ". Remedy: " + r.remedy + ". " + r.url) + "</td></tr>";
      }).join("") + "</tbody></table></div>" : '<div class="empty">No recalls in this list match. Search cpsc.gov to be sure.</div>') + "</div>";
  }

  /* ---------- checklists & pages ---------- */
  function vChecklists(q) {
    return head("Intake checklists", q, link("", q)) + Object.keys(D.checklists).map(function (k) {
      var c = D.checklists[k];
      return '<div class="card"><h2>' + esc(c.title) + (q.ticket ? ' <button class="btn lime small no-print" type="button" data-action="libchecklist" data-ticket="' + esc(q.ticket) + '" data-kind="' + esc(k) + '">Put in ticket findings</button>' : "") +
        '</h2><ul class="libchk">' + c.items.map(function (i) { return '<li><label><input type="checkbox"> ' + esc(i) + "</label></li>"; }).join("") + "</ul></div>";
    }).join("") + '<p class="no-print"><button class="btn ghost" data-action="print">Print</button></p>';
  }
  function vPage(key, q) {
    var p = D.pages[key];
    return head(p.title, q, link("", q)) + '<div class="card libpage">' + p.html + '</div><p class="no-print"><button class="btn ghost" data-action="print">Print</button></p>';
  }

  function checklistText(kind) {
    var c = D.checklists[kind] || D.checklists.ebike;
    return c.title + ":\n" + c.items.map(function (i) { return "[ ] " + i; }).join("\n");
  }

  window.ERXLib = {
    data: D,
    checklistText: checklistText,
    suggest: suggest,
    suggestHtml: function (text, ticketId, ctx, compact) { return suggestHtml(text, ticketId ? { ticket: ticketId } : {}, ctx, compact); },
    systems: function () { return Object.keys(D.codes.systems).map(function (id) { return [id, D.codes.systems[id].name]; }); },
    view: function (r) {
      var parts = r.parts || [], q = r.q || {}, sub = parts[1] || "";
      switch (sub) {
        case "codes": return vCodes(q);
        case "code": return vCode(parts[2], q);
        case "articles": return vArticles(q);
        case "article": return vArticle(parts[2], q);
        case "diagnose": return vDiagnose(parts, q);
        case "recalls": return vRecalls(q);
        case "checklists": return vChecklists(q);
        case "safety": return vPage("safety", q);
        case "ride": return vPage("ride", q);
        default: return vHome(q);
      }
    }
  };
})();
