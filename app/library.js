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
    return head("Tech library", q) +
      '<div class="card"><form data-form="libsearch" role="search"><label for="ls">Search codes, parts, symptoms and recalls</label><div class="row" style="justify-content:flex-start"><input id="ls" name="s" type="search" value="' + esc(q.s || "") + '" placeholder="e.g. 503, torque sensor, won\'t charge, Rad Power" style="flex:1 1 260px">' +
      (q.ticket ? '<input type="hidden" name="ticket" value="' + esc(q.ticket) + '">' : "") + '<button class="btn" type="submit">Search</button></div></form></div>' + res +
      '<div class="libtiles">' + tiles.map(function (t) { return '<a class="card libtile" href="' + link(t[0], q) + '"><b>' + esc(t[1]) + '</b><span class="small muted">' + esc(t[2]) + "</span></a>"; }).join("") + "</div>" +
      '<p class="small muted">General reference, not a substitute for the maker\'s service documentation. Error codes link to the maker\'s source. Library updated ' + esc(D.built) + ".</p>";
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
