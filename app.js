/* ACGN抽抽卡 v2 */
(function () {
  "use strict";

  const G = window.GACHA;
  if (!G) {
    document.body.insertAdjacentHTML("afterbegin",
      '<div style="padding:24px;font:16px sans-serif">数据未生成：先跑 build.mjs</div>');
    return;
  }

  /* ---------- 基础常量 ---------- */
  const F = { id: 0, name: 1, cn: 2, tier: 3, pool: 4, poolRank: 5, collects: 6, globalRank: 7, work: 8, date: 9 };
  const TIERS = ["N", "R", "SR", "SSR", "UR"];
  const TR = { N: 0, R: 1, SR: 2, SSR: 3, UR: 4 };
  /* 2026-12-05 主人定的：取消概率，整池等概率随机，22 万张卡谁都不特殊 */
  const MAXQ = 10000, REGEN_MS = 6000;          // 基础 1 万次，每分钟 +10（每 6 秒 1 次）
  const BONUS = { N: 0, R: 1, SR: 10, SSR: 100, UR: 10000 };    // 抽到返还次数（2026-12-05 主人改：R1 / SR10 / SSR100 / UR10000）
  const FRAG = { N: 1, R: 11, SR: 150, SSR: 3000, UR: 100000 };   // 分解一张同阶卡得多少碎片（2026-12-05 主人改）
  const MERGE_N = 10;                            // 十张一样的卡 → 合成一张高一级
  const KEY = "acgnGacha.v2", OLDKEY = "bgmGacha.v1";
  const PER = 48;

  const collator = new Intl.Collator("zh-Hans-CN", { numeric: true, sensitivity: "base" });

  /* 卡池：none 并入 other；tier/pool 在数据里是下标数字，这里统一成字符串 */
  const POOLS = G.pools || ["male", "female", "other", "none"];
  const tierName = v => (typeof v === "number" ? TIERS[v] : v);
  const poolName = v => (typeof v === "number" ? POOLS[v] : v);
  const cards = G.cards.map(r => {
    const p0 = poolName(r[F.pool]);
    const pool = p0 === "none" ? "other" : p0;
    return { id: r[F.id], name: r[F.name], cn: r[F.cn] || "", tier: tierName(r[F.tier]), pool,
             poolRank: r[F.poolRank], collects: r[F.collects], globalRank: r[F.globalRank],
             work: r[F.work] || "", date: r[F.date] || "" };
  });
  const byId = new Map(cards.map(c => [c.id, c]));
  const byTier = { N: [], R: [], SR: [], SSR: [], UR: [] };
  cards.forEach(c => byTier[c.tier].push(c));
  let TOTAL = cards.length;   /* patch164：分片续载时这个数会继续长大 */

  /* patch164：boot.js 后续分片到货时增量并入，界面不必等 22 MB 全下完 */
  window.__GC_ADD = function (rows) {
    let added = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (byId.has(r[F.id])) continue;
      const p0 = poolName(r[F.pool]);
      const c = { id: r[F.id], name: r[F.name], cn: r[F.cn] || "", tier: tierName(r[F.tier]),
                  pool: p0 === "none" ? "other" : p0, poolRank: r[F.poolRank],
                  collects: r[F.collects], globalRank: r[F.globalRank],
                  work: r[F.work] || "", date: r[F.date] || "" };
      cards.push(c); byId.set(c.id, c); byTier[c.tier].push(c); added++;
    }
    TOTAL = cards.length;
    if (added) {
      try { renderStat(); } catch (e) {}
      /* patch167：还有「已拥有但卡还没载入」的，就等这一片落地后补画图鉴，别让人以为卡没了 */
      try {
        /* patch168：无条件排一次补画（400ms 去抖），最后一片落地时图鉴一定全 */
        if (true) {
          clearTimeout(window.__gcDexT);
          window.__gcDexT = setTimeout(function () {
            try { if (document.getElementById("dexgrid")) renderDex(); } catch (e) {}
            try { renderStat(); } catch (e) {}
          }, 400);
        }
      } catch (e) {}
    }
    return added;
  };

  /* ---------- 存档 ---------- */
  let S = load();
  /* 别人的图鉴（只读）：非 null 时所有「我有什么卡」的读取都走它 */
  let VIEWSRC = null;
  const ownedSrc = () => (VIEWSRC ? VIEWSRC.owned : S.owned);

  /* 阶位顺序（合成升级用）：N → R → SR → SSR → UR */
  const ORDER = ["N", "R", "SR", "SSR", "UR"];
  const zeroC = () => [0, 0, 0, 0, 0];
  /* 每张卡在每一阶各有几张：S.owned[id].c = [N, R, SR, SSR, UR]。
     十张低阶合一 → 1 张高阶（剩几张低阶还留在原阶，不会被顺手升掉）。
     旧存档只有 n（张数）+ S.up（升过几阶），第一次读到时在这里转成 c。 */
  const tcOf = id => {
    const o = ownedSrc()[id];
    if (!o) return null;
    if (!o.c) {
      const base = TR[(byId.get(id) || {}).tier] || 0;
      o.c = zeroC();
      o.c[Math.min(base + ((!VIEWSRC && S.up && S.up[id]) | 0), ORDER.length - 1)] = o.n || 0;
      delete o.n;
    }
    return o.c;
  };
  const baseIdx = id => TR[(byId.get(id) || {}).tier] || 0;
  /* 没抽到的卡也要按它本来的阶位显示（图鉴看整池时全靠这个兜底） */
  const topIdx = id => { const c = tcOf(id); if (!c) return baseIdx(id); for (let i = c.length - 1; i >= 0; i--) if (c[i] > 0) return i; return baseIdx(id); };
  /* 这张卡现在实际是几阶：有高阶就按最高那一阶显示（UR 之后不再升） */
  const tierOf = id => ORDER[topIdx(id)];
  const upOf = id => Math.max(0, topIdx(id) - baseIdx(id));
  /* 可合成的阶：自己手里「够十张」的最高那一阶（UR 到顶就不合了）。
     不能只看 topIdx —— 手里 1 张 R + 20 张 N 时，合成按钮得指向 N，不然 N 永远用不掉。 */
  const mergeIdx = id => {
    const c = tcOf(id);
    if (!c) return -1;
    for (let i = c.length - 2; i >= 0; i--) if (c[i] >= MERGE_N) return i;
    return -1;
  };

  function load() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(KEY) || "null"); } catch (e) {}
    if (!s) {
      // 从 v1 迁移
      try {
        const old = JSON.parse(localStorage.getItem(OLDKEY) || "null");
        if (old && old.c) {
          s = { v: 2, pity: old.pity | 0, pulls: old.pulls | 0, quota: MAXQ,
                lastTick: Date.now(), frags: 0, owned: {} , muted:false };
          old.c.forEach(id => { s.owned[id] = { n: 1, t: 0 }; });
        }
      } catch (e) {}
    }
    if (!s) s = { v: 2, pity: 0, pulls: 0, quota: MAXQ, lastTick: Date.now(), frags: 0, owned: {}, muted: false };
    s.owned = s.owned || {};
    s.frags = s.frags || 0;
    s.muted = !!s.muted;
    s.up = s.up || {};        // 合成升阶：id -> 阶位下标（4 = UR）
    s.codes = s.codes || {};  // 已用过的赠送码（一次性）
    if (typeof s.quota !== "number") s.quota = MAXQ;
    if (!s.lastTick) s.lastTick = Date.now();
    s.claims = s.claims | 0;   // 服务端奖励位：1=首登已领 2=首头像已领
    return s;
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {} }
  /* 登录后次数由服务端记账，前端只显示（ACCT 在下面才初始化，用 try 兜住 TDZ） */
  function loggedIn() { try { return !!(ACCT && ACCT.token); } catch (e) { return false; } }

  /* 账号就是邮箱：没登录就不许产生「归属不明的进度」，否则换台设备就长成另一个号 */
  function needLogin(what) {
    if (loggedIn()) return true;
    toast((what || "这个操作") + "要先登录 —— 账号就是邮箱，换设备用同一个邮箱登录还是同一个号");
    const card = $("#loginCard");
    if (card) {
      card.hidden = false;
      try { card.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) {}
    }
    const mail = $("#acctMail");
    if (mail) setTimeout(() => { try { mail.focus(); } catch (e) {} }, 320);
    return false;
  }

  /* 恢复次数 */
  function regen() {
    if (loggedIn()) return;                 // 登录后次数由服务端每分钟结算，本地不再自己补
    const now = Date.now();
    if (S.quota >= MAXQ) { S.lastTick = now; return; }
    const gain = Math.floor((now - S.lastTick) / REGEN_MS);
    if (gain > 0) {
      S.quota = Math.min(MAXQ, S.quota + gain);
      S.lastTick += gain * REGEN_MS;
      if (S.quota >= MAXQ) S.lastTick = now;
      save();
    }
  }

  const ownedCount = () => Object.keys(S.owned).length;
  /* 手上有几张：各阶加起来（合成过的按手里实际张数算，不折算） */
  const copies = id => { const c = tcOf(id); return c ? c.reduce((a, b) => a + b, 0) : 0; };
  /* 当前最高阶上有几张（拆卡 / 送人只能动这一阶） */
  const rawCount = id => { const c = tcOf(id); return c ? c[topIdx(id)] : 0; };

  /* ---------- 音效 ---------- */
  let AC = null, muted = S.muted;
  function ac() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
    if (AC && AC.state === "suspended") AC.resume();
    return AC;
  }
  function tone(freq, start, dur, type, gain, sweepTo) {
    const c = ac(); if (!c) return;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type || "sine";
    o.frequency.setValueAtTime(freq, c.currentTime + start);
    if (sweepTo) o.frequency.exponentialRampToValueAtTime(sweepTo, c.currentTime + start + dur);
    g.gain.setValueAtTime(0.0001, c.currentTime + start);
    g.gain.exponentialRampToValueAtTime(gain, c.currentTime + start + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + start + dur);
    o.connect(g); g.connect(c.destination);
    o.start(c.currentTime + start); o.stop(c.currentTime + start + dur + 0.03);
  }
  function noise(start, dur, gain) {
    const c = ac(); if (!c) return;
    const n = Math.floor(c.sampleRate * dur);
    const buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const src = c.createBufferSource(); src.buffer = buf;
    const g = c.createGain(); g.gain.value = gain;
    const f = c.createBiquadFilter(); f.type = "highpass"; f.frequency.value = 1200;
    src.connect(f); f.connect(g); g.connect(c.destination);
    src.start(c.currentTime + start);
  }
  function sfxNow(tier) {
    if (tier === "N") { tone(720, 0, 0.09, "triangle", 0.10); noise(0, 0.05, 0.05); }
    else if (tier === "R") {
      tone(659, 0, 0.14, "triangle", 0.13); tone(988, 0.09, 0.18, "triangle", 0.11);
      noise(0, 0.06, 0.05);
    } else if (tier === "SR") {
      [523, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.075, 0.22, "sine", 0.14));
      tone(1568, 0.3, 0.4, "sine", 0.06);
      noise(0, 0.08, 0.05);
    } else {
      [523, 659, 784, 1046].forEach((f, i) => tone(f, i * 0.07, 0.26, "sine", 0.16));
      [1046, 1318, 1568, 2093].forEach((f, i) => tone(f, 0.3 + i * 0.06, 0.75, "sine", 0.09));
      tone(261, 0.3, 0.85, "sawtooth", 0.05);
      [0, 0.12, 0.24].forEach(t => noise(t, 0.16, 0.045));
    }
  }
  /* 音效默认开：AudioContext 未解锁时先 resume 再放 */
  function sfx(tier) {
    if (muted) return;
    const c = ac();
    if (!c) return;
    if (c.state === "running") { sfxNow(tier); return; }
    c.resume().then(() => sfxNow(tier)).catch(() => {});
  }

  /* ---------- 工具 ---------- */
  const $ = s => document.querySelector(s);
  const $$ = s => Array.from(document.querySelectorAll(s));
  let toastT = null;
  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.classList.add("on");
    clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 1900);
  }
  function flash() {
    const f = $("#flash"); f.classList.remove("go"); void f.offsetWidth; f.classList.add("go");
  }
  function fmtDate(d) { return d && d.length >= 10 ? d.slice(0, 10) : "登场日未知"; }

  /* ---------- 抽卡 ----------
     2026-12-05 主人要求：取消概率，纯随机。
     22 万张卡一起放进池子，每张等概率（N 多是因为 N 本来就多，不是加权）。 */
  function rollOne() {
    return cards[Math.floor(Math.random() * TOTAL)];
  }

  let pulling = false;
  function drawBusy(on) {
    pulling = on;
    /* patch149：抽卡期间连「一万抽」一起禁用 */
    const b1 = $("#draw1"), b10 = $("#draw10"), b100 = $("#draw100"), b1k = $("#draw1000"), b10k = $("#draw10000");
    if (on) { if (b1) b1.disabled = true; if (b10) b10.disabled = true; if (b100) b100.disabled = true; if (b1k) b1k.disabled = true; if (b10k) b10k.disabled = true; }
    else renderStat();
  }
  async function doPull(n) {
    /* 2026-12-05 修的 bug：以前这里是 if (stage.open) return;
       —— 从别人的图鉴 / 榜单回来、或翻牌层被别处打断之后，stage.open 可能还挂着 true，
       点抽卡就静默 return，一点反应都没有（连着点也只是静默返回）。
       现在：只有翻牌层真的盖在屏幕上才拦（并且给一句话）；否则先把残留状态修好再抽。 */
    if (pulling) { toast("上一手还在算，等一下"); return; }
    if (!needLogin("抽卡")) return;
    /* 抽的是自己的卡：如果刚从别人的图鉴回来，先把只读数据源摘掉 */
    if (VIEWSRC) { VIEWSRC = null; page = 0; }
    if (stage.open) {
      const box = $("#stage");
      if (box && !box.hidden) { toast("先把这一张收下"); return; }
      stage.open = false;
      if (box) box.hidden = true;
      const sc = $("#s-card"); if (sc) sc.innerHTML = "";
    }
    regen();
    const online = loggedIn();
    if (S.quota < n) { toast("可抽次数不够，等一下或拆卡换抽"); return; }
    if (!online) S.quota -= n;               // 登录后扣次数在服务端做
    S.pulls += n;
    drawBusy(true);
    try {
      /* 登录了就让服务器抽（榜单只认服务端算出来的）；
         没登录 / 服务器挂了 / 8 秒没回就本地抽，只是不上榜 */
      let got = null;
      if (ACCT.token) {
        try {
          /* patch149：一万抽要给足时间（服务端要写一万行） */
          const res = await api("/api/pull", { n }, n >= 10000 ? 120000 : (n >= 1000 ? 45000 : 8000));
          got = res.cards;
          applyLevel(res.stats);
          /* 本地图鉴已经按返回的卡自己更新了，把「服务器抽数」标成最新，
             这样 refreshMe 不会为了对账再拉一次整份 owned（D1 读额度就是被这个吃掉的） */
          if (res.stats) S.srvPulls = Number(res.stats.pulls || 0);
        }
        catch (e) {
          if (online) {
            /* 登录后不在本地兜底：否则服务器一抖就能白拿次数 */
            S.pulls -= n; save(); renderStat();
            toast("服务器没应答，稍后再试（这次没扣次数）");
            return;
          }
          toast("服务器没应答，这次只在本地记");
        }
      }
      const out = [];
      for (let i = 0; i < n; i++) {
        const card = got && got[i] ? byId.get(got[i].id) : rollOne();
        if (!card) continue;
        const isNew = !S.owned[card.id];
        const before = isNew ? 0 : rawCount(card.id);
        if (isNew) S.owned[card.id] = { c: zeroC(), t: Date.now() };
        const tc = tcOf(card.id);
        if (tc) tc[baseIdx(card.id)]++;               // 新抽到的都是这张卡的原始阶
        if (!online) S.quota += BONUS[card.tier] || 0;   // 阶位返还次数（登录后由服务端加）
        out.push({ card, isNew, dup: before });
      }
      save();
      if (n >= 100) {
        /* 100 连抽不逐张翻牌：N 卡直接进图鉴，只把 R 以上拿去翻（主人 2026-12-05 定） */
        const cnt = { N: 0, R: 0, SR: 0, SSR: 0, UR: 0 };
        out.forEach(r => { cnt[r.card.tier] = (cnt[r.card.tier] || 0) + 1; });
        /* patch149：一万抽 N、R 都不翻牌，只把 SR / SSR / UR 拿去翻 */
        const big = n >= 10000;
        const show = big
          ? out.filter(r => r.card.tier === "SR" || r.card.tier === "SSR" || r.card.tier === "UR")
          : out.filter(r => r.card.tier !== "N");
        toast(big
          ? ("一万抽：UR " + cnt.UR + " · SSR " + cnt.SSR + " · SR " + cnt.SR + "（R " + cnt.R + " 和 N " + cnt.N + " 直接进图鉴，不翻牌）")
          : (n + " 抽：SSR " + cnt.SSR + " · SR " + cnt.SR + " · R " + cnt.R + " · N " + cnt.N + "（N 不翻牌）"));
        if (show.length) stageStart(show);
        else { stage.list = show; stage.i = 0; stage.open = false; $("#stage").hidden = true; renderGrid(show); }
      } else {
        stageStart(out);
      }
    } finally {
      drawBusy(false);
    }
  }

  /* ---------- 图片多源 ----------
     国内直连 api.bgm.tv / lain.bgm.tv 经常拉不动，按顺序换源：
     ①官方接口 → ②wsrv.nl(带 webp 压缩) → ③images.weserv.nl，全挂了才显示首字占位。 */
  /* patch170：1008 张预烤缩略图已灌进 worker 的 KV（同源 /t/<id>.webp），
     先拉一份 id 清单，命中就优先同源直出 —— 比 GitHub 烤图仓（单张 400–800ms）快得多。 */
  var LOCAL_IDS = null;
  (function () {
    try {
      fetch("t/_ids.json", { cache: "force-cache" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (a) { if (a && a.length) { var s = Object.create(null); for (var i = 0; i < a.length; i++) s[a[i]] = 1; LOCAL_IDS = s; } })
        .catch(function () {});
    } catch (e) {}
  })();
  function artSrcs(id, size, w, tier) {
    const path = "api.bgm.tv%2Fv0%2Fcharacters%2F" + id + "%2Fimage%3Ftype%3D" + size;
    /* 图床缩略图越小出得越快（实测 12 张冷启动：w=120 中位 4.9s、w=180 中位 12.3s、
       w=300 中位 8.9s，主要差在 wsrv 回源 + 转码）。网格 180、大卡 300、详情 450。 */
    const px = w || (size === "large" ? 450 : 300);
    /* 顺序：wsrv → wsrv 重试 → weserv → 官方兜底。
       实测 wsrv 会偶发失败（同一时刻并发 5 张，约 1 张报错），重试一次基本就回来了；
       重试那一发带随机参数，绕开可能被缓存下来的失败响应。 */
    const rnd = Math.random().toString(36).slice(2, 8);
    /* 高档次（SR/SSR，共 1008 张）的网格小图在仓库里预烤好了（t/<id>.webp，宽 220），
       由本站同源直供 —— 国内它是最稳的，也完全不用等 wsrv 回源。
       注意 tier 在 app.js:32 已经被 tierName() 转成字符串了（"N"/"R"/"SR"/"SSR"），
       这里不能写成 tier >= 2（字符串比数字永远是 false，会白烤一遍图）。 */
    const local = ((tier === "SR" || tier === "SSR") && px <= 360) ? ["t/" + id + ".webp?b=360"] : [];
    /* 全量烤图仓（acgn-img-a / -b / -c）：22 万张卡按 id%3 分三个仓库，由 GitHub Actions
       直接连 bangumi 官方接口烤成 180px webp，和本站同一个主机 helimengbulang.github.io，
       国内直连可用、且有正常的 HTTP 缓存 —— 网格小图先走它，命中就完全不用等图床。
       仓库里没有的（还没烤到 / 该 id 无图）会立刻 404，error 里自动落到下一个源。 */
    const baked = (px <= 200) ? ["https://helimengbulang.github.io/acgn-img-" + "abc".charAt(id % 3) + "/t/" + id + ".webp"] : [];
    var localKV = (LOCAL_IDS && LOCAL_IDS[id] && px <= 400) ? ["t/" + id + ".webp"] : [];
    return localKV.concat(baked).concat(local).concat([
      "https://wsrv.nl/?url=" + path + "&output=webp&w=" + px + "&q=68",
      "https://wsrv.nl/?url=" + path + "&output=webp&w=" + px + "&q=68&_r=" + rnd,
      "https://images.weserv.nl/?url=" + path + "&w=" + px + "&q=72",
      "https://api.bgm.tv/v0/characters/" + id + "/image?type=" + size
    ]);
  }
  // 自填图片反代：localStorage 里存一个模板，{url} 会被换成编码后的原图地址
  // 例：https://你的worker.workers.dev/?url={url}
  function imgProxy() {
    try { return (localStorage.getItem("acgnGacha.imgProxy") || "").trim(); } catch (e) { return ""; }
  }
  /* 墙内主机常常「连着但不响应」，等满就会拖死整页：
     单源最多等 20 秒 —— 实测 wsrv 回源一张要 2~10 秒，之前 6 秒就换源反而把
     正在下的请求掐掉、再从头来一遍，越等越慢；只有真报错才记账，
     某个图床连挂 3 次就拉黑 30 分钟，之后连请求都不发。 */
  const ART_T = 20000;
  const ART_DEAD_MS = 30 * 60000;
  function deadMap() {
    try { return JSON.parse(localStorage.getItem("acgnGacha.artDead") || "{}") || {}; } catch (e) { return {}; }
  }
  function saveDead(m) { try { localStorage.setItem("acgnGacha.artDead", JSON.stringify(m)); } catch (e) {} }
  function hostOf(u) { try { return new URL(u, location.href).host; } catch (e) { return String(u).slice(0, 24); } }
  const artFails = {};
  function artMiss(u) {
    const h = hostOf(u);
    artFails[h] = (artFails[h] || 0) + 1;
    if (artFails[h] >= 3) { const m = deadMap(); m[h] = Date.now() + ART_DEAD_MS; saveDead(m); artFails[h] = 0; }
  }
  function artHit(u) { const h = hostOf(u); if (artFails[h]) delete artFails[h]; }
  function artDead(u) { const t = deadMap()[hostOf(u)]; return !!(t && t > Date.now()); }

  /* 不再自己排队：浏览器对同一域名本来就有连接上限，自己再排一层反而会因为
     后台标签页的定时器节流把整个队列卡死（实测整页图一张都不出）。 */

  function setArt(img, id, size, onFail, w, tier) {
    let list = artSrcs(id, size, w, tier);
    const px = imgProxy();
    if (px) {
      const raw = "https://api.bgm.tv/v0/characters/" + id + "/image?type=" + size;
      const enc = encodeURIComponent(raw);
      const u = px.indexOf("{url}") >= 0 ? px.replace("{url}", enc)
        : (/[=\/]$/.test(px) ? px + enc : px + "?url=" + enc);
      list.unshift(u);
    }
    /* patch148：把这枚图的取图参数记下来，等它真的可见了再重来 */
    img._art = { id: id, size: size, onFail: onFail, w: w, tier: tier };
    list = list.filter(u => !artDead(u));
    if (!list.length) { if (onFail) onFail(); return; }   // 全都拉黑过：直接出占位，不发请求
    img._artTry = (img._artTry || 0) + 1;
    (function () {
      let i = 0, done = false, failed = false, timer = null;
      const end = () => { if (done) return; done = true; clearTimeout(timer); };
      const next = () => {
        clearTimeout(timer);
        if (done) return;
        /* patch148：图已挂进 DOM 却看不见（display:none / 离屏 / 弹层还没开）时不要硬耗 20 秒超时，
           挂个等待标记，交给 artRetry() 等它可见再起链——否则会被误判成取图失败，永久打占位 */
        if (img.isConnected && !img.getClientRects().length) {
          img.dataset.artWait = "1";
          end();
          return;
        }
        if (i >= list.length) { failed = true; if (onFail) onFail(); img.dataset.artWait = "1"; end(); return; }
        const src = list[i++];
        // 超时只是「这个源太慢」，不算它坏，不记账；真报错才 artMiss
        timer = setTimeout(() => { next(); }, ART_T);
        img.src = src;
      };
      img.addEventListener("error", () => { if (done) return; artMiss(img.src); next(); });
      img.addEventListener("load", () => {
        artHit(img.src); img.classList.add("ok");
        delete img.dataset.artWait;
        const cd = img.closest ? img.closest(".card") : null;
        if (cd) cd.classList.remove("noart");   /* patch148：重试成功把占位收回去 */
        end();
      });
      next();
    })();
  }

  /* patch148：把「等可见再取」的图捡回来重试（每张最多 3 轮），切页面 / 后台定时都会踢一脚 */
  function artRetry() {
    const ims = document.querySelectorAll("img[data-art-wait]");
    for (let k = 0; k < ims.length; k++) {
      const im = ims[k];
      if (!im._art) continue;
      if (!im.isConnected || !im.getClientRects().length) continue;
      if ((im._artTry || 0) >= 3) { delete im.dataset.artWait; continue; }
      const a = im._art;
      delete im.dataset.artWait;
      setArt(im, a.id, a.size, a.onFail, a.w, a.tier);
    }
  }
  setInterval(artRetry, 1200);

  function cardEl(card, opts) {
    opts = opts || {};
    const shownTier = opts.tier || tierOf(card.id);   // 合成升阶后按新阶位显示
    const el = document.createElement("div");
    el.className = "card t-" + shownTier;
    el.dataset.cid = card.id;
    if (selMode) el.classList.add("sel-mode");
    if (selMode && sel.has(card.id)) el.classList.add("selon");
    const img = document.createElement("img");
    /* patch148：loading 必须先设，再让 setArt 给 src —— 反过来会让还没进视口的图被浏览器一直压着不发请求 */
    img.loading = opts.eager ? "eager" : "lazy"; img.alt = card.name;
    setArt(img, card.id, "medium", () => el.classList.add("noart"), opts.thumb || 180, shownTier);
    if (img.complete && img.naturalWidth) img.classList.add("ok");
    const media = document.createElement("div");
    media.className = "media";
    media.appendChild(img);
    const sil = document.createElement("div");
    sil.className = "sil";
    sil.textContent = (card.cn || card.name || "?").trim().charAt(0);
    media.appendChild(sil);

    const tier = document.createElement("div");
    tier.className = "tier"; tier.textContent = shownTier;
    media.appendChild(tier);
    if (opts.isNew) {
      const nt = document.createElement("div"); nt.className = "newtag"; nt.textContent = "NEW";
      media.appendChild(nt);
    }
    if (opts.count && opts.count > 1) {
      const c = document.createElement("div"); c.className = "count"; c.textContent = "×" + opts.count;
      media.appendChild(c);
    }
    const info = document.createElement("div");
    info.className = "info";
    info.innerHTML =
      '<div class="cname">' + esc(card.cn || card.name) + "</div>" +
      '<div class="cwork">' + esc(card.work || "—") + "</div>" +
      '<div class="cdate">' + fmtDate(card.date) + " 首次登场</div>";
    el.appendChild(media); el.appendChild(info);
    el.addEventListener("click", () => {
      if (selMode) {
        if (!copies(card.id)) { toast("这张还没有，选不了"); return; }
        toggleSel(card.id);
        el.classList.toggle("selon", sel.has(card.id));
        return;
      }
      openModal(card);
    });
    return el;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, m =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
  }

  /* ---------- 结果舞台：卡在画面中央翻开，逐张推进 ---------- */
  const stage = { list: [], i: 0, open: false };

  function stageCardEl(r) {
    const wrap = document.createElement("div");
    wrap.className = "flipcard big";
    const flip = document.createElement("div"); flip.className = "flipper";
    const back = document.createElement("div"); back.className = "face back";
    const front = document.createElement("div"); front.className = "face front";
    const inner = cardEl(r.card, { isNew: r.isNew, eager: true, thumb: 300, count: copies(r.card.id) });
    inner.style.border = "0"; inner.style.boxShadow = "none";
    front.appendChild(inner);
    flip.appendChild(back); flip.appendChild(front);
    wrap.appendChild(flip);
    return wrap;
  }

  /* SR / SSR 翻开特效：光柱 + 扩散环 + 迸散星屑 */
  function revealFx(el, tier) {
    if (tier !== "SR" && tier !== "SSR") return;
    const key = tier.toLowerCase();
    el.classList.add("reveal-" + key);
    const fx = document.createElement("div");
    fx.className = "fx fx-" + key;

    const rays = document.createElement("div");
    rays.className = "fx-rays";
    fx.appendChild(rays);

    const rings = tier === "SSR" ? 3 : 2;
    for (let k = 0; k < rings; k++) {
      const ring = document.createElement("div");
      ring.className = "fx-ring";
      ring.style.animationDelay = (k * 0.13).toFixed(2) + "s";
      fx.appendChild(ring);
    }

    const n = tier === "SSR" ? 28 : 16;
    for (let k = 0; k < n; k++) {
      const s = document.createElement("i");
      s.className = "fx-spark";
      const ang = (k / n) * Math.PI * 2 + Math.random() * 0.6;
      const dist = 80 + Math.random() * (tier === "SSR" ? 170 : 110);
      s.style.setProperty("--tx", (Math.cos(ang) * dist).toFixed(1) + "px");
      s.style.setProperty("--ty", (Math.sin(ang) * dist).toFixed(1) + "px");
      s.style.animationDelay = (Math.random() * 0.14).toFixed(2) + "s";
      const size = (tier === "SSR" ? 7 + Math.random() * 4 : 5 + Math.random() * 3);
      s.style.width = s.style.height = size.toFixed(1) + "px";
      fx.appendChild(s);
    }

    el.appendChild(fx);
    setTimeout(() => { if (fx.parentNode) fx.remove(); }, 1700);
  }

  function stageShow() {
    const r = stage.list[stage.i];
    const host = $("#s-card");
    if (!r) { stageClose(); return; }
    host.innerHTML = "";
    const el = stageCardEl(r);
    host.appendChild(el);
    $("#s-count").textContent = (stage.i + 1) + " / " + stage.list.length;
    $("#s-hint").textContent = "正在翻开…";
    $("#s-next").textContent = stage.i + 1 < stage.list.length ? "下一张" : "收下";
    setTimeout(() => {
      if (!host.contains(el)) return;
      if (!el.classList.contains("open")) {
        el.classList.add("open");
        revealFx(el, r.card.tier);
        sfx(r.card.tier);
        if (r.card.tier === "SSR") flash();
      }
      setTimeout(() => {
        if (!host.contains(el)) return;
        $("#s-hint").textContent = stage.i + 1 < stage.list.length
          ? "点「下一张」继续 · 还剩 " + (stage.list.length - stage.i - 1) + " 张"
          : "点「收下」回到抽卡页";
      }, 460);
    }, 260);
  }

  function stageNext() {
    if (!stage.open) return;
    const r = stage.list[stage.i];
    const el = $("#s-card .flipcard");
    if (el && !el.classList.contains("open")) {
      el.classList.add("open");
      if (r) { revealFx(el, r.card.tier); sfx(r.card.tier); if (r.card.tier === "SSR") flash(); }
      return;
    }
    stage.i++;
    if (stage.i >= stage.list.length) { stageClose(); return; }
    stageShow();
  }

  function stageClose() {
    stage.open = false;
    $("#stage").hidden = true;
    $("#s-card").innerHTML = "";
    renderGrid(stage.list);
  }

  function stageStart(list) {
    stage.list = list;
    stage.i = 0;
    stage.open = true;
    $("#stage").hidden = false;
    stageShow();
  }

  /* 抽完之后的汇总网格 */
  function renderGrid(list) {
    const box = $("#result");
    box.innerHTML = "";
    list.forEach(r => {
      const wrap = document.createElement("div");
      wrap.className = "flipcard open";
      const flip = document.createElement("div"); flip.className = "flipper";
      const back = document.createElement("div"); back.className = "face back";
      const front = document.createElement("div"); front.className = "face front";
      const inner = cardEl(r.card, { isNew: r.isNew, eager: true, thumb: 300, count: copies(r.card.id) });
      inner.style.border = "0"; inner.style.boxShadow = "none";
      inner.addEventListener("click", e => e.stopPropagation());
      front.appendChild(inner);
      flip.appendChild(back); flip.appendChild(front);
      wrap.appendChild(flip);
      wrap.addEventListener("click", () => openModal(r.card));
      box.appendChild(wrap);
    });
    box.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  /* ---------- 图鉴 ---------- */
  let page = 0;
  let sortKey = "tier", sortDir = -1;   // -1 从高到低/新到旧
  const filt = { ownedOnly: true, tier: "all", pool: "all", q: "" };

  function currentList() {
    let arr;
    if (filt.ownedOnly) {
      /* patch169：卡池分片可能还没下完，已收集的卡先用 id 占位，别让它凭空消失 */
      arr = Object.keys(ownedSrc()).map(id => {
        const hit = byId.get(+id);
        if (hit) return hit;
        return { id: +id, name: "#" + id, cn: "#" + id, tier: "N", pool: "", poolRank: 0, collects: 0, globalRank: 0, work: "", date: "" };
      });
    } else {
      arr = cards;
    }
    if (filt.tier !== "all") arr = arr.filter(c => tierOf(c.id) === filt.tier);
    if (filt.pool !== "all") arr = arr.filter(c => c.pool === filt.pool);
    const q = filt.q.trim().toLowerCase();
    if (q) {
      arr = arr.filter(c =>
        c.name.toLowerCase().includes(q) ||
        (c.cn && c.cn.toLowerCase().includes(q)) ||
        (c.work && c.work.toLowerCase().includes(q)) ||
        String(c.id) === q);
    }
    const owned = S.owned;
    const got = c => (owned[c.id] ? owned[c.id].t : 0);
    const cmp = {
      tier: (a, b) => TR[tierOf(a.id)] - TR[tierOf(b.id)] || a.collects - b.collects || a.id - b.id,
      date: (a, b) => String(a.date).localeCompare(String(b.date)) || a.id - b.id,
      got: (a, b) => got(a) - got(b) || a.id - b.id,
      count: (a, b) => copies(a.id) - copies(b.id) || (got(b) - got(a)) || a.id - b.id,
      work: (a, b) => collator.compare(a.work || "", b.work || "") || collator.compare(a.cn || a.name, b.cn || b.name),
      name: (a, b) => collator.compare(a.cn || a.name, b.cn || b.name) || a.id - b.id
    }[sortKey];
    arr = arr.slice().sort((a, b) => sortDir * cmp(a, b) || collator.compare(a.cn || a.name, b.cn || b.name));
    return arr;
  }

  function renderDex() {
    const arr = currentList();
    const pages = Math.max(1, Math.ceil(arr.length / PER));
    if (page >= pages) page = pages - 1;
    if (page < 0) page = 0;
    const slice = arr.slice(page * PER, page * PER + PER);
    const grid = $("#dexgrid");
    grid.innerHTML = "";
    slice.forEach(c => {
      const el = cardEl(c, { count: copies(c.id) });
      grid.appendChild(el);
    });
    if (!slice.length) {
      grid.innerHTML = '<div class="hint" style="grid-column:1/-1;padding:20px 0">没有匹配的卡</div>';
    }
    $("#pageinfo").textContent = (page + 1) + " / " + pages;
    $("#dexcount").textContent = VIEWSRC
      ? ("共 " + arr.length + " 张（" + VIEWSRC.name + " 的收藏）")
      : ("共 " + arr.length + " 张" + (filt.ownedOnly ? "（已收集）" : "（全部卡池）"));
    $("#prev").disabled = page <= 0;
    $("#next").disabled = page >= pages - 1;
  }

  /* ---------- 弹层 ---------- */
  function openModal(card) {
    const c = tcOf(card.id);
    const tIdx = topIdx(card.id);             // 当前最高阶（有高阶卡就按高阶显示）
    const n = c ? c[tIdx] : 0;                // 这一阶上有几张
    const shown = ORDER[tIdx];
    const mi = mergeIdx(card.id);             // 手里够 10 张的最高那一阶（UR 到顶为 -1）
    const canMerge = mi >= 0;
    const mFrom = canMerge ? ORDER[mi] : "";
    const mNext = canMerge ? ORDER[mi + 1] : "";
    const box = $("#modalbox");
    box.innerHTML =
      '<div class="media"><img data-art="' + card.id + '" alt=""></div>' +
      '<h3 class="t-' + shown + '"><span style="color:var(--t2)">' + esc(card.cn || card.name) + "</span></h3>" +
      '<div class="mrow">' + esc(card.name) + (card.cn ? "" : "") + "<br>" +
      esc(card.work || "—") + "　" + fmtDate(card.date) + "<br>" +
      "收藏 " + card.collects + "　·　全站第 " + card.globalRank + " 名" +
      (n ? "　·　持有 " + shown + " ×" + n + (copies(card.id) > n ? "（各阶共 " + copies(card.id) + " 张）" : "") : "　·　未持有") +
      (upOf(card.id) ? "　·　已升 " + upOf(card.id) + " 阶" : "") + "</div>" +
      '<div class="row">' +
      (canMerge ? '<button class="btn small" id="mMerge">合成 1 张 ' + mNext + "（消耗 " + MERGE_N + " 张 " + mFrom + "）</button>" : "") +
      (n > 1 && FRAG[shown] > 0 ? '<button class="btn small" id="mFrag">分解 1 张 ' + shown + "（+" + FRAG[shown] + ' 碎片）</button>' : "") +
      (n > 1 ? '<button class="btn small" id="mGift">赠送给别人</button>' : "") +
      '<button class="btn ghost small" id="mClose">关闭</button></div>' +
      '<div id="mGiftBox"></div>';
    $("#modal").hidden = false;
    const mimg = box.querySelector("img[data-art]");
    if (mimg) setArt(mimg, mimg.getAttribute("data-art"), "large", () => {
      const md = box.querySelector(".media"); if (md) md.classList.add("noart");
    });

    const close = () => { $("#modal").hidden = true; };
    box.querySelector("#mClose").addEventListener("click", close);

    const mb = box.querySelector("#mMerge");
    if (mb) mb.addEventListener("click", async () => {
      if (VIEWSRC) { toast("这是别人的图鉴，只能看"); return; }
      const cc = tcOf(card.id), from = mergeIdx(card.id);
      if (!cc || from < 0) { toast("要 " + MERGE_N + " 张一样的才合得动"); return; }
      /* 登录了就让服务器扣（榜上的数只认服务端）；断网退回本地 */
      if (ACCT.token) {
        try { const rj = await api("/api/merge", { card: card.id }); applyLevel(rj.stats); }
        catch (e) { toast(errText(e)); return; }
      }
      cc[from] -= MERGE_N;
      cc[from + 1] = (cc[from + 1] || 0) + 1;
      save(); renderStat(); renderDex(); close();
      toast("合成成功 → " + ORDER[from + 1] + " 阶「" + (card.cn || card.name) + "」");
    });

    const fb = box.querySelector("#mFrag");
    if (fb) fb.addEventListener("click", async () => {
      if (VIEWSRC) { toast("这是别人的图鉴，只能看"); return; }
      const from = topIdx(card.id), gain = FRAG[ORDER[from]] || 0;
      const drop1 = () => {
        const cc = tcOf(card.id);
        if (cc) {
          cc[from] = Math.max(0, (cc[from] || 0) - 1);
          if (cc.every(x => x <= 0)) delete S.owned[card.id];
        }
      };
      if (!needLogin("分解")) return;
      if (!ACCT.token) {
        drop1(); S.frags += gain;
        save(); renderStat(); renderDex(); close();
        toast("分解完成，碎片 +" + gain);
        return;
      }
      fb.disabled = true;
      try {
        const r = await api("/api/scrap", { cards: [card.id], mode: "one" }, 15000);
        drop1();
        if (r.frags != null) S.frags = Number(r.frags) || 0;
        if (r.stats) applyLevel(r.stats);
        save(); renderStat(); renderDex(); close();
        toast("分解完成，碎片 +" + (r.frag == null ? gain : r.frag));
      } catch (e) {
        fb.disabled = false;
        toast("分解失败：" + errText(e));
      }
    });
    const gb = box.querySelector("#mGift");
    if (gb) gb.addEventListener("click", () => {
      /* 一次性赠卡码：G2 + 卡 id + 随机串；服务器没有，靠接收方本地记「用过」拦第二次 */
      const nonce = Math.random().toString(36).slice(2, 10);
      const code = btoa("G2:" + card.id + ":" + nonce).replace(/=+$/, "");
      const cc = tcOf(card.id), from = topIdx(card.id);
      cc[from]--;
      if (cc.every(x => x <= 0)) delete S.owned[card.id];
      save(); renderStat(); renderDex();
      const holder = box.querySelector("#mGiftBox");
      holder.innerHTML =
        '<p class="hint" style="margin:12px 0 6px">一次性赠卡码：只能被接收一次。发出去之后你这边的 1 张已扣除，旧版 G1 码全部作废。</p>' +
        '<textarea readonly>' + code + "</textarea>";
      const ta = holder.querySelector("textarea");
      ta.select();
      try { document.execCommand("copy"); toast("赠卡码已复制"); } catch (e) {}
    });
  }
  $("#modal").addEventListener("click", e => { if (e.target.id === "modal") $("#modal").hidden = true; });

  /* ---------- 接收赠卡 ---------- */
  async function redeem(code) {
    code = (code || "").trim().replace(/\s+/g, "");
    if (!code) return;
    if (!needLogin("收赠卡")) return;
    if (loggedIn()) {
      try {
        const r = await api("/api/redeem", { code }, 20000);
        const cid = Number(r.card);
        if (!S.owned[cid]) S.owned[cid] = { c: zeroC(), t: Date.now() };
        const tc2 = tcOf(cid); if (tc2) tc2[baseIdx(cid)]++;
        applyLevel(r.stats); save(); renderStat(); renderDex();
        const c2 = byId.get(cid);
        toast("收到「" + (c2 ? (c2.cn || c2.name) : "卡片") + "」×1");
      } catch (e) { toast(e.message); }
      return;
    }
    if (/^G1/i.test(code)) { toast("旧版赠卡码已全部作废"); return; }
    let raw = "";
    try { raw = atob(code + "==".slice(0, (4 - code.length % 4) % 4)); } catch (e) { toast("赠卡码无效"); return; }
    const m = /^G2:(\d+):([a-z0-9]+)$/i.exec(raw);
    if (!m) { toast("赠卡码无效（旧版 G1 码已作废）"); return; }
    const id = +m[1];
    if (S.codes[code]) { toast("这个赠卡码已经用过了"); return; }
    const card = byId.get(id);
    if (!card) { toast("这张卡不在卡池里"); return; }
    if (!S.owned[id]) S.owned[id] = { c: zeroC(), t: Date.now() };
    const tc = tcOf(id);
    tc[baseIdx(id)]++;                       // 收到的也是这张卡的原始阶
    S.codes[code] = Date.now();
    save(); renderStat(); renderDex();
    toast("收到「" + (card.cn || card.name) + "」×1");
  }

  /* ---------- 顶栏数据 ---------- */
  /* 等级奖励：服务端给出「累计已发 grant」，本地只领差额（S.quota 一直在本地） */
  function applyLevel(st) {
    if (!st || st.lv == null) return;
    const who = (ACCT.user && ACCT.user.name) || "";
    if (S.grantWho !== who) { S.grantWho = who; S.grantSeen = 0; }
    const seen = Number(S.grantSeen || 0), grant = Number(st.grant || 0);
    if (grant > seen && !loggedIn()) {
      const add = grant - seen;
      S.quota += add;
      S.grantSeen = grant;
      toast("升到 LV" + st.lv + "，奖励 " + add.toLocaleString() + " 抽");
    } else {
      S.grantSeen = grant;
    }
    if (st.quota != null) S.quota = Math.max(0, Number(st.quota) || 0);   // 次数唯一权威：服务端
    S.lv = Number(st.lv) || 0;
    S.score = Number(st.score || 0);
    S.lvNeed = Number(st.need || 0);
    if (st.frags != null) S.frags = Number(st.frags) || 0;
    save();
    renderStat();
  }

  /* ---------- 批量分解（多选） ---------- */
  let selMode = false;
  const sel = new Set();
  const selVal = id => { const left = copies(id) - 1; if (left < 1) return 0; return left * (FRAG[ORDER[topIdx(id)]] || 0); };
  const selLeft = id => Math.max(0, copies(id) - 1);
  const selTotal = () => { let x = 0; sel.forEach(id => { x += selVal(id); }); return x; };
  const selTaken = () => { let x = 0; sel.forEach(id => { x += selLeft(id); }); return x; };
  /* 按阶位批量选：当前列表里这一阶、且有重复的卡一起选上（再点一次取消这一阶） */
  const tierIds = t => currentList().filter(c => copies(c.id) > 1 && tierOf(c.id) === t).map(c => c.id);
  function selByTier(t) {
    const ids = tierIds(t);
    if (!ids.length) { toast("这一阶没有可分解的重复卡"); return; }
    const allIn = ids.every(id => sel.has(id));
    ids.forEach(id => { if (allIn) sel.delete(id); else sel.add(id); });
    renderSelBar();
  }
  function renderSelBar() {
    const bar = $("#selBar");
    if (!bar) return;
    bar.hidden = !selMode;
    $("#bulkBtn").classList.toggle("onp", selMode);
    if (!selMode) return;
    $("#selCount").textContent = "已选 " + sel.size + " 张卡 · 拆 " + selTaken() + " 张";
    $("#selFrag").textContent = "≈ " + selTotal().toLocaleString() + " 碎片";
    $("#selDo").disabled = !selTotal();
    document.querySelectorAll("#selBar .seltier").forEach(b => {
      const ids = tierIds(b.dataset.stier);
      b.classList.toggle("on", !!ids.length && ids.every(id => sel.has(id)));
      b.disabled = !ids.length;
    });
  }
  function toggleSel(id) {
    if (sel.has(id)) sel.delete(id); else sel.add(id);
    renderSelBar();
  }
  function setSelMode(on) {
    selMode = !!on; sel.clear();
    renderSelBar(); renderDex();
    if (selMode) toast("点卡片多选，选好点「分解」");
  }
  async function bulkScrap() {
    if (!needLogin("分解")) return;
    if (!sel.size) return;
    const ids = Array.from(sel);
    const doBtn = $("#selDo");
    const doTxt = doBtn.textContent;
    const CH = 500;            // patch133：一次只发 500 张，服务端按 90 张一批查，免得撞 D1 参数上限
    let doneCnt = 0, doneFrag = 0;
    doBtn.disabled = true;
    try {
      for (let i = 0; i < ids.length; i += CH) {
        const part = ids.slice(i, i + CH);
        doBtn.textContent = "分解中 " + (i + part.length) + "/" + ids.length;
        const r = await api("/api/scrap", { cards: part, mode: "dups" }, 30000);
        doneCnt += Number(r.count) || 0;
        doneFrag += Number(r.frag) || 0;
        (r.list || []).forEach(it => {
          const cc = tcOf(it.card);
          if (!cc) return;
          const from = topIdx(it.card);
          cc[from] = Math.max(0, (cc[from] || 0) - (it.n || 1));
          if (cc.every(x => x <= 0)) delete S.owned[it.card];
        });
        if (r.frags != null) S.frags = Number(r.frags) || 0;
        if (r.stats) applyLevel(r.stats);
        save(); renderStat();
      }
      selMode = false; sel.clear(); renderSelBar(); renderDex();
      toast("分解 " + doneCnt + " 张，碎片 +" + doneFrag.toLocaleString());
    } catch (e) {
      toast("分解失败：" + errText(e) + (doneCnt ? "（已经拆掉 " + doneCnt + " 张）" : ""));
      renderSelBar();
    } finally {
      doBtn.textContent = doTxt;
      doBtn.disabled = false;
    }
  }

  function renderStat() {
    $("#stat").textContent = "已收集 " + ownedCount() + " / " + TOTAL.toLocaleString();
    $("#stat2").textContent = "累计 " + S.pulls + " 抽";
    /* 碎片也是账号资产：没登录不给数字，免得看着像"这个号的碎片" */
  $("#stat3").textContent = "碎片 " + (loggedIn() ? Math.round(S.frags).toLocaleString() : "—");
    /* 没登录就没有「这个号的次数」：本地缓存不该显示成他的进度 */
    const on = loggedIn();
    $("#qnum").textContent = on ? S.quota : "—";
    $("#qfill").style.width = (on ? Math.max(0, Math.min(100, (S.quota / MAXQ) * 100)) : 0) + "%";
    $("#draw1").disabled = S.quota < 1;
    $("#draw10").disabled = S.quota < 10;
    $("#draw100").disabled = S.quota < 100;
    if ($("#draw1000")) $("#draw1000").disabled = S.quota < 1000;
    /* patch149：一万抽 = 消耗 10000 次 + LV3 及以上 */
    if ($("#draw10000")) {
      const lvNow = Number(S.lv || 0);
      const btn = $("#draw10000");
      btn.disabled = S.quota < 10000 || lvNow < 3;
      btn.title = lvNow < 3
        ? "一万抽要 LV3（累计 10 万分）才解锁，当前 LV" + (lvNow || 1)
        : (S.quota < 10000 ? "可抽次数不到 10000（每分钟回 10 次，上限 10000）" : "消耗 10000 次 · N 和 R 不翻牌");
    }
    const lvEl = $("#statLv");
    if (lvEl) {
      lvEl.textContent = "LV" + (S.lv || 0);
      const need = Number(S.lvNeed || 0), sc = Number(S.score || 0);
      lvEl.title = need
        ? "下一级 " + need.toLocaleString() + " 积分（还差 " + Math.max(0, need - sc).toLocaleString() + "）"
        : "";
    }
  }

  /* ---------- 事件 ---------- */
  $$(".tab").forEach(t => t.addEventListener("click", () => { if (t.dataset.view) switchView(t.dataset.view); }));

  $("#draw1").addEventListener("click", () => doPull(1));
  $("#draw10").addEventListener("click", () => doPull(10));
  $("#draw100").addEventListener("click", () => doPull(100));
  if ($("#draw1000")) $("#draw1000").addEventListener("click", () => doPull(1000));
  if ($("#draw10000")) $("#draw10000").addEventListener("click", () => doPull(10000));
  /* ---------- 市场（patch137）：抽数当货币，碎片买卖 ---------- */
  const MKT = { price: 1, open: false, sess: null, next: 0, hist: [], timer: 0, tick: 0, busy: false };
  const MKT_WIN = [[12, 16], [17, 20], [21, 23]];
  const MKT_BJ = 8 * 3600 * 1000;

  function mktNum(el) {
    let n = Math.floor(Number(el && el.value) || 1);
    if (!isFinite(n) || n < 1) n = 1;
    return Math.min(n, 100000);
  }
  function mktFmt(v) {
    v = Number(v) || 1;
    if (v >= 1000) return Math.round(v).toLocaleString();
    if (v >= 10) return String(Math.round(v * 10) / 10);
    return String(Math.round(v * 100) / 100);
  }
  function mktClock() {
    const d = new Date(Date.now() + MKT_BJ);
    const p = x => String(x).padStart(2, "0");
    return p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + ":" + p(d.getUTCSeconds());
  }
  function mktNextWin(ms) {
    const d = new Date(ms + MKT_BJ);
    const ds = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - MKT_BJ;
    for (let k = 0; k < 3; k++) {
      for (let i = 0; i < MKT_WIN.length; i++) {
        const st = ds + k * 86400000 + MKT_WIN[i][0] * 3600000;
        if (st > ms) return st;
      }
    }
    return 0;
  }
  function mktPaintTips() {
    const p = MKT.price;
    const bn = mktNum($("#mktBuyN")), sn = mktNum($("#mktSellN"));
    if ($("#mktBuyTip")) $("#mktBuyTip").textContent = "花费 " + Math.max(1, Math.round(bn * p)).toLocaleString() + " 碎片";
    if ($("#mktSellTip")) $("#mktSellTip").textContent = "可得 " + Math.max(1, Math.floor(sn * p)).toLocaleString() + " 碎片";
    const on = MKT.open && loggedIn();
    if ($("#mktBuy")) $("#mktBuy").disabled = !on;
    if ($("#mktSell")) $("#mktSell").disabled = !on;
  }
  function mktPaintHead() {
    if ($("#mktTime")) $("#mktTime").textContent = mktClock();
    if ($("#mktPrice")) $("#mktPrice").textContent = mktFmt(MKT.price);
    let st = "休市", sub = "";
    if (MKT.open && MKT.sess) {
      const names = ["午市", "晚市", "夜市"];
      st = names[MKT.sess.i] || "开市";
      const left = Math.max(0, MKT.sess.end - Date.now());
      sub = "还有 " + Math.floor(left / 60000) + " 分 " + String(Math.floor((left % 60000) / 1000)).padStart(2, "0") + " 秒收市";
    } else {
      const nx = MKT.next || mktNextWin(Date.now());
      if (nx) {
        const left = Math.max(0, nx - Date.now());
        const hh = Math.floor(left / 3600000), mm = Math.floor((left % 3600000) / 60000);
        sub = hh > 0 ? "下一场 " + hh + " 小时 " + mm + " 分后开市" : "下一场 " + mm + " 分后开市";
      }
    }
    if ($("#mktState")) $("#mktState").textContent = st;
    if ($("#mktSub")) $("#mktSub").textContent = sub;
  }
  function mktChart() {
    const cv = $("#mktChart");
    if (!cv || !cv.getContext) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(320, cv.clientWidth || 900), h = 280;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    const g = cv.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    const pad = { l: 62, r: 16, t: 16, b: 24 };
    let pts = (MKT.hist || []).slice(-120).map(p => [Number(p[0]) || 0, Math.max(0.01, Number(p[1]) || 1)]);
    if (!pts.length) pts = [[Date.now(), Math.max(0.01, MKT.price)]];
    let lo = Math.min.apply(null, pts.map(p => p[1]));
    let hi = Math.max.apply(null, pts.map(p => p[1]));
    if (!(hi > lo)) { lo = lo / 1.7; hi = hi * 1.7; }
    const lx = v => Math.log(Math.max(0.01, v));
    const y0 = lx(lo), yr = (lx(hi) - y0) || 1;
    const X = i => pad.l + (w - pad.l - pad.r) * (pts.length === 1 ? 1 : i / (pts.length - 1));
    const Y = v => pad.t + (h - pad.t - pad.b) * (1 - (lx(v) - y0) / yr);
    g.font = "12px system-ui,-apple-system,Segoe UI,sans-serif";
    g.strokeStyle = "rgba(120,110,90,.18)";
    g.fillStyle = "#8b8172";
    for (let i = 0; i <= 4; i++) {
      const v = Math.exp(y0 + yr * (i / 4));
      const y = Y(v);
      g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke();
      g.fillText(mktFmt(v), 6, y + 4);
    }
    g.beginPath();
    pts.forEach((p, i) => { const x = X(i), y = Y(p[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.strokeStyle = "#c9a227"; g.lineWidth = 2.4; g.lineJoin = "round"; g.stroke();
    g.lineTo(X(pts.length - 1), h - pad.b); g.lineTo(X(0), h - pad.b); g.closePath();
    const grd = g.createLinearGradient(0, pad.t, 0, h - pad.b);
    grd.addColorStop(0, "rgba(201,162,39,.30)"); grd.addColorStop(1, "rgba(201,162,39,0)");
    g.fillStyle = grd; g.fill();
    const lx2 = X(pts.length - 1), ly2 = Y(pts[pts.length - 1][1]);
    g.beginPath(); g.arc(lx2, ly2, 4.5, 0, Math.PI * 2); g.fillStyle = "#c9a227"; g.fill();
  }
  async function mktLoad(quiet) {
    try {
      const j = await api("/api/market", null, 12000);
      MKT.price = Number(j.price) || 1;
      MKT.open = !!j.open;
      MKT.sess = j.sess || null;
      MKT.hist = j.hist || [];
      MKT.next = j.sess && j.sess.start > Date.now() ? j.sess.start : 0;
    } catch (e) {
      if (!quiet) toast("行情拉不到：" + errText(e));
    }
    mktPaintHead(); mktPaintTips(); mktChart();
  }
  function mktEnter() {
    if (!MKT.timer) {
      MKT.timer = setInterval(() => {
        if (document.hidden) return; /* patch150：后台标签不跑 */
        mktPaintHead();
        MKT.tick += 1;
        if (MKT.tick % 15 === 0) { mktLoad(true); aucLoad(true); chatLoad(true); /* patch145 */ }
      }, 1000);
    }
    mktLoad(true);
    aucLoad(true);
    chatLoad(true); /* patch145 */
  }
  /* patch150：离开市场就停表 + 清空卡面，别让 1 秒 tick 一直跑、DOM 一直挂着 */
  function mktLeave() {
    if (MKT.timer) { clearInterval(MKT.timer); MKT.timer = 0; }
    MKT.tick = 0;
    AUCT.list = []; AUCT.hist = []; AUCT.gridSig = ""; AUCT.selSig = "";
    CHAT.list = []; CHAT.sig = "";
    const g = $("#auctGrid"); if (g) g.innerHTML = "";
  }
  async function mktTrade(side) {
    if (!needLogin(side === "buy" ? "买入抽数" : "卖出抽数")) return;
    if (MKT.busy) return;
    const n = mktNum($(side === "buy" ? "#mktBuyN" : "#mktSellN"));
    const btn = $(side === "buy" ? "#mktBuy" : "#mktSell");
    const old = btn ? btn.textContent : "";
    MKT.busy = true;
    if (btn) { btn.disabled = true; btn.textContent = "挂单中…"; }
    try {
      const r = await api("/api/market/" + side, { n: n }, 20000);
      if (r.stats) applyLevel(r.stats);
      renderStat();
      if (side === "buy") toast("买入 " + r.n + " 抽，碎片 -" + r.cost);
      else toast("卖出 " + r.n + " 抽，碎片 +" + r.gain);
      await mktLoad(true);
    } catch (e) {
      toast((side === "buy" ? "买不了：" : "卖不了：") + errText(e));
    } finally {
      MKT.busy = false;
      if (btn) btn.textContent = old;
      mktPaintTips();
    }
  }
  if ($("#mktBuy")) $("#mktBuy").addEventListener("click", () => mktTrade("buy"));
  if ($("#mktSell")) $("#mktSell").addEventListener("click", () => mktTrade("sell"));
  if ($("#mktBuyN")) $("#mktBuyN").addEventListener("input", mktPaintTips);
  if ($("#mktSellN")) $("#mktSellN").addEventListener("input", mktPaintTips);
  /* ---------- patch141 挂卖 / 拍卖 ---------- */
  const AUCT = { list: [], hist: [], phase: null, me: 0, busy: false, q: "", cq: "", selSig: "", gridSig: "" }; /* patch150 */
  const aucTierIdx = { N: 0, R: 1, SR: 2, SSR: 3, UR: 4 };
  /* patch142：卡名优先用汉语名（cn），没有中文名才退回原名 */
  const aucName = id => { const c = byId.get(id); if (!c) return "#" + id; return c.cn || c.name || ("#" + id); };
  const aucTier = t => ORDER[Number(t) || 0] || "N";
  const aucPad = v => (v < 10 ? "0" + v : "" + v);

  function aucFmtEnd(t) { const d = new Date(Number(t) || 0); return aucPad(d.getHours()) + ":" + aucPad(d.getMinutes()); }
  function aucLeft(t) {
    const ms = Math.max(0, (Number(t) || 0) - Date.now());
    const hh = Math.floor(ms / 3600000), mm = Math.floor((ms % 3600000) / 60000);
    return hh > 0 ? hh + " 小时 " + mm + " 分" : mm + " 分";
  }
  /* 我手上的卡，摊平成「卡 + 阶 + 张数」，高阶在前 */
  function aucOwnList() {
    const out = [], own = ownedSrc() || {};
    Object.keys(own).forEach(id => {
      const o = own[id]; if (!o) return;
      const c = o.c ? o.c.slice() : [o.n || 0, 0, 0, 0, 0];
      c.forEach((k, ti) => { if (k > 0) out.push({ id: Number(id), tier: ORDER[ti], n: k }); });
    });
    out.sort((x, y) => (aucTierIdx[y.tier] - aucTierIdx[x.tier]) || (x.id - y.id));
    return out;
  }
  /* patch142b：挂卖下拉也支持搜索（按汉语名/原名/作品/编号/阶） */
  function aucOwnFilt() {
    const q = String(AUCT.cq || "").trim().toLowerCase();
    const all = aucOwnList();
    if (!q) return all;
    return all.filter(function (o) {
      const c = byId.get(o.id) || {};
      const hay = ((c.cn || "") + " " + (c.name || "") + " " + (c.work || "") + " #" + o.id + " " + o.tier).toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }
  /* patch150：下拉绝不灌满整库（1 万+ 张会卡死），最多列 200 项 + 提示，数据没变就不重建 */
  function aucFillSelect() {
    const sel = $("#auctCsel"); if (!sel) return;
    const all = aucOwnList(), opts = aucOwnFilt(), keep = sel.value;
    const CAP = 200, head = opts.slice(0, CAP);
    const sig = String(AUCT.cq || "") + "|" + all.length + "|" + head.map(o => o.id + ":" + o.tier + ":" + o.n).join(",");
    if (sig === AUCT.selSig) return;
    AUCT.selSig = sig;
    const html = head.map(o => '<option value="' + o.id + '|' + o.tier + '">' + o.tier + " · " + aucName(o.id) + "（有 " + o.n + " 张）</option>").join("");
    sel.innerHTML = head.length
      ? html + (opts.length > CAP ? '<option value="" disabled>……还有 ' + (opts.length - CAP) + ' 张，用上面的搜索缩小范围</option>' : "")
      : '<option value="">' + (all.length ? "没有搜到这张卡" : "（卡库里还没有卡）") + "</option>";
    if (keep && opts.some(o => (o.id + "|" + o.tier) === keep)) sel.value = keep;
    if ($("#auctCqTip")) {
      const q = String(AUCT.cq || "").trim();
      $("#auctCqTip").textContent = q
        ? ("我的卡里命中 " + opts.length + " 项")
        : (all.length > CAP ? ("共 " + all.length + " 项，只列前 " + CAP + " 项，搜一下更快") : "");
    }
  }
  function aucPaintHead() {
    const ph = AUCT.phase;
    if ($("#auctPhase")) $("#auctPhase").textContent = ph ? (ph.canSell ? "挂单中 · 21:00–14:00" : "今天已停止挂单") : "";
    if ($("#auctHint")) $("#auctHint").textContent = ph ? ("出价截止 " + aucFmtEnd(ph.bidEnd)) : "";
    const bs = $("#auctSell"); if (bs) bs.disabled = !ph || !ph.canSell || AUCT.busy;
  }
  /* patch142：按「有出价的卡 → UR → SSR → SR → R → N」铺卡面；有出价的角标当前成交价 + 出价者 */
  const AUC_TORD = { UR: 4, SSR: 3, SR: 2, R: 1, N: 0 };
  function aucFilt() {
    const q = String(AUCT.q || "").trim().toLowerCase();
    const L = (AUCT.list || []).filter(function (a) {
      if (!q) return true;
      const c = byId.get(a.card) || {};
      const hay = ((c.cn || "") + " " + (c.name || "") + " " + (c.work || "") + " #" + a.card + " " + aucTier(a.tier)).toLowerCase();
      return hay.indexOf(q) >= 0;
    });
    L.sort(function (x, y) {
      const hb = (Number(y.cur) > 0 ? 1 : 0) - (Number(x.cur) > 0 ? 1 : 0);
      if (hb) return hb;
      const tt = (AUC_TORD[aucTier(y.tier)] || 0) - (AUC_TORD[aucTier(x.tier)] || 0);
      if (tt) return tt;
      return ((Number(x.min) || 0) - (Number(y.min) || 0)) || (x.id - y.id);
    });
    return L;
  }
  function aucRender() {
    const grid = $("#auctGrid");
    if (!grid) return;
    const all = AUCT.list || [], L = aucFilt(); /* patch150 */
    if ($("#auctEmpty")) {
      $("#auctEmpty").style.display = L.length ? "none" : "";
      $("#auctEmpty").textContent = all.length ? "没有搜到这张卡" : "暂时没有人挂卡";
    }
    if ($("#auctCount")) $("#auctCount").textContent = all.length ? ("在卖 " + all.length + " 张" + (String(AUCT.q || "").trim() ? " · 命中 " + L.length : "")) : "";
    const gsig = String(AUCT.q || "") + "|" + L.map(function (a) { return a.id + ":" + a.cur + ":" + a.end + ":" + (a.ext || 0) + ":" + a.seller; }).join(",");
    if (gsig === AUCT.gridSig) return;
    AUCT.gridSig = gsig;
    const CAP = 40, shown = L.slice(0, CAP);
    grid.innerHTML = shown.map(function (a) {
      const seller = Number(a.seller) === AUCT.me;
      const cur = Number(a.cur) || 0, step = Number(a.step) || 0, tier = aucTier(a.tier);
      const act = seller
        ? '<button class="btn ghost small" type="button" disabled>我的挂单</button>'
        : '<input class="mkt-num auc-bid-n" type="number" min="' + step + '" step="1" placeholder="≥' + step + '" data-id="' + a.id + '">' +
          '<button class="btn small auc-bid" type="button" data-id="' + a.id + '">出价</button>';
      return '<div class="auct-cell' + (seller ? " mine" : "") + '" data-aid="' + a.id + '">' +
        '<div class="auct-pic"><img data-art="' + a.card + '" data-tier="' + tier + '" loading="lazy" decoding="async" alt=""></div>' +
        (cur > 0 ? '<div class="auct-badge">成交 ' + cur + ' 碎片<span class="auct-bn">' + (a.bname || "玩家") + '</span></div>' : "") +
        '<b class="auct-tier t' + tier + '">' + tier + '</b>' +
        '<div class="auct-nm">' + aucName(a.card) + '</div>' +
        '<div class="auct-sub">' + (cur > 0 ? "当前 " + cur + " 碎片" : "底价 " + a.min + " 碎片") + '</div>' +
        '<div class="auct-sub">' + (seller ? "我挂的" : (a.sname || "玩家") + " 挂") + " · 截止 " + aucFmtEnd(a.end) + (a.ext ? " · 已加时" : "") + '</div>' +
        '<div class="auct-act">' + act + '</div>' +
      "</div>";
    }).join("") + (L.length > CAP ? '<div class="auct-more">只画前 ' + CAP + ' 张，共 ' + L.length + ' 张 —— 用上面的搜索找具体的卡</div>' : "");
    Array.prototype.forEach.call(grid.querySelectorAll("img[data-art]"), function (im) {
      setArt(im, Number(im.getAttribute("data-art")), "medium", function () { if (im.parentNode) im.parentNode.classList.add("noart"); }, 180, im.getAttribute("data-tier"));
    });
    Array.prototype.forEach.call(grid.querySelectorAll(".auc-bid"), function (b) {
      b.addEventListener("click", function () { aucBid(Number(b.getAttribute("data-id"))); });
    });
  }
  async function aucLoad(quiet) {
    try {
      const j = await api("/api/auct", null, 15000);
      AUCT.list = j.list || [];
      AUCT.hist = j.hist || [];
      AUCT.phase = j.phase || null;
      AUCT.me = Number(j.me) || 0;
    } catch (e) {
      if (!quiet) toast("挂卖拉不到：" + errText(e));
    }
    aucFillSelect(); aucPaintHead(); aucRender();
  }
  async function aucSell() {
    if (AUCT.busy) return;
    if (!needLogin("挂卖")) return;
    const sel = $("#auctCsel");
    if (!sel || !sel.value) { toast("卡库里还没有卡"); return; }
    const parts = String(sel.value).split("|");
    const card = Number(parts[0]), tier = parts[1] || "N";
    /* patch163：后端认 0–4 下标，别把字母直接发过去（原来发 "N" 会被判成「没选卡」） */
    const tierIdx = aucTierIdx[tier] != null ? aucTierIdx[tier] : Math.floor(Number(tier));
    /* patch143：底价不给默认值，空着点挂单就失败，并提示他填 */
    const minEl = $("#auctMin");
    const rawMin = String(minEl && minEl.value != null ? minEl.value : "").trim();
    const min = Math.floor(Number(rawMin));
    if (!rawMin || !isFinite(min) || min < 1) {
      toast("挂单失败：请先填底价（碎片）");
      if (minEl) {
        minEl.focus();
        minEl.classList.add("bad");
        setTimeout(function () { minEl.classList.remove("bad"); }, 1400);
      }
      return;
    }
    const btn = $("#auctSell"), old = btn ? btn.textContent : "";
    AUCT.busy = true;
    if (btn) { btn.disabled = true; btn.textContent = "挂单中…"; }
    try {
      const r = await api("/api/auct/sell", { card: card, tier: tierIdx, min: min }, 20000); /* patch163 */
      if (r.stats) applyLevel(r.stats);
      const o = S.owned[card];
      if (o && o.c) {
        const gi = aucTierIdx[tier];
        if (o.c[gi] > 0) o.c[gi] -= 1;
        if (o.c.every(v => v <= 0)) delete S.owned[card];
        save();
      }
      renderStat();
      toast(tier + " " + aucName(card) + " 已挂上，截止 " + aucFmtEnd(r.end));
      await aucLoad(true);
    } catch (e) {
      toast("挂不上：" + errText(e));
    } finally {
      AUCT.busy = false;
      if (btn) { btn.textContent = old; }
      aucPaintHead();
    }
  }
  async function aucBid(id) {
    if (AUCT.busy) return;
    if (!needLogin("出价")) return;
    const inp = document.querySelector('.auc-bid-n[data-id="' + id + '"]');
    /* patch143：出价也不给默认值，空着点就提示要填多少起 */
    const rawBid = String(inp && inp.value != null ? inp.value : "").trim();
    const price = Math.floor(Number(rawBid));
    const need = Math.max(1, Math.floor(Number(inp && inp.getAttribute("min")) || 1));
    if (!rawBid || !isFinite(price) || price < need) {
      toast(rawBid ? ("出价不能低于 " + need + " 碎片") : ("请先填出价（至少 " + need + " 碎片）"));
      if (inp) {
        inp.focus();
        inp.classList.add("bad");
        setTimeout(function () { inp.classList.remove("bad"); }, 1400);
      }
      return;
    }
    AUCT.busy = true;
    try {
      const r = await api("/api/auct/bid", { id: id, price: price }, 20000);
      if (r.stats) applyLevel(r.stats);
      renderStat();
      toast("出价 " + r.price + " 碎片" + (r.ext ? "，加时到 " + aucFmtEnd(r.end) : ""));
      await aucLoad(true);
    } catch (e) {
      toast("出不了价：" + errText(e));
    } finally {
      AUCT.busy = false;
    }
  }
  /* ===== patch145：市场聊天 ===== */
  const CHAT = { list: [], sig: "", busy: false };
  function chatTime(ts) {
    const d = new Date(Number(ts) || 0);
    if (!Number(ts)) return "";
    const p = n => (n < 10 ? "0" : "") + n;
    const now = new Date();
    const same = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    return (same ? "" : (p(d.getMonth() + 1) + "-" + p(d.getDate()) + " ")) + p(d.getHours()) + ":" + p(d.getMinutes());
  }
  function chatRender() {
    const box = $("#chatList"), empty = $("#chatEmpty"), hint = $("#chatHint");
    if (!box) return;
    const list = CHAT.list || [];
    box.innerHTML = list.map(function (m) {
      const nm = String(m.name || ("玩家" + m.uid));
      const tx = String(m.text || "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      return '<li class="chat-row"><span class="chat-nm">' + nm.replace(/</g, "&lt;") + '</span>' +
        '<span class="chat-tx">' + tx + '</span><span class="chat-ts">' + chatTime(m.ts) + '</span></li>';
    }).join("");
    if (empty) empty.style.display = list.length ? "none" : "";
    if (hint) hint.textContent = list.length ? ("共 " + list.length + " 条") : "大家都能看见";
    box.scrollTop = box.scrollHeight;
  }
  async function chatLoad(quiet) {
    try {
      const j = await api("/api/chat", null, 15000);
      const list = Array.isArray(j && j.list) ? j.list : [];
      const sig = list.map(m => m.id).join(",");
      if (sig === CHAT.sig) return;
      CHAT.sig = sig;
      CHAT.list = list;
      chatRender();
    } catch (e) {
      if (!quiet) toast("聊天加载失败：" + errText(e));
    }
  }
  async function chatSend() {
    if (!needLogin("说话")) return;
    if (CHAT.busy) return;
    const inp = $("#chatText"), btn = $("#chatSend");
    const text = String((inp && inp.value) || "").trim();
    if (!text) { toast("说点什么再发"); if (inp) inp.focus(); return; }
    CHAT.busy = true;
    if (btn) btn.disabled = true;
    try {
      await api("/api/chat", { text: text }, 20000);
      if (inp) inp.value = "";
      CHAT.sig = "";
      await chatLoad(true);
    } catch (e) {
      toast("没发出去：" + errText(e));
    } finally {
      CHAT.busy = false;
      if (btn) btn.disabled = false;
    }
  }
  if ($("#chatSend")) $("#chatSend").addEventListener("click", chatSend);
  if ($("#chatText")) $("#chatText").addEventListener("keydown", function (e) {
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); chatSend(); }
  });

  if ($("#auctSell")) $("#auctSell").addEventListener("click", aucSell);
  if ($("#auctCsel")) $("#auctCsel").addEventListener("focus", aucFillSelect);
  /* patch150：搜索框输入防抖，每敲一个字不再全量重建 */
  var aucCqT = 0, aucQT = 0;
  if ($("#auctCq")) $("#auctCq").addEventListener("input", function (e) {
    AUCT.cq = e.target.value;
    clearTimeout(aucCqT); aucCqT = setTimeout(aucFillSelect, 220);
  });
  if ($("#auctQ")) $("#auctQ").addEventListener("input", function (e) {
    AUCT.q = e.target.value;
    clearTimeout(aucQT); aucQT = setTimeout(aucRender, 220);
  });

  window.addEventListener("resize", () => {
    const v = $("#view-market");
    if (v && v.classList.contains("on")) mktChart();
  });

  $("#mute").addEventListener("click", () => {
    muted = !muted; S.muted = muted; save();
    $("#mute").classList.toggle("off", muted);
    $("#mute").textContent = muted ? "🔇" : "🔊";
  });

  $("#redeemBtn").addEventListener("click", () => { $("#redeemBox").hidden = false; $("#redeemInput").focus(); });
  $("#redeemCancel").addEventListener("click", () => { $("#redeemBox").hidden = true; });
  $("#redeemOk").addEventListener("click", () => {
    redeem($("#redeemInput").value);
    $("#redeemInput").value = ""; $("#redeemBox").hidden = true;
  });

  $("#search").addEventListener("input", e => { filt.q = e.target.value; page = 0; renderDex(); });
  $("#sortby").addEventListener("change", e => { sortKey = e.target.value; page = 0; renderDex(); });
  $("#dir").addEventListener("click", () => {
    sortDir *= -1; $("#dir").textContent = sortDir < 0 ? "↓" : "↑"; page = 0; renderDex();
  });
  $("#prev").addEventListener("click", () => { page--; renderDex(); });
  $("#next").addEventListener("click", () => { page++; renderDex(); });

  $("#bulkBtn").addEventListener("click", () => setSelMode(!selMode));
  $("#selAll").addEventListener("click", () => {
    document.querySelectorAll("#dexgrid .card").forEach(el => {
      const id = Number(el.dataset.cid);
      if (id && copies(id)) { sel.add(id); el.classList.add("selon"); }
    });
    renderSelBar();
  });
  $("#selNone").addEventListener("click", () => {
    sel.clear(); renderSelBar();
    document.querySelectorAll("#dexgrid .card.selon").forEach(el => el.classList.remove("selon"));
  });
  $("#selDo").addEventListener("click", () => { bulkScrap(); });
  $("#selExit").addEventListener("click", () => setSelMode(false));
  document.querySelectorAll("#selBar .seltier").forEach(b => { b.addEventListener("click", () => selByTier(b.dataset.stier)); });

  $("#ownedOnly").addEventListener("click", () => {
    filt.ownedOnly = !filt.ownedOnly;
    $("#ownedOnly").classList.toggle("on", filt.ownedOnly);
    page = 0; renderDex();
  });
  $$(".chip[data-tier]").forEach(b => b.addEventListener("click", () => {
    filt.tier = b.dataset.tier;
    $$(".chip[data-tier]").forEach(x => x.classList.toggle("ont", x === b));
    page = 0; renderDex();
  }));
  $$(".chip[data-pool]").forEach(b => b.addEventListener("click", () => {
    filt.pool = b.dataset.pool;
    $$(".chip[data-pool]").forEach(x => x.classList.toggle("onp", x === b));
    page = 0; renderDex();
  }));

  $("#s-next").addEventListener("click", e => { e.stopPropagation(); stageNext(); });
  $("#stage").addEventListener("click", e => { if (e.target && e.target.id === "stage") stageNext(); });
  $("#s-detail").addEventListener("click", e => {
    e.stopPropagation();
    const r = stage.list[stage.i];
    if (r) openModal(r.card);
  });

  document.addEventListener("keydown", e => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    if (!$("#modal").hidden) {
      if (e.code === "Escape") { e.preventDefault(); $("#modal").hidden = true; }
      return;
    }
    if (stage.open) {
      if (e.code === "Space" || e.code === "NumpadEnter" || e.code === "Enter" || e.code === "Escape") {
        e.preventDefault();
        if (e.code === "Escape") stageClose(); else stageNext();
      }
      return;
    }
    if (e.code === "Space" && $("#view-draw").classList.contains("on") && !typing) {
      e.preventDefault(); doPull(1);
    }
  });

  /* 首次交互解锁音频（浏览器要求用户手势后 AudioContext 才能出声） */
  ["pointerdown", "keydown", "touchstart"].forEach(ev =>
    document.addEventListener(ev, () => {
      const c = ac(); if (c && c.state === "suspended") c.resume();
    }, { passive: true }));

  /* ---------- 账号 / 榜单（服务端记账，才会上榜） ----------
     不登录也能抽（本地随机、本地存档），只是不进榜。
     登录后：抽卡/合成走服务器，/api/me?full=1 把整份持有表拉回来覆盖本地。 */
  const AKEY = "acgnGacha.acct";
  let ACCT = { token: "", user: null };
  try { ACCT = JSON.parse(localStorage.getItem(AKEY) || "null") || ACCT; } catch (e) { /* 存档坏了就当没登录 */ }
  const saveAcct = () => { try { localStorage.setItem(AKEY, JSON.stringify(ACCT)); } catch (e) {} };

  /* ---------- 次数奖励：登录每日 +2000，首次上传头像 +1000（本地存领取记录） ---------- */
  const CLAIM_LOGIN = 2000, CLAIM_AV = 1000, CKEY = "acgn.claims.v1";
  function claimAll() { try { return JSON.parse(localStorage.getItem(CKEY) || "{}") || {}; } catch (e) { return {}; } }
  function claimSave(o) { try { localStorage.setItem(CKEY, JSON.stringify(o)); } catch (e) {} }
  function claimUid() { return ACCT.user ? (ACCT.user.email || ACCT.user.name || "") : ""; }
  function todayKey() { const d = new Date(); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }
  function claimRec() { const all = claimAll(), k = claimUid(); const rec = all[k] || (all[k] = {}); return { all, k, rec }; }
  function grantQ(num, msg) { S.quota += num; save(); renderStat(); renderClaims(); if (msg) toast(msg); }
  function renderClaims() {
    const on = !!(ACCT.token && ACCT.user);
    const card = $("#claimCard"); if (card) card.hidden = !on;
    const b = $("#claimLogin"); if (!b || !on) return;
    const rec = claimRec().rec;
    const got = !!(S.claims & 1 || rec.login);
    const gotAv = !!(S.claims & 2 || rec.av);
    b.disabled = got;
    b.textContent = got ? "首次登录奖励已领取 +2000" : "领取首次登录奖励 +2000 次";
    const av = $("#claimAv");
    if (av) { av.disabled = gotAv; av.textContent = gotAv ? "首次头像奖励已领取 +1000" : "首次上传头像再领 1000 次"; }
  }
  async function claimBonus(k) {
    if (!(ACCT.token && ACCT.user)) { acctMsg("先登录再领"); return; }
    const bit = k === "login" ? 1 : 2;
    if (S.claims & bit) { renderClaims(); return; }
    let j = null;
    try { j = await api("/api/claim", { k: k }, 10000); }
    catch (e) { toast("领奖失败：" + e.message); return; }
    S.claims = (j.claims | 0) || (S.claims | bit);
    const { all, k: ck, rec } = claimRec();
    if (k === "login") rec.login = 1; else rec.av = 1;
    all[ck] = rec; claimSave(all);
    if (j.added) grantQ(j.added, (k === "login" ? "首次登录奖励 +" : "首次头像奖励 +") + j.added + " 次");
    else { save(); renderClaims(); }
  }
  function claimLoginBonus() { return claimBonus("login"); }
  function grantAvatarBonus() { return claimBonus("av"); }

  /* 老账号迁移 + 自动补发：一次性奖励一律以服务端 users.claims 为准，
     本地记录只在上报一次时用来「置位」，不再是发放依据（换浏览器/换设备不能重领）。 */
  async function autoClaims() {
    if (!(ACCT.token && ACCT.user)) return;
    const { rec } = claimRec();
    const sync = {};
    if (rec.login) sync.login = 1;
    if (rec.av) sync.av = 1;
    try {
      const j = await api("/api/claim", { sync: sync }, 10000);
      S.claims = j.claims | 0; save(); renderClaims();
    } catch (e) { return; }   // 离线就先算了，刷新时再同步
    if (!(S.claims & 1)) await claimBonus("login");
    if (ACCT.user.avatar && !(S.claims & 2)) await claimBonus("av");
  }

  /* 接口地址：默认同源（本机 server.mjs，或自己那台机器直接发 dist）。
     静态托管（GitHub Pages）时把 index.html 里的 meta[name=gacha-api] 填成 Worker 地址。 */
  const API_BASE = (((document.querySelector('meta[name="gacha-api"]') || {}).content) || window.GACHA_API || "").replace(/\/+$/, "");

  async function api(path, body, ms) {
    const opt = { method: body ? "POST" : "GET", headers: {} };
    if (body) { opt.headers["Content-Type"] = "application/json"; opt.body = JSON.stringify(body); }
    if (ACCT.token) opt.headers.Authorization = "Bearer " + ACCT.token;
    /* 墙内/隧道下接口可能长时间不返回；不给超时的话 doPull 会一直 await，
       按钮像死了一样 —— 这里统一给一个上限，到点就抛，让调用方走本地兜底。 */
    let timer = null;
    if (ms && typeof AbortController === "function") {
      const ac = new AbortController();
      opt.signal = ac.signal;
      timer = setTimeout(() => { try { ac.abort(); } catch (e) {} }, ms);
    }
    let r;
    try { r = await fetch(API_BASE + path, opt); }
    catch (e) { throw new Error("网络没通"); }
    finally { if (timer) clearTimeout(timer); }
    let j = {};
    try { j = await r.json(); } catch (e) { /* 非 JSON 就当空 */ }
    if (!r.ok) throw new Error(j.error || ("HTTP " + r.status));
    return j;
  }

  const acctMsg = t => {
    const a = $("#acctMsg"); if (a) a.textContent = t;
    const b = $("#meMsg"); if (b) b.textContent = t;
  };

  /* 头像：本地选图 → canvas 压成 128×128 jpeg，体积小、直接存 D1 */
  function shrinkImage(file, size, q) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onerror = () => rej(new Error("读不了这张图"));
      fr.onload = () => {
        const im = new Image();
        im.onerror = () => rej(new Error("这张图打不开"));
        im.onload = () => {
          const s = Math.min(im.width, im.height);
          const cv = document.createElement("canvas");
          cv.width = size; cv.height = size;
          const ctx = cv.getContext("2d");
          ctx.fillStyle = "#141821"; ctx.fillRect(0, 0, size, size);
          ctx.drawImage(im, (im.width - s) / 2, (im.height - s) / 2, s, s, 0, 0, size, size);
          res(cv.toDataURL("image/jpeg", q));
        };
        im.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }

  /* 资料卡常驻图鉴顶部，只有「编辑个人信息」里的编辑项才收起 */
  function openEdit() {
    if (!(ACCT.token && ACCT.user)) return;
    const panel = $("#editPanel"); if (panel) panel.hidden = false;
    const row = $("#acctEditRow"); if (row) row.hidden = false;
    const inp = $("#acctNameInput");
    if (inp) { inp.value = (ACCT.user && ACCT.user.name) || ""; inp.focus(); }
  }
  function closeEdit() {
    const panel = $("#editPanel"); if (panel) panel.hidden = true;
    const row = $("#acctEditRow"); if (row) row.hidden = true;
    const msg = $("#meMsg"); if (msg) msg.textContent = "";
  }

  function paintAcct() {
    const on = !!(ACCT.token && ACCT.user);
    const name = on ? (ACCT.user.name || "无名") : "未登录";
    const mailEl = $("#acctMail2");
    if (mailEl) mailEl.textContent = on ? (ACCT.user.email || "") : "";
    const form = $("#acctForm"); if (form) form.hidden = on;
    const loginCard = $("#loginCard"); if (loginCard) loginCard.hidden = on;
    const cardEl = $("#meCard"); if (cardEl) cardEl.hidden = !on;
    if (!on) closeEdit();
    if ($("#acctName")) $("#acctName").textContent = name;
    if ($("#acctName2")) $("#acctName2").textContent = name;
    const img = $("#acctAvatarImg"), txt = $("#acctAvatarTxt"), box = $("#acctAvatar");
    const url = on && ACCT.user.avatar ? ACCT.user.avatar : "";
    if (img) {
      if (url) { img.src = url; img.hidden = false; } else { img.hidden = true; img.removeAttribute("src"); }
    }
    if (txt) { txt.hidden = !!url; txt.textContent = name.slice(0, 1); }
    if (box) box.classList.toggle("has", !!url);
    const claimCard = $("#claimCard"); if (claimCard) claimCard.hidden = !on;
    if (!on) {
      if ($("#acctStat")) $("#acctStat").textContent = "一个邮箱 = 一个账号 · 换设备用同一个邮箱登录，图鉴/次数/碎片都跟着走";
      if ($("#acctStat2")) $("#acctStat2").textContent = "";
      const st = $("#acctStats"); if (st) st.hidden = true;
    } else {
      const st = $("#acctStats"); if (st) st.hidden = false;
      renderClaims();
    }
  }

  /* 服务器持有表 → 本地存档（[card, tier, n]） */
  /* patch171：合并式写入 —— 服务端返回空/缺字段时绝不清掉本地收藏；同卡多阶保留 */
  function applyOwned(list) {
    if (!Array.isArray(list)) return 0;
    if (!S.owned) S.owned = {};
    let changed = 0;
    list.forEach(row => {
      if (!row || row.length < 3) return;
      const id = Number(row[0]), tier = row[1] | 0, n = row[2] | 0;
      if (!id || !n || tier < 0 || tier > 4) return;
      const old = S.owned[id];
      if (old && old.c) {
        if ((old.c[tier] | 0) >= n) return;
        old.c[tier] = n; old.t = Date.now(); changed++;
      } else {
        const c = zeroC(); c[tier] = n; S.owned[id] = { c: c, t: Date.now() }; changed++;
      }
    });
    if (changed) { save(); try { renderStat(); } catch (e) {} try { renderDex(); } catch (e) {} }
    return changed;
  }

  /* 本地存档 → 服务端：同卡同阶取较大张数。老号只在浏览器里抽过的卡，换设备登录后靠这一步补齐。 */
  async function pushLocalOwned(force) { /* patch171 */
    if (!ACCT.token) return 0;
    const ids = Object.keys(S.owned || {});
    if (!ids.length) return 0;
    const ukey = String((ACCT.user && (ACCT.user.email || ACCT.user.name)) || "");
    const store = "acgn.sync.v1";
    let done = {};
    try { done = JSON.parse(localStorage.getItem(store) || "{}") || {}; } catch (e) { done = {}; }
    if (ukey && done[ukey] && !force) return 0; /* patch171 */
    const rows = [];
    for (const id of ids) {
      const c = tcOf(id);
      const cid = Number(id);
      if (!c || !isFinite(cid)) continue;
      for (let t = 0; t < c.length; t++) if (c[t] > 0) rows.push([cid, t, c[t]]);
    }
    if (!rows.length) return 0;
    const j = await api("/api/sync", { owned: rows }, 60000);
    if (ukey) { done[ukey] = Date.now(); try { localStorage.setItem(store, JSON.stringify(done)); } catch (e) {} }
    return Number(j.merged || 0);
  }

  async function refreshMe() {
    if (!ACCT.token) return;
    try {
      const light = await api("/api/me");
      const st0 = light.stats || {};
      const pullsNow = Number(st0.pulls || 0);
      const seen = S.srvPulls == null ? -1 : Number(S.srvPulls);
      let j = light;
      /* 只有「本地没有图鉴数据」或「人在图鉴页且抽数对不上」才拉整份 owned。
         以前每次抽完都会重新拉一遍（大号 6 万张 = 6 万行读），D1 免费额度就是这么被打满的。 */
      const onDex = (() => { const v = $("#view-dex"); return !!(v && v.classList.contains("on")); })();
      /* patch171：老 origin 的存档救回 —— 带 ?sync=1 打开就强制把本地收藏推上云 */
      if (/[?&]sync=1/.test(location.search) && !window.__gc171Sync) {
        window.__gc171Sync = 1;
        try { await pushLocalOwned(true); } catch (e) {}
      }
      const needFull = (!S.owned || !Object.keys(S.owned).length || (pullsNow !== seen && onDex)) || (Number((light && light.stats && light.stats.collected) || 0) > Object.keys(S.owned || {}).length); /* patch171 自愈 */
      if (needFull) {
        /* 先把本地有的卡推给服务端，再拉回来：这样别的设备登同一个号，图鉴和这边一致 */
        try { await pushLocalOwned(); } catch (e) { /* 同步失败不影响登录 */ }
        j = await api("/api/me?full=1");
        applyOwned(j.owned);
        S.srvPulls = Number((j.stats || {}).pulls || 0);
        save();
      }
      if (j.claims != null) S.claims = Number(j.claims) | 0;   // 奖励位以服务端为准：换浏览器/换设备也认得已领过
      ACCT.user = j.user; saveAcct(); paintAcct(); autoClaims();
      const st = j.stats || {};
      applyLevel(st);
      renderClaims();
      const put = (sel, v) => { const el = $(sel); if (el) el.textContent = v; };
      const lv = Number(st.lv) || 0;
      put("#stLv", "LV" + lv);
      put("#stScore", Number(st.score || 0).toLocaleString());
      put("#stPulls", st.pulls || 0);
      put("#stCollect", st.collected || 0);
      put("#stBest", st.bestTier || "—");
      const statTxt =
        "积分按每张卡的最高阶算一次：N 1 · R 5 · SR 50 · SSR 600 · UR 10000（重复不算）";
      if ($("#acctStat")) $("#acctStat").textContent = statTxt;
      if ($("#acctStat2")) $("#acctStat2").textContent =
        "LV" + lv + " · 积分 " + Number(st.score || 0).toLocaleString() +
        " · 抽数 " + Number(st.pulls || 0).toLocaleString() +
        " · 收集 " + Number(st.collected || 0).toLocaleString() +
        (st.need ? " · 下一级 " + Number(st.need).toLocaleString() : "");
    } catch (e) {
      if (/401/.test(e.message)) { ACCT = { token: "", user: null }; saveAcct(); paintAcct(); }
      acctMsg("服务器：" + e.message);
    }
  }

  function rcMsg(t) { const b = $("#meMsg"); if (b) b.textContent = t; }
  function showRc(rc) {
    if (!rc) return;
    const t = "恢复码 " + rc + " —— 抄下来（只显示这一次），忘了密码时填它换新密码";
    acctMsg(t); rcMsg(t);
    toast("恢复码已生成，记得存好");
  }

  async function doAuth(kind) {
    const em = ($("#acctMail").value || "").trim();
    const pw = $("#acctPw").value || "";
    if (!em) return acctMsg("先填邮箱");
    try {
      acctMsg("连接中…");
      const body = kind === "reg" ? { email: em, pw, name: em.split("@")[0] } : { email: em, pw };
      const j = await api(kind === "reg" ? "/api/reg" : "/api/login", body);
      ACCT = { token: j.token, user: j.user }; saveAcct(); paintAcct();
      toast("已登录：" + j.user.name);
      await refreshMe(); renderBoard();
      if (j.rc) showRc(j.rc); else acctMsg("已登录：" + j.user.name);
    } catch (e) { acctMsg(errText(e)); }
  }

  async function sendCode() {
    const em = ($("#acctMail").value || "").trim();
    if (!em) return acctMsg("先填邮箱");
    try {
      acctMsg("发信中…");
      const j = await api("/api/code", { email: em });
      $("#resetBox").hidden = false;
      if (j.dev) {
        $("#acctCode").value = j.code;
        acctMsg("邮件服务还没开通，验证码直接显示：" + j.code + "，填好新密码点「重置密码」");
      } else {
        acctMsg("验证码已发到邮箱，10 分钟内有效");
      }
    } catch (e) { acctMsg(errText(e)); }
  }

  function showReset(on) {
    $("#resetBox").hidden = !on;
    $("#acctForgot").hidden = on;
    $("#pwRow").hidden = on;
    $("#acctLogin").hidden = on;
    $("#acctReg").hidden = on;
    acctMsg(on
      ? "填注册时给的恢复码（忘了可以在资料卡里点「查看 / 重设恢复码」重新拿一个），再填新密码点「重置密码」。"
      : "登录后抽卡由服务器记账，才会上榜。不登录照样能抽，只是不上榜。");
    if (on) { $("#acctCode").value = ""; const r = $("#resetRc"); if (r) r.value = ""; }
    $("#resetPw").value = "";
  }

  async function resetPassword() {
    const em = ($("#acctMail").value || "").trim();
    const rcv = $("#resetRc");
    const rc = (rcv ? rcv.value : "" || "").trim();
    const code = ($("#acctCode").value || "").trim();
    const pw = $("#resetPw").value || "";
    if (!em) return acctMsg("先填邮箱");
    if (!rc) return acctMsg("填注册时给的恢复码");
    if (pw.length < 6) return acctMsg("新密码至少 6 位");
    try {
      acctMsg("重置中…");
      const j = await api("/api/reset", rc ? { email: em, rc, pw } : { email: em, code, pw });
      showReset(false);
      $("#acctPw").value = "";
      acctMsg("密码改好了，用新密码登录");
      toast("密码已重置");
      if (j && j.rc) showRc(j.rc);
    } catch (e) { acctMsg(errText(e)); }
  }

  async function showMyRc() {
    if (!(ACCT.token && ACCT.user)) return acctMsg("先登录再生成恢复码");
    try {
      rcMsg("生成中…");
      const j = await api("/api/rc", {});
      showRc(j.rc);
    } catch (e) { rcMsg(e.message); }
  }

  async function codeLogin() {
    const em = ($("#acctMail").value || "").trim();
    const code = ($("#acctCode").value || "").trim();
    if (!em || !code) return acctMsg("邮箱和验证码都要填");
    try {
      acctMsg("验证中…");
      const j = await api("/api/login", { email: em, code });
      ACCT = { token: j.token, user: j.user }; saveAcct(); paintAcct();
      toast("已登录：" + j.user.name);
      await refreshMe(); renderBoard();
      if (j.rc) showRc(j.rc); else acctMsg("已登录：" + j.user.name);
    } catch (e) { acctMsg(errText(e)); }
  }

  let boardBy = "score";
  const BOARD_AV = {};
  const BOARD_LABEL = { score: "积分", pulls: "抽数", collect: "收集张数", ssr: "SSR+UR 张数" };

  function avatarHTML(name, av) {
    if (av) return '<img class="bav" src="' + av + '" alt="" />';
    return '<i class="bav txt">' + esc((name || "?").slice(0, 1)) + '</i>';
  }

  const QUOTA_HINT = "数据库今天的免费读取额度用完了（抽卡太狠啦），北京时间 08:00 自动恢复；这期间抽卡、图鉴照常。";
  function errText(e) {
    const m = String((e && e.message) || e || "");
    return /read limit|exceeded|SQLITE_NOMEM/i.test(m) ? QUOTA_HINT : m;
  }

  async function renderBoard() {
    const ol = $("#boardList");
    if (!ol) return;
    try {
      const j = await api("/api/board?by=" + boardBy);
      const list = j.list || [];
      if (!list.length) { ol.innerHTML = ""; $("#boardMsg").textContent = "还没有人上榜，去抽几发。"; return; }
      $("#boardMsg").textContent = "按" + (BOARD_LABEL[boardBy] || "") + "排名 · 共 " + list.length + " 人";
      ol.innerHTML = list.map((r, i) => {
        BOARD_AV[r.name] = r.avatar || "";
        const cls = i < 3 ? " class=\"m" + (i + 1) + "\"" : "";
        return "<li" + cls + " data-name=\"" + esc(r.name) + "\"><span class=\"rk\">" + (i + 1) + "</span>" +
          avatarHTML(r.name, r.avatar) +
          "<b class=\"bn\">" + esc(r.name) + "</b>" +
          "<span class=\"val\">" + Number(r.value || 0).toLocaleString() + "</span></li>";
      }).join("");
    } catch (e) {
      const m = String(e.message || e);
      $("#boardMsg").textContent = /read limit|exceeded|SQLITE_NOMEM/i.test(m) ? QUOTA_HINT : "榜读不到：" + m;
    }
  }

  /* 只有真后端起得来（同源有 /api/health）才露出「榜单 / 我的」页签；
     纯静态托管（GitHub Pages）上不显示，免得点进去全是报错 */
  fetch(API_BASE + "/api/health").then(r => r.ok).then(ok => {
    if (!ok) return;
    $$('.tab[data-view="board"]').forEach(tb => { tb.hidden = false; });
  }).catch(() => {});

  /* ---------- 视图切换 / 头像大图 / 玩家主页 ---------- */
  function paintDexOther() {
    const box = $("#dexOther"); if (!box) return;
    const on = !!VIEWSRC;
    box.hidden = !on;
    const me = $("#dexMe"); if (me) me.hidden = on;
    if (!on) return;
    if ($("#dexOtherName")) $("#dexOtherName").textContent = VIEWSRC.name;
    const av = VIEWSRC.avatar || "";
    const img = $("#dexOtherImg"), txt = $("#dexOtherTxt"), circ = $("#dexOtherAv");
    if (img) { if (av) { img.src = av; img.hidden = false; } else { img.hidden = true; img.removeAttribute("src"); } }
    if (txt) { txt.hidden = !!av; txt.textContent = (VIEWSRC.name || "?").slice(0, 1); }
    if (circ) circ.classList.toggle("has", !!av);
    const st = VIEWSRC.stats || {};
    if ($("#dexOtherScore")) $("#dexOtherScore").textContent = "积分 " + ((st.score || 0).toLocaleString());
    if ($("#dexOtherSub")) $("#dexOtherSub").textContent =
      "抽数 " + (st.pulls || 0) + "　·　收集 " + (st.collected || 0) + "　·　最高 " + (st.bestTier || "—");
  }
  async function openUserDex(name) {
    if (!name) return;
    switchView("dex");
    VIEWSRC = { name: name, avatar: BOARD_AV[name] || "", stats: {}, owned: {} };
    filt.ownedOnly = true;
    const ow = $("#ownedOnly"); if (ow) ow.classList.add("on");
    page = 0; paintDexOther(); renderDex();
    try {
      const j = await api("/api/user?name=" + encodeURIComponent(name) + "&full=1");
      const own = {};
      (j.owned || []).forEach(r => {
        const cid = r[0], t = Math.max(0, Math.min(4, r[1] | 0)), n = r[2] | 0;
        const o = own[cid] || (own[cid] = { c: [0, 0, 0, 0, 0] });
        o.c[t] += n;
      });
      VIEWSRC = { name: j.user.name, avatar: j.user.avatar || "", stats: j.stats || {}, owned: own };
      paintDexOther(); renderDex();
    } catch (e) { toast(errText(e)); }
  }
  function closeUserDex() {
    if (!VIEWSRC) return;
    VIEWSRC = null; page = 0; paintDexOther(); renderDex();
    if (ACCT.token) refreshMe();
  }

  function switchView(v) {
    /* 翻牌层 / 卡片详情 / 头像大图都是 position:fixed，不属于任何一个 .view ——
       换页时它们不会自动消失，会一直盖在上面吃点击（点抽卡没反应多半就是它）。
       所以每次换页先收干净。 */
    if (v !== "draw" && stage.open) stageClose();
    const st = $("#stage"); if (st && !st.hidden && v !== "draw") st.hidden = true;
    const md = $("#modal"); if (md && !md.hidden) md.hidden = true;
    const av = $("#avView"); if (av && !av.hidden) av.hidden = true;
    /* 离开图鉴就回到自己的收藏，别把「别人的图鉴」状态带着到处跑 */
    if (v !== "dex" && VIEWSRC) { VIEWSRC = null; page = 0; }
    $$(".tab").forEach(x => x.classList.toggle("on", x.dataset.view === v));
    $$(".view").forEach(s => s.classList.toggle("on", s.id === "view-" + v));
    if (v === "board") renderBoard();
    if (v !== "market") mktLeave(); /* patch150 */
    if (v === "market") mktEnter();
    if (v === "draw") renderStat();
    paintDexOther();
    if (v === "dex") { renderDex(); if (ACCT.token) refreshMe(); }
    artRetry();   /* patch148：换页后把刚变可见的图捡起来 */
  }

  function viewAvatar(url, name) {
    if (!url) return;
    const box = $("#avView");
    if (!box) return;
    $("#avViewImg").src = url;
    const nm = $("#avViewName"); if (nm) nm.textContent = name || "";
    box.hidden = false;
  }
  function closeAvatar() { const b = $("#avView"); if (b) b.hidden = true; }

  if ($("#claimLogin")) {
    $("#claimLogin").addEventListener("click", claimLoginBonus);
    $("#claimAv").addEventListener("click", () => {
      if (!(ACCT.token && ACCT.user)) { acctMsg("先登录再换头像"); return; }
      if ((S.claims & 2) || claimRec().rec.av) { acctMsg("头像奖励已经领过了"); return; }
      $("#acctAvatarFile").click();
    });
    renderClaims();
  }

  if ($("#acctLogin")) {
    paintAcct();

    $("#avView").addEventListener("click", closeAvatar);
    if ($("#dexBack")) $("#dexBack").addEventListener("click", closeUserDex);
    if ($("#dexOtherAv")) $("#dexOtherAv").addEventListener("click", () => {
      if (VIEWSRC && VIEWSRC.avatar) viewAvatar(VIEWSRC.avatar, VIEWSRC.name);
      else toast("这位还没设头像");
    });
    $("#boardList").addEventListener("click", ev => {
      const li = ev.target && ev.target.closest ? ev.target.closest("li[data-name]") : null;
      if (!li) return;
      const nm = li.dataset.name || "";
      openUserDex(nm);
    });

    /* 点头像 = 看大图；换头像单独一个按钮 */
    $("#acctAvatar").addEventListener("click", () => {
      if (!ACCT.token) return acctMsg("先登录，再玩头像");
      if (ACCT.user && ACCT.user.avatar) viewAvatar(ACCT.user.avatar, ACCT.user.name);
      else acctMsg("还没有头像，点「换头像」传一张");
    });
    $("#acctAvChange").addEventListener("click", () => {
      if (!ACCT.token) return acctMsg("先登录，再换头像");
      $("#acctAvatarFile").click();
    });
    $("#acctAvatarFile").addEventListener("change", async ev => {
      const f = ev.target.files && ev.target.files[0];
      ev.target.value = "";
      if (!f) return;
      try {
        acctMsg("处理头像…");
        const url = await shrinkImage(f, 128, 0.85);
        const j = await api("/api/profile", { avatar: url });
        ACCT.user = Object.assign({}, ACCT.user, { avatar: j.avatar || url, name: j.name || ACCT.user.name });
        saveAcct(); paintAcct(); acctMsg("头像换好了"); renderBoard(); grantAvatarBonus();
      } catch (e) { acctMsg(errText(e)); }
    });

    /* 改名 */
    $("#acctEditBtn").addEventListener("click", () => { openEdit(); });
    $("#acctNameCancel").addEventListener("click", () => { $("#acctEditRow").hidden = true; });
    $("#editClose").addEventListener("click", () => { closeEdit(); });
    $("#acctNameSave").addEventListener("click", async () => {
      const name = ($("#acctNameInput").value || "").trim();
      if (name.length < 2) return acctMsg("昵称至少 2 个字");
      try {
        acctMsg("保存中…");
        const j = await api("/api/profile", { name });
        ACCT.user = Object.assign({}, ACCT.user, { name: j.name || name });
        saveAcct(); paintAcct();
        $("#acctEditRow").hidden = true;
        acctMsg("昵称改成「" + ACCT.user.name + "」了");
        renderBoard();
      } catch (e) { acctMsg(errText(e)); }
    });


    $("#acctLogin").addEventListener("click", () => doAuth("login"));
    $("#acctReg").addEventListener("click", () => doAuth("reg"));
    $("#acctSend").addEventListener("click", sendCode);
    $("#acctForgot").addEventListener("click", () => showReset(true));
    $("#resetBack").addEventListener("click", () => showReset(false));
    $("#resetDo").addEventListener("click", resetPassword);
  if ($("#acctRcBtn")) $("#acctRcBtn").addEventListener("click", showMyRc);
    $("#acctQuit").addEventListener("click", async () => {
      try { await api("/api/logout", {}); } catch (e) { /* 退不掉也照退本地 */ }
      ACCT = { token: "", user: null }; saveAcct(); paintAcct(); acctMsg("已退出");
    });
    $("#boardFresh").addEventListener("click", renderBoard);
    $$("#view-board .chip").forEach(b => b.addEventListener("click", () => {
      $$("#view-board .chip").forEach(x => x.classList.toggle("onb", x === b));
      boardBy = b.dataset.by;
      renderBoard();
    }));
    if (ACCT.token) refreshMe();
  }

  /* ---------- 定时 ---------- */
  setInterval(() => { regen(); renderStat(); }, 1000);
  /* 登录后次数靠服务端结算：每 10 秒拉一次（每分钟 +10，回满就不再拉） */
  setInterval(async () => {
    if (!loggedIn()) return;
    if (Number(S.quota || 0) >= MAXQ && document.hidden) return;
    try {
      const r = await api("/api/me");
      applyLevel(r.stats || {});
      if (r.claims != null) S.claims = Number(r.claims) | 0;
      renderStat();
    } catch (e) {}
  }, 10000);

  /* ---------- 启动 ---------- */
  $("#mute").classList.toggle("off", muted);
  $("#mute").textContent = muted ? "🔇" : "🔊";
  renderStat();
  renderDex();

  /* patch139b：榜单页只从 #board 进（顶栏不再挂榜单入口，别的页面也看不到排行） */
  function openHash() {
    const h = (location.hash || "").replace("#", "");
    if (h === "board" || h === "market" || h === "dex") switchView(h);
  }
  window.addEventListener("hashchange", openHash);
  openHash();
})();
