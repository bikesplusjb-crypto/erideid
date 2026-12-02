/* eRideID · offline helper (service worker) for /app/.
   Network first: when the internet works you always get the newest app.
   If the network is down or very slow (over 6 seconds), the last saved copy
   of the app opens instead, so the screen still loads on bad shop Wi-Fi.
   Only the app's own files are saved here. Shop data (customers, bikes,
   tickets) always comes live from the database and is never stored by this file. */
var CACHE = "erideid-app-v1";
var SHELL = ["./", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./icon-180.png"];

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).catch(function () {}).then(function () { return self.skipWaiting(); }));
});

self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf("erideid-app-") === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

function timeout(ms) { return new Promise(function (_, rej) { setTimeout(function () { rej(new Error("timeout")); }, ms); }); }

self.addEventListener("fetch", function (e) {
  var req = e.request, url = new URL(req.url);
  // Only this site's /app/ files, only GET. Database, sign-in and payment calls pass straight through.
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname.indexOf("/app/") !== 0) return;
  var isPage = req.mode === "navigate" || url.pathname === "/app/" || url.pathname === "/app/index.html";
  var key = isPage ? "./" : req;
  e.respondWith(
    Promise.race([fetch(req), timeout(6000)]).then(function (res) {
      if (res && res.ok && res.type === "basic") { var copy = res.clone(); caches.open(CACHE).then(function (c) { c.put(key, copy); }); }
      return res;
    }).catch(function () {
      return caches.match(key).then(function (hit) { return hit || fetch(req); });
    })
  );
});
