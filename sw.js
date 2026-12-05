/* sw.js —— 卡池分片本地缓存（只做这一件事，避免和图片缓存互相踩）
   1) 第二次打开不用再下 21.6 MB 分片（cache-first）
   2) app.js / style.css 走「网络优先」，?v= 一改就生效
   3) 图片交给浏览器自己的 HTTP 缓存，SW 不插手
*/
var VER = "acgn-v64";

self.addEventListener("install", function () { self.skipWaiting(); });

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
  if (url.origin !== self.location.origin) return; // 跨域（CDN 分片、卡图）不接管

  var p = url.pathname;

  /* app.js / style.css：网络优先 */
  if (/\/app\.js$/.test(p) || /\/style\.css$/.test(p)) {
    e.respondWith(
      fetch(req).then(function (res) {
        if (res && res.status === 200) {
          var copy = res.clone();
          e.waitUntil(caches.open(VER).then(function (c) { return c.put(req, copy); }).catch(function () {}));
        }
        return res;
      }).catch(function () {
        return caches.match(req).then(function (hit) { return hit || new Response("", { status: 503 }); });
      })
    );
    return;
  }

  /* 分片 data/pNN.js：cache-first */
  if (/\/data\/p\d+\.js$/.test(p)) {
    e.respondWith(
      caches.match(req).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && res.ok) {
            var copy = res.clone();
            e.waitUntil(caches.open(VER).then(function (c) { return c.put(req, copy); }).catch(function () {}));
          }
          return res;
        });
      })
    );
  }
});


