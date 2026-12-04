// Builds app/index.html from app/index.src.html by placing every script
// directly inside the page. Some phones (content blockers, filtered networks)
// refuse separate script downloads from the site, so the app ships as one page.
//
// Run after changing anything in app/:   node tools/build-app.js
const fs = require("fs"), path = require("path");
const APP = path.join(__dirname, "..", "app");

function read(rel) {
  const s = fs.readFileSync(path.join(APP, rel), "utf8");
  if (/<\/script/i.test(s) || /<!--/.test(s)) throw new Error(rel + " contains </script or <!-- and can't be placed inside the page");
  return s;
}

// Version shown in error reports: a short fingerprint of the app's own files.
function version() {
  const h = require("crypto").createHash("sha256");
  ["index.src.html", "app.js", "logic.js", "library.js", "config.js"].forEach(f => h.update(fs.readFileSync(path.join(APP, f))));
  return h.digest("hex").slice(0, 8);
}

function build() {
  let html = fs.readFileSync(path.join(APP, "index.src.html"), "utf8");
  html = html.replace(/<!--INLINE-TEXT (\S+) (\S+)-->/g, (_, id, rel) => `<script type="text/plain" id="${id}">\n${read(rel)}\n</script>`);
  html = html.replace(/<!--INLINE (\S+)-->/g, (_, rel) => `<script>/* ${rel} */\n${read(rel).split("__APP_VERSION__").join(version())}\n</script>`);
  return html.replace(/^<!DOCTYPE html>\n/i, "<!DOCTYPE html>\n<!-- Built by tools/build-app.js from app/index.src.html. Edit that file, then run: node tools/build-app.js -->\n");
}

// The customer's estimate-approval page (/approve/) gets the public database
// address and publishable key from app/config.js, so there's one place to change them.
function buildPublic(dir) {
  const cfg = fs.readFileSync(path.join(APP, "config.js"), "utf8");
  const url = (cfg.match(/SUPABASE_URL\s*:\s*"([^"]+)"/) || [])[1] || "";
  const key = (cfg.match(/SUPABASE_ANON_KEY\s*:\s*"([^"]+)"/) || [])[1] || "";
  if (/sb_secret_|service_role/i.test(key)) throw new Error("config.js must only hold the publishable key");
  const src = fs.readFileSync(path.join(__dirname, "..", dir, "index.src.html"), "utf8");
  return src.replace("<!--CONFIG-->", "  var CFG = " + JSON.stringify({ url: url, key: key }) + ";")
    .replace(/^<!DOCTYPE html>\n/i, "<!DOCTYPE html>\n<!-- Built by tools/build-app.js from " + dir + "/index.src.html -->\n");
}
function buildApprove() { return buildPublic("approve"); }
function buildPassport() { return buildPublic("p"); }
function buildCheck() { return buildPublic("check"); }
function buildKit() { return buildPublic("kit"); }
function buildProtect() { return buildPublic("protect"); }
function buildRegister() { return buildPublic("register"); }
function buildLock() { return buildPublic("lock"); }
function buildRide() { return buildPublic("ride"); }

module.exports = { build, version, buildApprove, buildPassport, buildCheck, buildKit, buildProtect, buildRegister, buildLock, buildRide };
if (require.main === module) {
  fs.writeFileSync(path.join(APP, "index.html"), build());
  fs.writeFileSync(path.join(__dirname, "..", "approve", "index.html"), buildApprove());
  fs.writeFileSync(path.join(__dirname, "..", "p", "index.html"), buildPassport());
  fs.writeFileSync(path.join(__dirname, "..", "check", "index.html"), buildCheck());
  fs.writeFileSync(path.join(__dirname, "..", "kit", "index.html"), buildKit());
  fs.writeFileSync(path.join(__dirname, "..", "protect", "index.html"), buildProtect());
  fs.writeFileSync(path.join(__dirname, "..", "register", "index.html"), buildRegister());
  fs.writeFileSync(path.join(__dirname, "..", "lock", "index.html"), buildLock());
  fs.writeFileSync(path.join(__dirname, "..", "ride", "index.html"), buildRide());
  console.log("app/index.html built (" + Math.round(fs.statSync(path.join(APP, "index.html")).size / 1024) + " KB)");
}
