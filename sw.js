/* sw.js —— 卡池分片 + 静态资源 + 卡图 本地缓存
   1) 第二次打开不用再下 21.6 MB 分片（cache-first）
   2) app.js / style.css 用「网络优先」（小文件，保证版本号一改就生效）
   3) 看过的卡图不再重复下载；只缓存真正的 200 + image/* */
var VER = "acgn-v18";
var IMG = VER + "-img";
var IMG_MAX = 1500; // 最多留 1500 张，超了清最旧的

self.addEventListener("install", function (e) {
  self.skipWaiting();
});

self.addEventListener("activate", function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        if (k !== VER && k !== IMG) return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function trimImg(c) {
  return c.keys().then(function (keys) {
    if (keys.length <= IMG_MAX) return;
    var drop = keys.slice(0, keys.length - IMG_MAX + 200);
    return Promise.all(drop.map(function (k) { return c.delete(k); }));
  }).catch(function () {});
}

self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return;
  var url = new URL(req.url);

  /* ---- 卡图 ---- */
  var isImg = req.destination === "image" ||
    /\.(jpg|jpeg|png|webp|gif)$/i.test(url.pathname) ||
    /(^|\.)(wsrv\.nl|weserv\.nl)$/.test(url.hostname) ||
    /(^|\.)bgm\.tv$/.test(url.hostname);
  if (isImg) {
    e.respondWith(
      caches.open(IMG).then(function (c) {
        return c.match(req).then(function (hit) {
          if (hit) return hit;
          return fetch(req).then(function (res) {
            var ct = (res && res.headers.get("content-type")) || "";
            if (res && res.status === 200 && ct.indexOf("image/") === 0) {
              c.put(req, res.clone()).then(function () { return trimImg(c); }).catch(function () {});
            }
            return res;
          });
        });
      })
    );
    return;
  }

  var isOurs = url.origin === self.location.origin;
  var p = url.pathname;

  /* ---- app.js / style.css：网络优先，失败回落缓存（小文件，改了就生效） ---- */
  if (isOurs && (/\/app\.js$/.test(p) || /\/style\.css$/.test(p))) {
    e.respondWith(
      fetch(req).then(function (res) {
        if (res && res.status === 200) {
          var copy = res.clone();
          e.waitUntil(caches.open(VER).then(function (c) { return c.put(req, copy); }).catch(function () {}));
        }
        return res;
      }).catch(function () {
        return caches.match(req).then(function (hit) {
          return hit || new Response("", { status: 503 });
        });
      })
    );
    return;
  }

  /* ---- 分片 data/pNN.js：cache-first ---- */
  if (/\/data\/p\d+\.js$/.test(p)) {
    e.respondWith(
      caches.match(req).then(function (hit) {
        if (hit) return hit;
        return fetch(req).then(function (res) {
          if (res && (res.ok || res.type === "opaque")) {
            var copy = res.clone();
            e.waitUntil(caches.open(VER).then(function (c) { return c.put(req, copy); }).catch(function () {}));
          }
          return res;
        });
      })
    );
  }
});
