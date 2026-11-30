// Builds app/library-data.js (the Tech library) from the files in library/:
//   error-codes.json  maker error codes, each with a source on the maker's site
//   learn.json        plain-English articles
//   extra.json        eRideID additions: scooter articles + intake checklists
//   recalls.json      CPSC recalls and warnings
//   diagnose-data.js  guided diagnosis question flows
//   pages/*.html      battery safety, pre-ride check
//
// Run after editing anything in library/:
//   node tools/build-library.js && node tools/build-app.js
const fs = require("fs"), path = require("path"), vm = require("vm");
const ROOT = path.join(__dirname, "..");
const LIB = path.join(ROOT, "library");
const readJson = f => JSON.parse(fs.readFileSync(path.join(LIB, f), "utf8"));

// Links that pointed at EbikeBuy pages now point inside the app.
const PAGE_ROUTES = {
  "battery-safety.html": "#/library/safety",
  "ride-ready.html": "#/library/ride",
  "recalls.html": "#/library/recalls",
  "error-codes/index.html": "#/library/codes",
  "error-codes/bafang.html": "#/library/codes?sys=bafang",
  "error-codes/bosch.html": "#/library/codes?sys=bosch-classic",
  "error-codes/shimano.html": "#/library/codes?sys=shimano",
  "diagnose.html": "#/library/diagnose"
};
function mapHref(href) {
  if (!href) return null;
  if (/^(https?:|tel:|#\/)/.test(href)) return href;
  const clean = href.replace(/^(\.\.\/)+/, "");
  if (PAGE_ROUTES[clean]) return PAGE_ROUTES[clean];
  const learn = clean.match(/^learn\/([a-z0-9-]+)\.html$/);
  if (learn) return "#/library/article/" + learn[1];
  return null; // consumer-only page (shop contact, storefront): drop the link
}
function mapLinks(links) {
  return (links || []).map(l => l.flow ? { label: l.label, flow: l.flow } : { label: l.label, href: mapHref(l.href || "") }).filter(l => l.flow || l.href);
}

function build() {
  const codes = readJson("error-codes.json");
  const systems = {};
  Object.entries(codes.systems).forEach(([id, s]) => {
    const copy = Object.assign({}, s); delete copy.shop_note; systems[id] = copy;
  });

  const learn = readJson("learn.json"), extra = readJson("extra.json"), recalls = readJson("recalls.json");
  const articles = learn.articles.concat(extra.articles).map(a => Object.assign({}, a, { links: mapLinks(a.links) }));
  const slugs = new Set(articles.map(a => a.slug));
  articles.forEach(a => { a.related = (a.related || []).filter(r => slugs.has(r)); });

  const ctx = {}; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(LIB, "diagnose-data.js"), "utf8") + "\nthis.DIAGNOSE = DIAGNOSE;", ctx);
  const dx = JSON.parse(JSON.stringify(ctx.DIAGNOSE));
  const fixStep = st => { if (st && st.links) st.links = mapLinks(st.links); };
  Object.values(dx.shared).forEach(fixStep);
  Object.values(dx.flows).forEach(f => Object.values(f.steps).forEach(fixStep));

  const page = f => fs.readFileSync(path.join(LIB, "pages", f), "utf8")
    .replace(/href="([^"]+)"/g, (m, h) => { const to = mapHref(h); return to ? 'href="' + to + '"' : 'href="#/library"'; });

  return {
    built: new Date().toISOString().slice(0, 10),
    codes: { systems, codes: codes.codes },
    articles, checklists: extra.checklists,
    recalls: { checked_on: recalls.checked_on, notices: recalls.notices, items: recalls.items },
    diagnose: dx,
    pages: {
      safety: { title: "Battery safety", html: page("battery-safety.html") },
      ride: { title: "Pre-ride check (customer handout)", html: page("ride-ready.html") }
    }
  };
}

module.exports = { build };
if (require.main === module) {
  const data = build();
  const js = "/* Built by tools/build-library.js from library/. Don't edit by hand. */\nwindow.ERX_LIB = " +
    JSON.stringify(data).replace(/<\//g, "<\\/").replace(/<!--/g, "<\\u0021--") + ";\n";
  fs.writeFileSync(path.join(ROOT, "app", "library-data.js"), js);
  console.log("app/library-data.js built: " + data.codes.codes.length + " codes, " + data.articles.length + " articles, " +
    data.recalls.items.length + " recalls, " + Object.keys(data.diagnose.flows).length + " diagnosis flows (" + Math.round(js.length / 1024) + " KB)");
}
