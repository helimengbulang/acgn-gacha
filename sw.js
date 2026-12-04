/* sw.js —— 卡池分片 + 静态资源 + 卡图 本地缓存
   1) 第二次打开不用再下 21.6 MB 分片
   2) 看过的卡图不再重复下载（墙内图床慢/断时这是最省的） */
var VER = "acgn-v17";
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

  /* ---- 卡图：任何图床都缓存（cache-first，后台不刷）
     只缓存真正的 200 + image/*，绝不把挂死/错误响应写进缓存（会留下永久坏图） ---- */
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

  /* ---- 分片与静态资源 ---- */
  var isOurs = url.origin === self.location.origin;
  var p = url.pathname;
  var isChunk = /\/data\/p\d+\.js$/.test(p);
  var isStatic = isOurs && (/\/app\.js$/.test(p) || /\/style\.css$/.test(p));
  if (!isChunk && !isStatic) return;

  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) {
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
