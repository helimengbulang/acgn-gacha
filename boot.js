/* boot.js v9 —— 分片加载（jsDelivr CDN 优先 + GitHub Pages 兜底）+ 进度条，加载完才启动 app.js */
(function () {
  var APP_V = "143";
  // 卡池数据的版本戳：数据一变就改这个数，SW 的 cache-first 才会换 key 重新下
  // （2026-12-05：只改 VER 不换数据 URL 的话，老缓存会把旧的「作品/登场时间」一直发下去）
  var DATA_V = "30";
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
    // 本站 Pages 直接发当次构建产物，不经过 jsdelivr 的 @main 分支缓存（那里能缓存 12 小时不刷）
    "https://helimengbulang.github.io/acgn-gacha/",
    "https://fastly.jsdelivr.net/gh/helimengbulang/acgn-gacha@main/",     // 1.14s / 1.2MB
    "https://gcore.jsdelivr.net/gh/helimengbulang/acgn-gacha@main/",      // 1.95s
    "https://testingcf.jsdelivr.net/gh/helimengbulang/acgn-gacha@main/",  // 2.05s
    "https://cdn.jsdmirror.com/gh/helimengbulang/acgn-gacha@main/",       // 3.62s
    ""                                                                    // GitHub Pages 本体
  ];
  var CONC = 5;          // 同时下几块（国内单连接慢，多并发叠加）
  var TIMEOUT = 7000;    // 单块单源超时（手机上卡住时 20s×5源×2次 = 三分钟没反应，必须更早换源）
  // ?lite=1 → 只装前 2 片（约 4 万张），给内存紧的手机或网络差的线路一个能进去的入口
  var LITE = /[?&]lite=1/.test(location.search);
  var LIMIT = LITE ? 2 : CH.length;
  var stage = "";        // 当前正在试哪个源，显示在进度条下面，卡住时能看出来卡在哪

  var TOTAL = 0, BASE = [];
  for (var k = 0; k < CH.length; k++) { BASE.push(TOTAL); TOTAL += CH[k][1]; }

  var $ = function (id) { return document.getElementById(id); };
  var box = $("loading"), fill = $("ldfill"), pctEl = $("ldpct"),
      txtEl = $("ldtext"), btn = $("ldbtn");
  var got = [], doneCount = 0;
  // 流式装配：分片边下边解析，不再把 22 MB 文本 + 14 MB 拼接串同时留在内存里（手机上就是这里被撑死的）
  var META = null, CARDS = [], carry = "", pending = [], consumeAt = 0;

  // 按分片下标顺序装配：并发下载回来顺序不可靠，缺号就等
  function flush() {
    while (consumeAt < CH.length && pending[consumeAt] !== undefined) {
      var f = pending[consumeAt];
      pending[consumeAt] = undefined;
      consume(f);
      consumeAt++;
    }
  }

  function mb(n) { return (n / 1048576).toFixed(1); }

  function sumGot() { var s = 0; for (var i = 0; i < got.length; i++) s += got[i] || 0; return s; }

  function render() {
    var done = sumGot();
    var p = TOTAL ? Math.min(100, (done / TOTAL) * 100) : 0;
    if (fill) fill.style.width = p.toFixed(2) + "%";
    if (pctEl) pctEl.textContent = Math.floor(p) + "%";
    if (txtEl) {
      txtEl.textContent = doneCount >= LIMIT
        ? "卡池数据就绪，正在初始化…"
        : "正在加载卡池数据 " + mb(done) + " / " + mb(LITE ? BASE[1] + CH[1][1] : TOTAL) + " MB · 已完成 " + doneCount + " / " + LIMIT + " 块" + (stage ? " · " + stage : "");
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

  // 分片文件长这样：window.__GC=window.__GC||[];window.__GC.push("…转义过的 JSON 片段…");
  // 直接把字符串抠出来，不再 new Function 编译 2.3 MB 脚本（手机端编译大脚本最费内存）
  function fragOf(text, i) {
    var a = text.indexOf('push("');
    if (a < 0) throw new Error("第 " + (i + 1) + " 块格式异常");
    a += 6;
    var b = text.lastIndexOf('");');
    if (b < a) b = text.lastIndexOf('")');
    if (b <= a) throw new Error("第 " + (i + 1) + " 块截断");
    try { return JSON.parse('"' + text.slice(a, b) + '"'); }
    catch (e) { throw new Error("第 " + (i + 1) + " 块转义异常"); }
  }

  // 把一段片段喂进装配器：开头解析元信息，之后按「顶层数组元素」切分逐个 JSON.parse
  function consume(frag) {
    if (META === null) {
      var k = frag.indexOf('"cards":[');
      if (k < 0) throw new Error("卡池头部缺失");
      META = JSON.parse(frag.slice(0, k) + '"cards":[]}');
      frag = frag.slice(k + 9);
    }
    var buf = carry ? carry + frag : frag;
    // 分片可能正好切在元素之间的逗号后面，这时片段以 "," 开头，得先吃掉
    var s0 = 0;
    while (s0 < buf.length) {
      c = buf.charCodeAt(s0);
      if (c === 44 || c === 32 || c === 10 || c === 13 || c === 9) s0++; else break;
    }
    if (s0 > 0) buf = buf.slice(s0);
    var depth = 0, inStr = false, esc = false, cut = -1, p;
    for (p = 0; p < buf.length; p++) {
      c = buf.charCodeAt(p);
      if (inStr) {
        if (esc) esc = false;
        else if (c === 92) esc = true;
        else if (c === 34) inStr = false;
        continue;
      }
      if (c === 34) inStr = true;
      else if (c === 91 || c === 123) depth++;
      else if (c === 93 || c === 125) { depth--; if (depth === 0) cut = p + 1; }
    }
    if (cut > 0) {
      var arr = JSON.parse("[" + buf.slice(0, cut) + "]");
      for (p = 0; p < arr.length; p++) CARDS.push(arr[p]);
      /* patch164：app 已经起来了就把这一批增量交给它，不必等 10 片全下完 */
      if (started && window.__GC_ADD) { try { window.__GC_ADD(arr); } catch (e) {} }
      carry = buf.slice(cut).replace(/^[\s,]+/, "");
    } else {
      carry = buf;
    }
    buf = null;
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
      var url = SRCS[si] + path + "?d=" + DATA_V;
      stage = (SRCS[si] ? SRCS[si].replace(/^https:\/\//, "").split("/")[0] : "本站") + " · 第" + (i + 1) + "块";
      render();
      return loadFrom(url, size, i).then(function (text) {
        // 并发回来顺序不可靠：先按 i 挂起，再按序装配（同时最多挂 CONC 片 ≈ 7 MB）
        pending[i] = fragOf(text, i);
        text = null;
        got[i] = size;
        doneCount++;
        render();
        flush();
        /* patch164：第一片就绪即启动 */
        if (!started && consumeAt > 0 && CARDS.length) started = startApp();
        return null;
      }, function (err) {
        tries++;
        if (tries >= 2) { tries = 0; si++; }
        if (si >= SRCS.length) throw new Error("第 " + (i + 1) + " 块加载失败（" + (err && err.message ? err.message : err) + "）");
        return new Promise(function (r) { setTimeout(r, 300); }).then(attempt);
      });
    }
    return attempt();
  }

  /* patch164：第一片（约 2.3 MB）装配完就先把界面拉起来，余下后台续载 */
  var started = false;
  function startApp() {
    if (!META || !CARDS.length) return false;
    META.cards = CARDS;
    window.GACHA = META;
    var s = document.createElement("script");
    s.src = "app.js?v=" + APP_V;
    s.onload = function () {
      if (!box) return;
      box.classList.add("gone");
      setTimeout(function () { box.hidden = true; box.classList.remove("gone"); }, 340);
    };
    s.onerror = function () { fail("启动脚本加载失败，点下面重试"); };
    document.body.appendChild(s);
    return true;
  }

  // 并发 CONC 个 worker
  var next = 0;
  function worker() {
    if (next >= LIMIT) return Promise.resolve();
    var i = next++;
    return loadOne(i).then(worker);
  }
  var jobs = [];
  for (var w = 0; w < CONC; w++) jobs.push(worker());

  Promise.all(jobs).then(function () {
    window.__BOOTDBG = { pendingLeft: pending.filter(function (x) { return x !== undefined; }).length, consumed: consumeAt, cards: CARDS.length, carry: carry ? carry.length : 0 };
    if (!META || !CARDS.length) { fail("卡池数据为空，点下面重试"); return; }
    META.cards = CARDS;
    doneCount = CH.length;
    got = CH.map(function (c) { return c[1]; });
    render();
    if (!started) started = startApp();
    if (!started) { fail("卡池数据为空，点下面重试"); return; }
  }).catch(function (e) { fail(e && e.message ? e.message : "加载中断"); });

  // 注册 Service Worker：第二次打开分片直接走本地缓存，不用再下 21.6 MB
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("sw.js", { scope: "./" }).catch(function () {});
    });
  }

  render();
})();

