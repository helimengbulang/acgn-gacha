/* sw.js —— 卡池分片与静态资源本地缓存：第二次打开不用再下 21.6 MB */
var VER = "acgn-v15";
var PRECACHE = ["app.js", "style.css"];

self.addEventListener("install", function (e) {
  self.skipWaiting();
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== VER) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);

  // 只接管本站的 app.js / style.css / data/pNN.js（CDN 上的分片也缓存，命中率一样）
  var isOurs = url.origin === self.location.origin;
  var p = url.pathname;
  var isChunk = /\/data\/p\d+\.js$/.test(p);
  var isStatic = isOurs && (/\/app\.js$/.test(p) || /\/style\.css$/.test(p));
  if (!isChunk && !isStatic) return;

  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) {
        // 命中就先给，后台悄悄更新
        if (isStatic) {
          e.waitUntil(
            fetch(req).then(function (res) {
              if (res && res.ok) return caches.open(VER).then(function (c) { return c.put(req, res.clone()); });
            }).catch(function () {})
          );
        }
        return hit;
      }
      return fetch(req).then(function (res) {
        if (res && (res.ok || res.type === "opaque")) {
          var copy = res.clone();
          e.waitUntil(caches.open(VER).then(function (c) { return c.put(req, copy); }).catch(function () {}));
        }
        return res;
      });
    })
  );
});
