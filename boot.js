/* boot.js v9 —— 分片加载（jsDelivr CDN 优先 + GitHub Pages 兜底）+ 进度条，加载完才启动 app.js */
(function () {
  var APP_V = "15";
  var CH = [
    ["data/p01.js", 2335477],
    ["data/p02.js", 2269995],
    ["data/p03.js", 2297807],
    ["data/p04.js", 2362104],
    ["data/p05.js", 2364946],
    ["data/p06.js", 2333893],
    ["data/p07.js", 2300651],
    ["data/p08.js", 2297014],
    ["data/p09.js", 2348560],
    ["data/p10.js", 1230564]
  ];
  // 源顺序按「国内直连实测」排：cdn.jsdelivr.net 国内 DNS 污染 0/3 打不开，已剔除
  var SRCS = [
    "https://fastly.jsdelivr.net/gh/helimengbulang/acgn-gacha@main/",     // 1.14s / 1.2MB
    "https://gcore.jsdelivr.net/gh/helimengbulang/acgn-gacha@main/",      // 1.95s
    "https://testingcf.jsdelivr.net/gh/helimengbulang/acgn-gacha@main/",  // 2.05s
    "https://cdn.jsdmirror.com/gh/helimengbulang/acgn-gacha@main/",       // 3.62s
    ""                                                                    // GitHub Pages 本体
  ];
  var CONC = 5;          // 同时下几块（国内单连接慢，多并发叠加）
  var TIMEOUT = 20000;   // 单块单源超时

  var TOTAL = 0, BASE = [];
  for (var k = 0; k < CH.length; k++) { BASE.push(TOTAL); TOTAL += CH[k][1]; }

  var $ = function (id) { return document.getElementById(id); };
  var box = $("loading"), fill = $("ldfill"), pctEl = $("ldpct"),
      txtEl = $("ldtext"), btn = $("ldbtn");
  var got = [], doneCount = 0, GC = [];   // GC 按分片下标装配（并发回来顺序不可靠，不能靠 push）

  function mb(n) { return (n / 1048576).toFixed(1); }

  function sumGot() { var s = 0; for (var i = 0; i < got.length; i++) s += got[i] || 0; return s; }

  function render() {
    var done = sumGot();
    var p = TOTAL ? Math.min(100, (done / TOTAL) * 100) : 0;
    if (fill) fill.style.width = p.toFixed(2) + "%";
    if (pctEl) pctEl.textContent = Math.floor(p) + "%";
    if (txtEl) {
      txtEl.textContent = doneCount >= CH.length
        ? "卡池数据就绪，正在初始化…"
        : "正在加载卡池数据 " + mb(done) + " / " + mb(TOTAL) + " MB · 已完成 " + doneCount + " / " + CH.length + " 块";
    }
  }

  function fail(msg) {
    if (btn) {
      btn.textContent = "重新加载";
      btn.hidden = false;
      btn.onclick = function () { location.reload(); };
    }
    if (txtEl) txtEl.textContent = msg;
    if (fill) fill.classList.add("bad");
    if (pctEl) pctEl.textContent = "失败";
  }

  // 从某个源下第 i 块
  function loadFrom(url, size, i) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.responseType = "text";
      xhr.timeout = TIMEOUT;
      var scale = 1, last = 0;
      xhr.onprogress = function (e) {
        if (!e.lengthComputable || !e.total) return;
        if (e.total < size) scale = size / e.total;      // gzip：压缩后大小折算回磁盘大小
        var g = Math.min(size, e.loaded * scale);
        if (g > last) { last = g; got[i] = g; render(); }
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) { got[i] = size; render(); resolve(xhr.responseText); }
        else reject(new Error("HTTP " + xhr.status));
      };
      xhr.onerror = function () { reject(new Error("网络中断")); };
      xhr.ontimeout = function () { reject(new Error("超时")); };
      xhr.onabort = function () { reject(new Error("已取消")); };
      xhr.send();
    });
  }

  // 依次换源、每源重试 2 次
  function loadOne(i) {
    var path = CH[i][0], size = CH[i][1];
    var si = 0, tries = 0;
    function attempt() {
      var url = SRCS[si] + path;
      return loadFrom(url, size, i).then(function (text) {
        var bucket = [], real = window.__GC;
        window.__GC = { push: function (s) { bucket.push(s); } };  // 临时接管 __GC：分片按完成顺序回来，必须按 i 归位
        try {
          (new Function(text))();
        } catch (e) {
          window.__GC = real || [];
          throw new Error("第 " + (i + 1) + " 块解析失败（" + (e && e.message ? e.message : e) + "）");
        }
        window.__GC = real || [];
        GC[i] = bucket.join("");
        got[i] = size;
        doneCount++;
        render();
        return text;
      }, function (err) {
        tries++;
        if (tries >= 2) { tries = 0; si++; }
        if (si >= SRCS.length) throw new Error("第 " + (i + 1) + " 块加载失败（" + (err && err.message ? err.message : err) + "）");
        return new Promise(function (r) { setTimeout(r, 300); }).then(attempt);
      });
    }
    return attempt();
  }

  // 并发 CONC 个 worker
  var next = 0;
  function worker() {
    if (next >= CH.length) return Promise.resolve();
    var i = next++;
    return loadOne(i).then(worker);
  }
  var jobs = [];
  for (var w = 0; w < CONC; w++) jobs.push(worker());

  Promise.all(jobs).then(function () {
    window.__BOOTDBG = { lens: GC.map(function (s) { return s ? s.length : 0; }), tail: GC.map(function (s) { return s ? s.slice(-12) : ""; }), head: GC.map(function (s) { return s ? s.slice(0, 12) : ""; }) };
    var data;
    try { data = JSON.parse(GC.join("")); }
    catch (e) { fail("数据解析失败：" + e.message); return; }
    if (!data || !data.cards || !data.cards.length) { fail("卡池数据为空，点下面重试"); return; }
    window.GACHA = data;
    doneCount = CH.length;
    got = CH.map(function (c) { return c[1]; });
    render();

    var s = document.createElement("script");
    s.src = "app.js?v=" + APP_V;
    s.onload = function () {
      if (!box) return;
      box.classList.add("gone");
      setTimeout(function () { box.hidden = true; box.classList.remove("gone"); }, 340);
    };
    s.onerror = function () { fail("启动脚本加载失败，点下面重试"); };
    document.body.appendChild(s);
  }).catch(function (e) { fail(e && e.message ? e.message : "加载中断"); });

  // 注册 Service Worker：第二次打开分片直接走本地缓存，不用再下 21.6 MB
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js", { scope: "./" }).catch(function () {});
    });
  }

  render();
})();
