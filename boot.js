/* boot.js —— 分片加载 + 进度条，加载完才启动 app.js */
(function () {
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
  var TOTAL = 0, BASE = [];
  for (var k = 0; k < CH.length; k++) { BASE.push(TOTAL); TOTAL += CH[k][1]; }

  var $ = function (id) { return document.getElementById(id); };
  var box = $("loading"), fill = $("ldfill"), pctEl = $("ldpct"),
      txtEl = $("ldtext"), btn = $("ldbtn");
  var doneBytes = 0;

  function mb(n) { return (n / 1048576).toFixed(1); }

  function render(done, idx) {
    var p = TOTAL ? Math.min(100, (done / TOTAL) * 100) : 0;
    if (fill) fill.style.width = p.toFixed(2) + "%";
    if (pctEl) pctEl.textContent = Math.floor(p) + "%";
    if (txtEl) {
      txtEl.textContent = p >= 100
        ? "卡池数据就绪，正在初始化…"
        : "正在加载卡池数据 " + mb(done) + " / " + mb(TOTAL) + " MB · 第 " + (idx || 1) + " / " + CH.length + " 块";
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
  }

  function loadChunk(path, size, onProg) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open("GET", path, true);
      xhr.responseType = "text";
      xhr.timeout = 30000;              // 卡住的请求 30 秒判超时，交给上层重试
      var scale = 1, last = 0;
      xhr.onprogress = function (e) {
        if (!e.lengthComputable || !e.total) return;
        if (e.total < size) scale = size / e.total;   // gzip：压缩后大小折算回磁盘大小
        var got = Math.min(size, e.loaded * scale);
        if (got > last) { last = got; onProg(got); }
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.responseText);
        else reject(new Error("HTTP " + xhr.status));
      };
      xhr.onerror = function () { reject(new Error("网络中断")); };
      xhr.ontimeout = function () { reject(new Error("超时")); };
      xhr.onabort = function () { reject(new Error("已取消")); };
      xhr.send();
    });
  }

  function loadOne(i) {
    var path = CH[i][0], size = CH[i][1], base = BASE[i], tries = 0;
    function attempt() {
      return loadChunk(path, size, function (got) { render(base + got, i + 1); }).then(function (text) {
        try {
          // 分片是可执行脚本：window.__GC.push("…")，必须真跑一遍才会解码进数组
          (new Function(text))();
        } catch (e) {
          throw new Error("第 " + (i + 1) + " 块解析失败（" + (e && e.message ? e.message : e) + "）");
        }
        doneBytes = base + size;
        render(doneBytes, i + 1);
        return text;
      }, function (err) {
        if (++tries >= 4) throw new Error("第 " + (i + 1) + " 块加载失败（" + err.message + "）");
        return new Promise(function (r) { setTimeout(r, 700 * tries); }).then(attempt);
      });
    }
    return attempt();
  }

  var chain = Promise.resolve();
  for (var i = 0; i < CH.length; i++) (function (i) {
    chain = chain.then(function () { return loadOne(i); });
  })(i);

  chain.then(function () {
    var data;
    try { data = JSON.parse((window.__GC || []).join("")); }
    catch (e) { fail("数据解析失败：" + e.message); return; }
    if (!data || !data.cards || !data.cards.length) { fail("卡池数据为空，点下面重试"); return; }
    window.GACHA = data;
    render(TOTAL, CH.length);

    var s = document.createElement("script");
    s.src = "app.js?v=6";
    s.onload = function () {
      if (!box) return;
      box.classList.add("gone");
      setTimeout(function () { box.hidden = true; box.classList.remove("gone"); }, 340);
    };
    s.onerror = function () { fail("启动脚本加载失败，点下面重试"); };
    document.body.appendChild(s);
  }).catch(function (e) { fail(e && e.message ? e.message : "加载中断"); });

  render(0, 1);
})();
