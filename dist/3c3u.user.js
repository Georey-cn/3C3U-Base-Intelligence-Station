// ==UserScript==
// @name         3C3U情报站
// @name:en      3C3U Intelligence Station
// @namespace    io.github.georey-cn.3c3u
// @version      0.8.25
// @description  任何网页都能挂上右下角深色面板：3c3u.info 服务器聊天实时筛坐标/基地/物资；在 3C3U 频道页时再加上频道新帖那一路。要存档可导出 PDF / ZIP / 文件夹 / Word / TXT
// @description:en Panel on any page: live-screens the 3C3U server chat for coordinates/intel, plus the QQ channel feed when you're on the channel page. Export PDF / ZIP / folder / Word / TXT.
// @author       georey-cn
// @match        *://*/*
// @exclude      *://accounts.google.com/*
// @exclude      *://login.microsoftonline.com/*
// @updateURL    https://georey-cn.github.io/3C3U-Intelligence-Station/dist/3c3u.user.js
// @downloadURL  https://georey-cn.github.io/3C3U-Intelligence-Station/dist/3c3u.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      qq.com
// @connect      qpic.cn
// @connect      gtimg.com
// @connect      myqcloud.com
// @connect      *
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
  'use strict';
  if (window.top !== window.self) return;

  // 版本号：build.py 构建时会用 build.py 顶部的 VERSION 覆盖这一行，保持单一来源
  const VER = '0.8.25';
  // 检查更新时要比对的线上脚本地址，build.py 会换成与书签一致的那几个源
  const UPD_URLS = ['https://georey-cn.github.io/3C3U-Intelligence-Station/dist/3c3u.user.js','https://fastly.jsdelivr.net/gh/georey-cn/3C3U-Intelligence-Station@latest/dist/3c3u.user.js','https://gcore.jsdelivr.net/gh/georey-cn/3C3U-Intelligence-Station@latest/dist/3c3u.user.js'];

  // 只在 ?i3cdebug=1 时暴露内部接口，避免污染页面 window
  const DEBUG = /[?&]i3cdebug=1/.test(location.search);

  /* ============================ 配置 ============================ */

  const CFG = {
    guild: '671949794047867454',
    home: 'https://pd.qq.com/g/Minecraft3c3u',   // 频道首页，用来拼单帖链接
    // 权重越高越像"坐标情报"；要加词只改这里，重新 build 就生效
    keywords: {
      坐标: 5, 基地: 4, 自取: 4,
      存货: 3, 仓库: 3, 古城: 3, 附魔金: 3, 下界合金: 3, 刷怪笼: 3, 曝光: 3,
      物资: 2, 钻石: 2, 合金: 2, 要塞: 2, 沉船: 2, 废墟: 2, 末地城: 2, 哨塔: 2,
      空岛: 2, 海底神殿: 2, 林地府邸: 2, 废弃矿井: 2, 刷铁机: 2, 刷金: 2, 刷沙: 2,
      农场: 2, 交易站: 2, 村民: 2, 挖到: 2, 掏到: 2, 发现: 2, 史莱姆: 2,
      箱子: 2, 战利品: 2,
      凋零: 1, 末地: 1, 地狱: 1, 基岩: 1
    },
    negative: ['多少钱', '怎么', '为什么', '求助', '吗', '?', '？', '嘻嘻', 'hhh', '无人', '死了吗', '打卡', '在吗', '有人'],
    drop: ['收一个', '收个', '求购', '出个', '出一盒'],
    threshold: 5,      // 候选分数线（帖子）
    chatThreshold: 4,  // 聊天更短更口语，线放低一点（"古城"这种单词 3 分不放过）
    maxPosts: 20,      // 一个包里最多几条
    maxImgs: 4,        // 每条最多带几张图
    maxPages: 80,      // 一次最多往下翻几页，防死循环
    video: {
      frames: 3,       // 每条视频抽几帧
      maxMB: 20,       // 单条视频下载上限，超了只留链接
      maxH: 460        // 抽出来的帧最长边（PDF 里够看就行）
    },
    live: {
      pollSec: 90      // 频道新帖多久查一次（没有推送接口，只能轮询最新一页）
    }
  };

  // 偏好存储：油猴走 GM_*，书签走 localStorage，都存 JSON 字符串
  const STORE = {
    get(k, d) {
      try {
        const v = (typeof GM_getValue === 'function') ? GM_getValue(k, '') : localStorage.getItem(k);
        return v ? JSON.parse(v) : d;
      } catch (e) { return d; }
    },
    set(k, v) {
      try {
        const s = JSON.stringify(v);
        if (typeof GM_setValue === 'function') GM_setValue(k, s);
        else localStorage.setItem(k, s);
      } catch (e) {}
    }
  };

  const PREF_KEY = 'i3c_pref_v1';
  const pref = () => STORE.get(PREF_KEY, {});
  const setPref = (patch) => STORE.set(PREF_KEY, Object.assign(pref(), patch));

  // 视频抽帧只有油猴版能保证：GM 取字节绕开跨域，blob 同源不污染 canvas
  const HAS_GM = typeof GM_xmlhttpRequest === 'function';

  // 频道情报只能在本频道页取到（要借页面自己算的鉴权头）。
  // 其它网页上照样挂面板，但只跑 3c3u.info 那一路。
  const CHAN_URL = 'https://pd.qq.com/g/Minecraft3c3u';
  const ON_CHAN = (() => {
    try {
      return location.hostname === 'pd.qq.com' && /^\/g\/minecraft3c3u/i.test(location.pathname);
    } catch (e) { return false; }
  })();

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* ====================== 从页面里拿帖子 ====================== */
  /*
    频道的帖子接口要一枚页面现算的鉴权头，自己算不出来，脚本注入又比页面晚，
    抓不到页面自己那次请求。所以换个思路：不直接调接口，而是「推页面自己去翻」——
    往下滚一点，页面就会自己拉下一页（带着它自己的鉴权），
    拉回来的东西全在 Pinia 的 mainFeedsStore.items 里，我们读它就行。
  */

  const unwrap = (v) => (v && typeof v === "object" && ("_rawValue" in v || "_value" in v))
    ? (v._rawValue || v._value) : v;

  // 帖子长什么样：有创建时间，还带发帖人/板块/id 中的任意一个
  const looksFeed = (x) => !!x && typeof x === "object" &&
    x.createTime !== undefined && (x.poster || x.channelInfo || x.id);

  function piniaRoot() {
    try {
      const el = document.querySelector("#__nuxt") || document.querySelector("#app") || document.body;
      const app = el && el.__vue_app__;
      const pin = app && app.config && app.config.globalProperties
        && app.config.globalProperties.$pinia;
      return pin && pin.state ? pin.state.value : null;
    } catch (e) { return null; }
  }

  // 不再死认 mainFeedsStore：在整个 Pinia 里找「装着帖子数组」的那个 store
  function findFeedStore() {
    const root = piniaRoot();
    if (!root) return null;
    const cand = [];
    const consider = (st, name) => {
      const s = unwrap(st);
      if (!s || typeof s !== "object") return;
      const items = unwrap(s.items);
      if (!Array.isArray(items)) return;
      if (items.length && !looksFeed(unwrap(items[0]))) return;
      cand.push({ s, name: String(name || ""), n: items.length });
    };
    consider(root.mainFeedsStore, "mainFeedsStore");
    try {
      Object.keys(root).forEach((k) => {
        if (k === "mainFeedsStore") return;
        consider(root[k], k);
      });
    } catch (e) {}
    if (!cand.length) return null;
    cand.sort((x, y) => (y.n - x.n) || ((/feed/i.test(y.name) ? 1 : 0) - (/feed/i.test(x.name) ? 1 : 0)));
    return cand[0].s;
  }

  function piniaFeed() {
    try {
      const store = findFeedStore();
      if (!store) return null;
      const items = unwrap(store.items) || [];
      return {
        items: items,
        isFinish: !!(unwrap(store.isFinish) || unwrap(store.isFinish_)) || false,
        requesting: !!(unwrap(store.isRequesting) || unwrap(store.isLoading)) || false,
        name: ""
      };
    } catch (e) { return null; }
  }

  // 页面里所有能滚的东西，按「可滚距离」从大到小排，前几个都试试
  function scrollables() {
    const out = [];
    const take = (e) => {
      try {
        const st = getComputedStyle(e);
        if ((st.overflowY === "auto" || st.overflowY === "scroll") &&
            e.scrollHeight > e.clientHeight + 40) out.push(e);
      } catch (err) {}
    };
    try { document.querySelectorAll(".vue-recycle-scroller").forEach(take); } catch (e) {}
    try { document.querySelectorAll("div,main,section,ul").forEach(take); } catch (e) {}
    try {
      const se = document.scrollingElement || document.documentElement;
      if (se && se.scrollHeight > se.clientHeight + 40) out.push(se);
    } catch (e) {}
    out.sort((x, y) => (y.scrollHeight - y.clientHeight) - (x.scrollHeight - x.clientHeight));
    return out.filter((e, i) => out.indexOf(e) === i).slice(0, 4);
  }

  // 推页面往下翻一页：轻推一下、立刻把页面滚回去，然后只等数据，不再来回滚
  // 这样背景不会一直上下跳
  async function pullOlder(ms) {
    const st0 = piniaFeed();
    const n0 = st0 ? st0.items.length : 0;
    const cands = scrollables();
    const keep = cands.map((e) => e.scrollTop);
    const startY = window.scrollY;
    const deadline = Date.now() + (ms || 5000);
    let grew = false, tries = 0;

    const nudge = () => {
      cands.forEach((e) => {
        try { e.scrollTop = e.scrollHeight; } catch (err) {}
        try { e.dispatchEvent(new Event("scroll", { bubbles: true })); } catch (err) {}
        try {
          e.dispatchEvent(new WheelEvent("wheel", { deltaY: 2400, bubbles: true, cancelable: true }));
        } catch (err) {}
      });
      try { window.scrollTo(0, Math.max(0, document.body.scrollHeight)); } catch (err) {}
    };
    const back = () => {
      cands.forEach((e, i) => { try { e.scrollTop = keep[i]; } catch (err) {} });
      try { window.scrollTo(0, startY); } catch (err) {}
    };

    // 先推一次：留在底部等 700ms，够页面把请求发出去；一旦数据长出来立刻滚回去，
    // 这样既不会漏触发，背景也不会长时间停在底部
    nudge();
    tries++;
    const t1 = Date.now();
    let restored = false;
    while (Date.now() < deadline) {
      const st1 = piniaFeed();
      if (st1 && st1.items.length > n0) { grew = true; break; }
      if (st1 && st1.isFinish) break;
      if (!restored && Date.now() - t1 > 700) { back(); restored = true; }
      if (Date.now() - t1 > 2600 && Date.now() - t1 < 2900) { nudge(); tries++; }
      await sleep(200);
    }
    back();
    const st = piniaFeed();
    return {
      items: st ? st.items : [], grew: grew,
      fin: !!(st && st.isFinish),
      n: st ? st.items.length : -1, sc: cands.length, tries: tries
    };
  }

  // 找不到对应 store 时给个名字，便于自检
  function feedStoreName() {
    const root = piniaRoot();
    const t = findFeedStore();
    if (!root || !t) return "";
    try {
      const keys = Object.keys(root);
      for (let i = 0; i < keys.length; i++) if (unwrap(root[keys[i]]) === t) return keys[i];
    } catch (e) {}
    return "?";
  }

  // 点版本号就复制一份自检信息，方便对问题
  function selfReport() {
    const f = piniaFeed();
    const sc = scrollables().map((e) => ({
      cls: String(e.className || "").slice(0, 40),
      h: e.scrollHeight, vh: e.clientHeight
    }));
    let dbg = [];
    try { dbg = (JSON.parse(localStorage.getItem("i3c_dbg_v1") || "[]")).slice(-6); } catch (e) {}
    return {
      ver: VER, url: location.href,
      store: feedStoreName(),
      items: f ? f.items.length : -1, fin: f ? f.isFinish : null, req: f ? f.requesting : null,
      scrollers: sc, chan: chan.length, end: chanEnd, page: chanPageN,
      live: liveOn, dbg: dbg
    };
  }

  function bootstrap(log) {
    const st = piniaFeed();
    if (st && st.items && st.items.length) {
      chanAddFeeds(st.items);
      return true;
    }
    if (log) log("页面还没把帖子渲染出来，等一下再试");
    return false;
  }

  /* ============================ 打分 ============================ */

  const NUM_RX = /-?\d{1,7}(?:\.\d{1,4})?/g;
  const GAP_RX = /^[\s，,、;；:：/]+$/;              // 空格 / 逗号 / 冒号 这类分隔
  const LABEL_RX = /^\s*[xzXZ]\s*[=＝]?\s*$/;         // x= -88 z= 1200 这种带标签的写法
  const sep = (s) => GAP_RX.test(s) || LABEL_RX.test(s);
  const numStr = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100));
  // 日期/时刻/版本号别当成坐标：2026/12/25、12-25 17:03、1.20.4 都不该命中
  const looksDate = (a, b) => {
    const y = (v) => Number.isInteger(v) && Math.abs(v) >= 1900 && Math.abs(v) <= 2100;
    const small = (v) => Number.isInteger(v) && Math.abs(v) <= 31;
    return (y(a) && small(b)) || (y(b) && small(a)) || (small(a) && small(b));
  };

  function findCoords(text) {
    const toks = [];
    let m;
    NUM_RX.lastIndex = 0;
    while ((m = NUM_RX.exec(text))) {
      const v = parseFloat(m[0]);
      if (isFinite(v)) toks.push({ v, i: m.index, n: m[0].length });
    }
    const out = [];
    const push = (a, b) => {
      if (Math.abs(a) > 30000000 || Math.abs(b) > 30000000) return;
      if (looksDate(a, b)) return;
      out.push([a, b]);
    };
    for (let k = 0; k < toks.length - 1; k++) {
      const a = toks[k], b = toks[k + 1];
      if (!sep(text.slice(a.i + a.n, b.i))) continue;
      if (k + 2 < toks.length) {                       // x y z：取 x 和 z
        const c = toks[k + 2];
        if (sep(text.slice(b.i + b.n, c.i))) {
          push(a.v, c.v);
          k += 2;
          continue;
        }
      }
      push(a.v, b.v);
    }
    return out;
  }

  /* ======================= 关键词库（可编辑、可导入） ======================= */

  // 默认白名单：把内置权重原样写出来，用户一打开就知道每个词值几分
  const KW_W_DEF = (() => {
    const g = {};
    for (const w in CFG.keywords) (g[CFG.keywords[w]] = g[CFG.keywords[w]] || []).push(w + '=' + CFG.keywords[w]);
    return Object.keys(g).map(Number).sort((a, b) => b - a)
      .map((v) => '# ' + v + ' 分\n' + g[v].join(' ')).join('\n');
  })();
  const KW_B_DEF = '# 词条一经出现即排除整条\n' + CFG.drop.join('、');

  // 两套独立的词表：c = 频道帖子，h = 聊天；存储键各自独立
  const KW_KEY = {
    c: { w: 'kw1W', b: 'kw1B' },   // 兼容旧版：只有 kwW/kwB 时，视为频道词表
    h: { w: 'kw2W', b: 'kw2B' }
  };

  const kwText = (key, def) => {
    const p = pref();
    let v = p[key];
    if (!(typeof v === 'string' && v.trim()) && key === 'kw1W' && typeof p.kwW === 'string') v = p.kwW;
    if (!(typeof v === 'string' && v.trim()) && key === 'kw1B' && typeof p.kwB === 'string') v = p.kwB;
    return (typeof v === 'string' && v.trim()) ? v : def;
  };
  const kwRaw = (scope, which) => {
    const k = KW_KEY[scope === 'h' ? 'h' : 'c'][which === 'b' ? 'b' : 'w'];
    return kwText(k, which === 'b' ? KW_B_DEF : KW_W_DEF);
  };

  // 解析：每行一条，# 注释、空行忽略；逗号/顿号/分号/空格分隔；词后可用 =数字 指定权重
  const parseKW = (txt) => {
    const out = [];
    String(txt || '').split(/\r?\n/).forEach((line) => {
      const t = line.trim();
      if (!t || t.charAt(0) === '#') return;
      t.split(/[\s,，、;；]+/).forEach((tok) => {
        if (!tok) return;
        let w = tok, s = 5;
        const i = tok.indexOf('=');
        if (i > 0) {
          const n = parseFloat(tok.slice(i + 1));
          if (!isNaN(n)) { w = tok.slice(0, i); s = n; }
        }
        w = w.trim();
        if (w) out.push({ w, s });
      });
    });
    return out;
  };

  const KWC = { c: null, h: null };    // 解析结果缓存，对应词表一改就清掉
  const kwGet = (scope) => {
    const s = scope === 'h' ? 'h' : 'c';
    if (KWC[s]) return KWC[s];
    KWC[s] = {
      white: parseKW(kwRaw(s, 'w')),
      black: parseKW(kwRaw(s, 'b')).map((x) => x.w)
    };
    return KWC[s];
  };
  const kwReset = (scope) => {
    if (scope === 'c' || scope === 'h') KWC[scope] = null;
    else { KWC.c = null; KWC.h = null; }
  };

  function scoreText(text, scope) {
    if (!text) return -99;
    const kw = kwGet(scope);
    for (const w of kw.black) if (text.indexOf(w) >= 0) return -99;
    let s = 0;
    for (const it of kw.white) if (text.indexOf(it.w) >= 0) s += it.s;
    if (findCoords(text).length) s += 6;
    // 已经命中白名单的，说明是你要的词，别再拿负向词/过短去抵消它
    if (!(s > 0)) {
      for (const w of CFG.negative) if (text.indexOf(w) >= 0) s -= 2;
      if (text.replace(/\s/g, '').length < 6) s -= 3;
    }
    return s;
  }

  /* ======================= 帖子字段整理 ======================= */

  function feedText(f) {
    const raw = [];
    ['title', 'contents'].forEach((box) => {
      const cs = (f[box] || {}).contents || [];
      cs.forEach((c) => {
        const t = (c.text_content || {}).text;
        if (t && t.trim()) raw.push(t.trim());
      });
    });
    const norm = raw.map((x) => x.replace(/\s+/g, ''));
    const keep = [];
    const seen = new Set();
    for (let i = 0; i < raw.length; i++) {
      let isSub = false;
      for (let j = 0; j < norm.length; j++) {
        if (i !== j && norm[j] && norm[i] !== norm[j] && norm[j].indexOf(norm[i]) >= 0) { isSub = true; break; }
      }
      if (isSub || seen.has(norm[i])) continue;
      seen.add(norm[i]);
      keep.push(raw[i]);
    }
    return keep.join(' ').trim();
  }

  // 一张图可能有多个变体（picUrl + vecImageUrl[]），大小不同、有的能跨域取有的不能。
  // 返回"候选列表"，取的时候按大小挑，别只认一个。
  function feedImgCands(f) {
    const out = [];
    (f.images || []).forEach((im) => {
      const c = [];
      if (im.picUrl) c.push(im.picUrl);
      (im.vecImageUrl || []).forEach((v) => {
        if (v && v.url && c.indexOf(v.url) < 0) c.push(v.url);
      });
      if (c.length) out.push(c);
    });
    return out;
  }

  function feedVids(f) {
    const out = [];
    (f.videos || []).forEach((v) => {
      const u = v.playUrl || v.url || v.videoUrl || '';
      if (u) out.push(u);
    });
    return out;
  }

  /* ========================= 抓列表 ========================= */

  // 一路推页面往旧翻，翻到早于 fromTs 就停（导出用）
  async function grabAll(fromTs, log) {
    const seen = new Set();
    const rows = [];
    const take = (items) => {
      let oldest = Infinity;
      items.forEach((f) => {
        const ts = +(f.createTime || 0);
        if (!ts) return;
        oldest = Math.min(oldest, ts);
        const id = String(f.id || ts);
        if (seen.has(id)) return;
        seen.add(id);
        const text = feedText(f);
        rows.push({
          id,
          board: ((f.channelInfo || {}).name) || "",
          ts,
          date: new Date(ts * 1000),
          author: (f.poster || {}).nick || "匿名",
          text,
          score: scoreText(text),
          coords: findCoords(text),
          images: feedImgCands(f),
          videos: feedVids(f),
          url: ""
        });
      });
      return oldest;
    };

    let oldest = take((piniaFeed() || {}).items || []);
    log("页面当前 " + rows.length + " 条");
    for (let page = 0; page < CFG.maxPages; page++) {
      if (oldest * 1000 < fromTs) break;
      const r = await pullOlder();
      take(r.items);
      log("往下翻第 " + (page + 1) + " 次：累计 " + rows.length + " 条" +
        (isFinite(oldest) ? " · 最早 " + fmt(new Date(oldest * 1000)) : ""));
      if (r.fin || !r.grew) break;
      oldest = Math.min(oldest, take(r.items));
    }
    return rows.sort((a, b) => a.ts - b.ts);
  }

  /* ========================== 图片处理 ========================== */

  function gmGet(url, timeout) {
    const ms = timeout || 15000;
    const run = new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method: 'GET', url, responseType: 'blob', timeout: ms,
          onload: (r) => (r.status >= 200 && r.status < 300 ? resolve(r.response) : reject(new Error('HTTP ' + r.status))),
          onerror: () => reject(new Error('网络错误')),
          ontimeout: () => reject(new Error('超时'))
        });
      } else {
        fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject(new Error('HTTP ' + r.status)))).then(resolve, reject);
      }
    });
    // 兜底：万一管理器没回 ontimeout，也不能把整轮卡死
    return Promise.race([run, sleep(ms + 4000).then(() => { throw new Error('超时'); })]);
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('读取失败'));
      fr.readAsDataURL(blob);
    });
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('图片解码失败'));
      img.src = src;
    });
  }

  // 从候选变体里挑一张：取到多张时比字节数，优先大的（截图的缩略图只有几 KB，不够看）
  async function shrink(cands) {
    const list = typeof cands === 'string' ? [cands] : (cands || []);
    let pick = null;
    for (const u of list.slice(0, 3)) {
      let blob = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try { blob = await gmGet(u); break; } catch (e) { await sleep(260); }
      }
      if (!blob || blob.size < 3000) continue;
      if (!pick || blob.size > pick.size) pick = blob;
      if (blob.size >= 40000) break;  // 够大就不用再试别的变体
    }
    if (!pick) throw new Error('取不到图');

    const dataUrl = await blobToDataUrl(pick);
    const img = await loadImage(dataUrl);
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    if (!w0 || !h0) throw new Error('尺寸异常');
    const k = Math.min(1, 1100 / w0);
    const w = Math.max(1, Math.round(w0 * k));
    const h = Math.max(1, Math.round(h0 * k));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return { dataUrl: c.toDataURL('image/jpeg', 0.82), w, h, el: img };
  }

  // 视频抽帧：整段拉成 blob（同源、不污染 canvas）→ seek 到 10%/50%/90% → 画到 canvas
  function seekTo(v, t) {
    return new Promise((resolve) => {
      let done = false;
      const fin = () => { if (!done) { done = true; v.removeEventListener('seeked', fin); resolve(); } };
      v.addEventListener('seeked', fin);
      try { v.currentTime = t; } catch (e) { fin(); }
      setTimeout(fin, 3000);
    });
  }

  async function grabFrames(url) {
    if (!HAS_GM) throw new Error('书签版不支持抽帧');
    const blob = await gmGet(url, 90000);
    if (blob.size > CFG.video.maxMB * 1048576) {
      throw new Error('视频 ' + (blob.size / 1048576).toFixed(1) + ' MB，超过 ' + CFG.video.maxMB + ' MB 上限');
    }
    const objUrl = URL.createObjectURL(blob);
    const v = document.createElement('video');
    v.muted = true;
    v.preload = 'auto';
    v.src = objUrl;
    try {
      await new Promise((res, rej) => {
        v.onloadeddata = res;
        v.onerror = () => rej(new Error('视频解码失败'));
        setTimeout(() => rej(new Error('视频加载超时')), 20000);
      });
      const dur = v.duration;
      if (!isFinite(dur) || dur <= 0) throw new Error('时长异常');
      const out = [];
      for (let i = 0; i < CFG.video.frames; i++) {
        const at = dur * (0.1 + 0.8 * (i / Math.max(1, CFG.video.frames - 1)));
        await seekTo(v, Math.min(at, Math.max(0, dur - 0.06)));
        const vw = v.videoWidth || 1, vh = v.videoHeight || 1;
        const k = Math.min(1, CFG.video.maxH / vh);
        const w = Math.max(1, Math.round(vw * k));
        const h = Math.max(1, Math.round(vh * k));
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(v, 0, 0, w, h);
        out.push({ dataUrl: c.toDataURL('image/jpeg', 0.8), w, h, at });
      }
      return out;
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }

  /* ========================= 排版引擎 ========================= */

  const PAGE = { W: 1240, H: 1754, M: 80, BOTTOM: 1660 };

  const FONT = '"Microsoft YaHei","PingFang SC","Hiragino Sans GB","Noto Sans CJK SC",sans-serif';

  class Doc {
    constructor() {
      this.pages = [];
      this.no = 0;
      this.newPage();
    }
    newPage() {
      const c = document.createElement('canvas');
      c.width = PAGE.W; c.height = PAGE.H;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, PAGE.W, PAGE.H);
      ctx.textBaseline = 'top';
      this.no += 1;
      this.pages.push({ c, ctx, y: PAGE.M });
      return this.pages[this.pages.length - 1];
    }
    get cur() { return this.pages[this.pages.length - 1]; }
    ensure(h) {
      if (this.cur.y + h > PAGE.BOTTOM) this.newPage();
    }
    wrap(text, maxW, font) {
      const ctx = this.cur.ctx;
      ctx.font = font;
      const lines = [];
      String(text).split('\n').forEach((para) => {
        let line = '';
        for (const ch of para) {
          if (ctx.measureText(line + ch).width > maxW && line) {
            lines.push(line);
            line = ch;
          } else {
            line += ch;
          }
        }
        lines.push(line);
      });
      return lines;
    }
    text(text, o) {
      o = o || {};
      const size = o.size || 26;
      const bold = o.bold ? 'bold ' : '';
      const font = bold + size + 'px ' + FONT;
      const lh = o.lh || Math.round(size * 1.55);
      const maxW = (o.maxW || (PAGE.W - PAGE.M * 2));
      const ctx = this.cur.ctx;
      const lines = this.wrap(text, maxW, font);
      lines.forEach((ln) => {
        this.ensure(lh);
        const c = this.cur.ctx;
        c.font = font;
        c.fillStyle = o.color || '#111111';
        c.fillText(ln, PAGE.M + (o.indent || 0), this.cur.y);
        this.cur.y += lh;
      });
      return this;
    }
    gap(h) { this.cur.y += (h == null ? 16 : h); return this; }
    hr() {
      this.ensure(24);
      const c = this.cur.ctx;
      c.strokeStyle = '#d8d8d8';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(PAGE.M, this.cur.y + 10);
      c.lineTo(PAGE.W - PAGE.M, this.cur.y + 10);
      c.stroke();
      this.cur.y += 30;
      return this;
    }
    async image(img, o) {
      o = o || {};
      const maxW = o.maxW || (PAGE.W - PAGE.M * 2);
      const maxH = o.maxH || 620;
      let k = Math.min(1, maxW / img.w, maxH / img.h);
      const w = Math.max(1, Math.round(img.w * k));
      const h = Math.max(1, Math.round(img.h * k));
      this.ensure(h + 16);
      const el = img.el || await loadImage(img.dataUrl);   // shrink 已经解码过一次，能复用就不再解
      const c = this.cur.ctx;
      c.drawImage(el, PAGE.M + (o.indent || 0), this.cur.y, w, h);
      c.strokeStyle = '#e2e2e2';
      c.lineWidth = 2;
      c.strokeRect(PAGE.M + (o.indent || 0), this.cur.y, w, h);
      this.cur.y += h + 16;
      return this;
    }
    finish(footer) {
      const n = this.pages.length;
      this.pages.forEach((p, i) => {
        const c = p.ctx;
        c.font = '20px ' + FONT;
        c.fillStyle = '#999999';
        c.textAlign = 'center';
        c.fillText(footer + '   ' + (i + 1) + ' / ' + n, PAGE.W / 2, PAGE.H - 56);
        c.textAlign = 'left';
      });
      return this;
    }
  }

  /* ========================== PDF 生成 ========================== */

  function jpegBytes(dataUrl) {
    const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const bin = atob(b64);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u;
  }

  function buildPdf(imgs) {
    // imgs: [{ u8, w, h }]  每页一张整页 JPEG
    const enc = new TextEncoder();
    const parts = [];
    let total = 0;
    const put = (x) => {
      const b = typeof x === 'string' ? enc.encode(x) : x;
      parts.push(b);
      total += b.length;
      return total;
    };
    const offs = {};
    const obj = (num, body) => {
      offs[num] = total;
      put(num + ' 0 obj\n');
      put(body);
      put('\nendobj\n');
    };

    const PW = 595.28, PH = 841.89;
    const n = imgs.length;
    const kids = [];
    for (let i = 0; i < n; i++) kids.push((3 + i * 3) + ' 0 R');

    put('%PDF-1.4\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [' + kids.join(' ') + '] /Count ' + n + ' >>');

    for (let i = 0; i < n; i++) {
      const pNum = 3 + i * 3, cNum = 4 + i * 3, iNum = 5 + i * 3;
      obj(pNum, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + PW + ' ' + PH +
        '] /Resources << /XObject << /Im0 ' + iNum + ' 0 R >> >> /Contents ' + cNum + ' 0 R >>');

      const stream = 'q\n' + PW + ' 0 0 ' + PH + ' 0 0 cm\n/Im0 Do\nQ\n';
      const sBytes = enc.encode(stream);
      offs[cNum] = total;
      put(cNum + ' 0 obj\n');
      put('<< /Length ' + sBytes.length + ' >>\nstream\n');
      put(sBytes);
      put('endstream\nendobj\n');

      const im = imgs[i];
      offs[iNum] = total;
      put(iNum + ' 0 obj\n');
      put('<< /Type /XObject /Subtype /Image /Width ' + im.w + ' /Height ' + im.h +
        ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + im.u8.length + ' >>\nstream\n');
      put(im.u8);
      put('\nendstream\nendobj\n');
    }

    const maxObj = 2 + n * 3;
    const xrefPos = total;
    put('xref\n0 ' + (maxObj + 1) + '\n');
    put('0000000000 65535 f \n');
    for (let k = 1; k <= maxObj; k++) {
      put(String(offs[k] || 0).padStart(10, '0') + ' 00000 n \n');
    }
    put('trailer\n<< /Size ' + (maxObj + 1) + ' /Root 1 0 R >>\nstartxref\n' + xrefPos + '\n%%EOF\n');

    return new Blob(parts, { type: 'application/pdf' });
  }

  /* ================== 源二：3c3u.info 服务器聊天（边看边记） ==================
     这个站只有一个 SSE 实时流 /api/events，没有历史接口。
     连上时服务器回放最近 100 条，之后推增量。
     所以做法是：面板开着时后台挂着流，把聊天写进本地库，慢慢攒。
     流里 type===3 才是玩家发言，type===0 是"谁死了/谁拿了成就"的系统播报，直接丢。 */

  const CHAT_KEY = 'i3c_chat_v1';
  const CHAT_MAX = 8000;          // 本地库上限，超了丢最旧的（约 1MB）
  let es = null;
  let chatDirty = false;
  let chatPending = [];
  let flushTimer = null;

  // 去掉 Minecraft 颜色码：§#RRGGBB 和 §a 这种
  function cleanMCText(s) {
    return String(s || '')
      .replace(/§#[0-9a-fA-F]{6}/g, '')
      .replace(/§[0-9a-fk-or]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function chatStore() {
    const db = STORE.get(CHAT_KEY, null);
    return db && db.rows ? db : { lastId: 0, rows: [] };
  }

  // 攒一批再写，避免每条消息都碰一次存储
  function chatFlush() {
    if (!chatDirty) return;
    const db = chatStore();
    if (chatPending.length) {
      chatPending.forEach((r) => { if (r[0] > db.lastId) db.lastId = r[0]; });
      db.rows = db.rows.concat(chatPending);
      chatPending = [];
    }
    if (db.rows.length > CHAT_MAX) db.rows = db.rows.slice(db.rows.length - CHAT_MAX);
    STORE.set(CHAT_KEY, db);
    chatDirty = false;
  }

  const seenMsg = new Set();   // 流上自己再去一层重（不入库时也要认得出重复）

  // 返回这一批里"新出现的聊天"：入库 + 实时提示都用这份
  function chatPush(items) {
    const db = chatStore();
    let lastId = db.lastId;
    chatPending.forEach((r) => { if (r[0] > lastId) lastId = r[0]; });
    const out = [];
    items.forEach((m) => {
      if (!m || m.type !== 3 || !m.name || !m.data) return;   // 只要玩家聊天
      const id = +m.id || 0;
      if (!id || seenMsg.has(id)) return;                      // 重连/多标签去重
      seenMsg.add(id);
      if (seenMsg.size > 6000) { seenMsg.clear(); seenMsg.add(id); }
      if (id <= lastId) return;
      const text = cleanMCText(m.data);
      if (!text) return;
      const row = [id, +m.time || 0, String(m.name), text];
      out.push(row);
      chatPending.push(row);
      chatDirty = true;
    });
    return out;
  }

  let esTick = null;
  let esRetry = null;

  function chatStart(onTick) {
    if (onTick) esTick = onTick;
    if (es) return;
    try {
      es = new EventSource('https://3c3u.info/api/events');
    } catch (e) { es = null; return; }
    es.onmessage = (ev) => {
      let d = null;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (!d) return;
      const rows = chatPush(Array.isArray(d) ? d : [d]);
      if (!rows.length) return;
      if (chatOn) liveFromChat(rows);        // 实时筛：命中就进面板
      if (esTick) esTick(rows.length);
    };
    es.onerror = () => {                       // 一般断线浏览器自己会重连
      if (es && es.readyState === 2) {         // 彻底关了：30 秒后自己再来
        try { es.close(); } catch (e) {}
        es = null;
        if (!esRetry) {
          esRetry = setTimeout(() => {
            esRetry = null;
            if (chatOn) chatStart();
          }, 30000);
        }
      }
    };
    if (!flushTimer) flushTimer = setInterval(chatFlush, 25000);
  }

  function chatStop() {
    if (es) { try { es.close(); } catch (e) {} es = null; }
    if (esRetry) { clearTimeout(esRetry); esRetry = null; }
    if (flushTimer) { clearInterval(flushTimer); flushTimer = null; }
    chatFlush();
  }

  // 取区间内的聊天段：命中关键词的那条 + 前后各 3 条上下文 + 同玩家更早的发言
  function chatSegments(fromTs, toTs, log) {
    const db = chatStore();
    const list = db.rows.filter((r) => {
      const ms = r[1] * 1000;
      return ms >= fromTs && (toTs == null || ms <= toTs);
    });
    if (!list.length) return { total: 0, segs: [] };
    const rows = list.map((r, i) => ({
      i, id: r[0], ts: r[1], name: r[2], text: r[3], score: scoreText(r[3], 'h')
    }));
    const used = {};
    const segs = [];
    // 先处理分高的：高分段会把旁边弱命中吃进上下文，避免同一段对话重复占两页
    const hits = rows.filter((h) => h.score >= CFG.chatThreshold)
      .sort((a, b) => b.score - a.score || a.i - b.i);
    for (const h of hits) {
      if (used[h.i]) continue;
      if (segs.length >= 12) break;
      // 上下文只取同一段对话：隔了 10 分钟以上的就不算上下文了
      const ctx = [];
      const GAP = 600;
      let k = h.i;
      used[k] = 1;
      ctx.push(rows[k]);
      for (let n = 1; n <= 3; n++) {                 // 往前
        const p = h.i - n;
        if (p < 0 || used[p] || rows[p + 1].ts - rows[p].ts > GAP) break;
        used[p] = 1;
        ctx.unshift(rows[p]);
      }
      for (let n = 1; n <= 3; n++) {                 // 往后
        const q = h.i + n;
        if (q >= rows.length || used[q] || rows[q].ts - rows[q - 1].ts > GAP) break;
        used[q] = 1;
        ctx.push(rows[q]);
      }
      const hist = rows.filter((x) => x.name === h.name && x.i < h.i - 3).slice(-10);
      segs.push({ hit: h, ctx, hist, coords: findCoords(h.text) });
    }
    segs.sort((a, b) => a.hit.ts - b.hit.ts);     // 成稿还是按对话时间排
    if (log) log('聊天库 ' + list.length + ' 条 → 命中 ' + segs.length + ' 段');
    return { total: list.length, segs };
  }

  /* ====================== 实时情报流（主功能） ======================
     开着页面就在盯：频道新帖轮询、服务器聊天走 SSE，命中就丢进面板。
     看是人的事 —— PDF 只是把这个列表打包出去，属于附加动作。 */

  const LIVE_KEY = 'i3c_live_v1';
  const LIVE_MAX = 60;

  const live = [];                 // 聊天命中：{key,src:'chat',ts,name,text,score,coords}
  const SESS = 's' + Date.now().toString(36);   // 本次打开页面的会话标记：聊天面板只认这一轮
  let liveOn = false;              // 频道监听开关
  let chatOn = false;              // 聊天监听开关（和频道各管各的）
  let liveTimer = null;
  let liveUiChat = null;           // 有新聊天命中时通知面板
  let liveUnread = 0;

  // 聊天筛到的记录就留在面板里显示，另存一份在本地，关掉再开也还在
  const CHATLOG_KEY = 'i3c_chatlog_v1';
  const CHATKILL_KEY = 'i3c_chatkill_v1';
  const CHATLOG_MAX = 2000;
  function clogGet() {
    const d = STORE.get(CHATLOG_KEY, null);
    return Array.isArray(d) ? d : [];
  }
  function clogSet(a) {
    try { STORE.set(CHATLOG_KEY, a.length > CHATLOG_MAX ? a.slice(-CHATLOG_MAX) : a); } catch (e) {}
  }

  // 手动删掉的单条聊天：记进黑名单，之后再收到同一条也不收
  const chatKill = new Set();
  function chatKillBoot() {
    const k = STORE.get(CHATKILL_KEY, null);
    if (Array.isArray(k)) k.forEach((x) => { if (x) chatKill.add(String(x)); });
  }
  function chatKillSave() {
    const a = Array.from(chatKill);
    try { STORE.set(CHATKILL_KEY, a.length > 1500 ? a.slice(-1500) : a); } catch (e) {}
  }
  function chatDel(k) {
    if (!k) return;
    chatKill.add(k);
    chatKillSave();
    clogSet(clogGet().filter((r) => r.k !== k));
    for (let i = live.length - 1; i >= 0; i--) if (live[i].key === k) live.splice(i, 1);
    liveSave();
  }

  function clogAdd(item) {
    if (!item || !item.key || chatKill.has(item.key)) return;
    const a = clogGet();
    if (a.length && a[a.length - 1].k === item.key) return;
    a.push({ k: item.key, ts: item.ts, name: item.name, text: item.text,
             score: item.score, coords: item.coords || [] });
    clogSet(a);
  }

  function liveBoot() {
    const d = STORE.get(LIVE_KEY, null);
    if (Array.isArray(d)) {
      d.forEach((x) => { if (x && x.key && x.src === 'chat') live.push(x); });
      if (live.length > LIVE_MAX) live.splice(0, live.length - LIVE_MAX);
    }
  }

  function liveSave() {
    try { STORE.set(LIVE_KEY, live.slice(-LIVE_MAX)); } catch (e) {}
  }

  function livePush(item) {
    if (chatKill.has(item.key)) return false;
    if (live.some((x) => x.key === item.key)) return false;
    live.push(item);
    if (live.length > LIVE_MAX) live.splice(0, live.length - LIVE_MAX);
    liveSave();
    if (liveUiChat) liveUiChat(item);
    return true;
  }

  // 带坐标、或者过线的才算情报；其余当闲聊丢掉
  function liveJudge(text, isChat) {
    const coords = findCoords(text);
    const score = scoreText(text, isChat ? 'h' : 'c');
    const line = isChat ? CFG.chatThreshold : CFG.threshold;
    if (score <= -90) return null;                    // 黑名单：整条排除，带坐标也不例外
    if (!coords.length && score < line) return null;
    return { coords, score };
  }

  function liveFromChat(rows) {
    rows.forEach((r) => {
      const judge = liveJudge(r[3], true);
      if (!judge) return;
      const it = {
        key: 'c' + r[0], src: 'chat', ts: r[1] * 1000, name: r[2],
        text: r[3], score: judge.score, coords: judge.coords, url: '', sess: SESS
      };
      if (livePush(it)) clogAdd(it);      // 进过面板的才留历史
    });
  }

  // 频道没有推送接口，隔一会儿把页面当前的帖子列表重读一遍，比对见过的 id
  function pollBoards() {
    const st = piniaFeed();
    if (!st || !st.items.length) return 0;
    const n0 = chanAddFeeds(st.items);
    dbgPush({ t: Date.now(), k: "poll", n: st.items.length, add: n0, fin: st.isFinish });
    if (n0 && chanUi) chanUi(n0);
    return n0;
  }

  // 聊天流：只看 chatOn，不再跟频道监听绑在一起
  function syncStream() {
    if (chatOn) chatStart(); else chatStop();
  }

  function chatGo() {
    if (chatOn) return;
    chatOn = true;
    setPref({ chat: true });
    syncStream();
    if (liveUiState) liveUiState(0);
  }

  function chatHalt() {
    if (!chatOn) return;
    chatOn = false;
    setPref({ chat: false });
    syncStream();
    if (liveUiState) liveUiState(0);
  }

  async function liveKick() {
    const n = await pollBoards();
    if (liveUiState) liveUiState(n);
  }

  function liveStart() {
    if (liveOn) return;
    liveOn = true;
    setPref({ live: true });
    // 等页面自己先把首屏请求发出来（多半就能捡到钥匙），6 秒后再补一次
    setTimeout(() => { if (liveOn) liveKick(); }, 6000);
    if (liveTimer) clearInterval(liveTimer);
    liveTimer = setInterval(() => { if (liveOn) liveKick(); }, (CFG.live.pollSec || 90) * 1000);
    if (liveUiState) liveUiState(0);
  }

  function liveStop() {
    liveOn = false;
    setPref({ live: false });
    if (liveTimer) { clearInterval(liveTimer); liveTimer = null; }
    if (liveUiState) liveUiState(0);
  }

  let liveUiState = null;

  /* ========================== 主流程 ========================== */

  const pad2 = (x) => String(x).padStart(2, '0');
  const dayStr = (ts) => {
    const d = new Date(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  };
  function todayStr(offsetDays) {
    const d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    return dayStr(d.getTime());
  }
  const dayStart = (s) => {
    const d = new Date(String(s) + 'T00:00:00');
    return isNaN(d.getTime()) ? null : d.getTime();
  };
  const dayEnd = (s) => {
    const d = new Date(String(s) + 'T23:59:59');
    return isNaN(d.getTime()) ? null : d.getTime();
  };

  // 时间区间：to 为 null 表示"截至现在"。
  // 只勾了聊天的话不需要时间，调用方直接给 {from: 0, to: null} 取全部记录。
  function rangeOf(mode) {
    const now = Date.now();
    if (mode === 'custom') {
      const pf = pref();
      let a = dayStart(pf.rangeFrom || todayStr(-6));
      let b = dayEnd(pf.rangeTo || todayStr(0));
      if (a == null) a = dayStart(todayStr(-6));
      if (b == null) b = dayEnd(todayStr(0));
      if (a > b) { const t = a; a = b; b = t; }
      return { from: a, to: Math.min(b, now) };
    }
    if (mode === 'today') return { from: dayStart(todayStr(0)), to: null };  // 今天 = 当日 0 点到现在
    return { from: now - 3 * 86400000, to: null };                           // 近三天 = 近 72 小时
  }

  function modeName(mode, rng) {
    if (mode === 'custom' && rng) return dayStr(rng.from) + ' 至 ' + dayStr(rng.to);
    return mode === 'today' ? '今天' : '近三天';
  }

  function fmt(d) {
    const p = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) +
      ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  function stamp() {
    const d = new Date();
    const p = (x) => String(x).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes());
  }

  async function render(res, log) {
    const doc = new Doc();

    // ---- 封面 / 说明 ----
    doc.text('3C3U情报站', { size: 56, bold: true });
    doc.gap(6);
    doc.text('3C3U Intelligence Station', { size: 24, color: '#8a8a8a' });
    doc.gap(26);
    const head = !res.sources.qq ? '服务器聊天'
      : (res.mode === 'custom' ? modeName('custom', res.rng) : modeName(res.mode));
    doc.text('情报包 · ' + head, { size: 36, bold: true, color: '#1a4d8f' });
    doc.gap(10);
    doc.text('生成时间：' + fmt(new Date()), { size: 24, color: '#555555' });
    const customChat = !!(res.chat && res.chat.scope === 'custom');
    if (!res.sources.qq) {
      doc.text(customChat
        ? '聊天范围：' + fmt(new Date(res.chat.from)) + ' 至 ' + fmt(new Date(res.chat.to || Date.now()))
        : '时间范围：本地聊天库全部记录（聊天不按时间筛）', { size: 24, color: '#555555' });
    } else if (res.rng.to) {
      doc.text('时间范围：' + fmt(new Date(res.rng.from)) + ' 至 ' + fmt(new Date(res.rng.to)),
        { size: 24, color: '#555555' });
    } else {
      doc.text('时间范围：' + fmt(new Date(res.rng.from)) + ' 起，截至生成时刻', { size: 24, color: '#555555' });
    }
    if (customChat && res.sources.qq) {
      doc.text('聊天范围：' + fmt(new Date(res.chat.from)) + ' 至 ' + fmt(new Date(res.chat.to || Date.now())),
        { size: 24, color: '#555555' });
    }
    const srcLine = [
      res.sources.qq ? 'QQ 频道帖子' : '',
      res.sources.info
        ? (customChat ? '服务器聊天（自定义时间段，3c3u.info）' : '服务器聊天（本地记录，3c3u.info）')
        : ''
    ].filter(Boolean).join(' + ');
    doc.text('信息源：' + srcLine, { size: 24, color: '#555555' });
    if (res.sources.qq) {
      doc.text('抓取范围：频道全部可见帖子（按分数挑选）', { size: 24, color: '#555555' });
    }
    doc.gap(8);
    const statLine = [];
    if (res.sources.qq) {
      statLine.push('帖子 ' + res.stat.inRange + ' 条 → 候选 ' + res.stat.cand + ' → 收录 ' + res.posts.length);
    }
    if (res.sources.info) {
      statLine.push('聊天 ' + res.chat.total + ' 条 → 命中 ' + res.chat.segs.length + ' 段');
    }
    doc.text(statLine.join('；'), { size: 26, bold: true });
    doc.gap(24);

    doc.text('如何使用该 PDF', { size: 32, bold: true });
    doc.gap(6);
    [
      '1. 整份丢给任意 AI 对话，让它先看截图里的坐标，再看正文。',
      '2. 要求它按「值不值得跑一趟」排序，并说明理由（物资量、是否已被人掏过、距离）。',
      '3. 截图里没露坐标的条目，让它标成「需人工确认」，别硬猜。'
    ].concat(res.sources.info ? [
      '4. 聊天部分按对话顺序给：▶ 是命中的那句，前后是上下文，最后是同一个人更早说过的话。'
    ] : []).forEach((t) => doc.text(t, { size: 24, lh: 42 }));
    doc.gap(20);

    doc.text('判定标准（本包如何筛选的）', { size: 32, bold: true });
    doc.gap(6);
    const kwLineOf = (scope) => {
      const g = {};
      kwGet(scope).white.forEach((it) => (g[it.s] = g[it.s] || []).push(it.w));
      return Object.keys(g).map(Number).sort((a, b) => b - a)
        .map((v) => '+' + v + ' ' + g[v].join('/')).join('，') || '（空）';
    };
    [
      '· 频道白名单加权：' + kwLineOf('c') + '。',
      '· 正文里出现成对数字（如 880000 960000）再 +6。',
      '· 负向词（' + CFG.negative.slice(0, 6).join('/') + '…）每个 −2；正文不足 6 字 −3。',
      '· 频道黑名单「' + kwGet('c').black.slice(0, 3).join('/') + '」这类词一经出现，整条直接剔除。',
      '· 过线分数：帖子 ' + CFG.threshold + ' 分，一个包最多 ' + CFG.maxPosts + ' 条。'
    ].concat(res.sources.info ? [
      '· 聊天用单独一套词表（白名单：' + kwLineOf('h') + '；黑名单：' + kwGet('h').black.slice(0, 3).join('/') + '）。',
      '· 聊天按 ' + CFG.chatThreshold + ' 分过线（聊天口语化，线放低），每段带前后各 3 条上下文，并附同玩家更早的发言。'
    ] : []).forEach((t) => doc.text(t, { size: 23, lh: 40 }));
    doc.gap(20);

    doc.text('坐标坑（给 AI 的提醒）', { size: 32, bold: true });
    doc.gap(6);
    [
      '· 截图里通常只露 X / Z 两个数，Y 轴看不到，别当成缺数据。',
      '· 坐标可能是负数，负号容易在截图里被截掉或看成破折号。',
      '· 下界坐标要乘 8 才是主世界对应位置。',
      '· 帖子里写「自取」不代表物资还在，可能早被人掏空。'
    ].forEach((t) => doc.text(t, { size: 23, lh: 40 }));

    // ---- 正文：QQ 频道帖子 ----
    if (res.sources.qq) {
      doc.hr();
      doc.text('一、QQ 频道帖子', { size: 34, bold: true, color: '#1a4d8f' });
      doc.gap(6);
    }    if (res.sources.qq && !res.posts.length) {
      doc.text('本次区间内没有过线的帖子。', { size: 30, bold: true, color: '#a33' });
      doc.gap(8);
      doc.text('要么这几天频道确实没人发坐标，要么分数卡得太紧——可以把分数线调低后重跑。',
        { size: 24, color: '#555555' });
    }

    for (let i = 0; i < res.posts.length; i++) {
      const p = res.posts[i];
      doc.hr();
      doc.ensure(120);
      doc.text('#' + (i + 1) + '  ' + p.author, { size: 34, bold: true });
      doc.gap(2);
      doc.text(fmt(p.date) + '   ·   ' + p.board + '   ·   评分 ' + p.score +
        (p.coords.length ? '   ·   坐标 ' + p.coords.map((c) => numStr(c[0]) + ', ' + numStr(c[1])).join(' / ') : ''),
        { size: 22, color: '#1a4d8f' });
      doc.gap(10);
      // 长文会吃掉整页，而且模型也读不完；截 800 字，标出原长度
      const body = p.text || '';
      doc.text(body.length > 800
        ? body.slice(0, 800) + '……（略，原帖 ' + body.length + ' 字）'
        : (body || '（无正文）'), { size: 25, lh: 42 });
      doc.gap(4);
      doc.text('原帖：' + p.url, { size: 20, color: '#5b7ea8' });
      doc.gap(8);
      if (p.images && p.images.length) {
        const shots = [];
        let bad = 0;
        for (const c of p.images.slice(0, CFG.maxImgs)) {
          try { shots.push(await shrink(c)); } catch (e) { bad += 1; }
        }
        log('#' + (i + 1) + ' 截图 ' + shots.length + '/' + Math.min(p.images.length, CFG.maxImgs) +
          (bad ? '（' + bad + ' 张失败）' : ''));
        for (const s of shots) {
          await doc.image(s, { maxH: 620 });
          // 图后面标一句归属，避免图被挤到下一页时看起来像下一条的
          doc.text('（#' + (i + 1) + ' ' + p.author + ' 的截图）', { size: 18, color: '#9a9a9a', lh: 28 });
        }
        if (!shots.length) doc.text('（截图抓取失败，请点开原帖看）', { size: 21, color: '#a33' });
      }
      if (p.videos && p.videos.length) {
        const vurl = p.videos[0];
        if (pref().frames && HAS_GM) {
          try {
            log('#' + (i + 1) + ' 抽视频帧…');
            const fr = await grabFrames(vurl);
            for (const f of fr) await doc.image(f, { maxH: 400 });
            doc.text('（#' + (i + 1) + ' ' + p.author + ' 的视频，抽 ' + fr.length + ' 帧）',
              { size: 18, color: '#9a9a9a', lh: 28 });
          } catch (e) {
            doc.text('（视频抽帧失败：' + (e && e.message ? e.message : e) + '，请点原帖看）',
              { size: 21, color: '#a33' });
          }
        } else {
          doc.text('（本条含视频，未勾选抽帧，需人工查看）', { size: 21, color: '#a33' });
        }
        doc.text('视频：' + vurl, { size: 20, color: '#5b7ea8' });
      }
      doc.gap(18);
    }

    // ---- 正文：服务器聊天命中段 ----
    if (res.sources.info) {
      const hm = (ts) => {
        const d = new Date(ts * 1000);
        const q = (x) => String(x).padStart(2, '0');
        return q(d.getHours()) + ':' + q(d.getMinutes());
      };
      doc.hr();
      doc.text((res.sources.qq ? '二' : '一') + '、服务器聊天命中', { size: 34, bold: true, color: '#1a4d8f' });
      doc.gap(6);
      if (!res.chat.total) {
        doc.text('本地还没有这段区间的聊天记录。',
          { size: 26, bold: true, color: '#a33' });
        doc.gap(6);
        doc.text('聊天库是「边看边记」攒出来的：勾着「服务器聊天」并开着频道页面才会往里记，第一次用是空的。',
          { size: 23, color: '#555555', lh: 40 });
      } else if (!res.chat.segs.length) {
        doc.text('这段区间记到 ' + res.chat.total + ' 条聊天，没有命中关键词的。', { size: 26, bold: true });
      }

      for (let i = 0; i < res.chat.segs.length; i++) {
        const s = res.chat.segs[i];
        doc.hr();
        doc.ensure(150);
        doc.text('聊#' + (i + 1) + '  ' + s.hit.name, { size: 30, bold: true });
        doc.gap(2);
        doc.text(fmt(new Date(s.hit.ts * 1000)) + '   ·   评分 ' + s.hit.score +
          (s.coords.length ? '   ·   坐标 ' + s.coords.map((c) => numStr(c[0]) + ', ' + numStr(c[1])).join(' / ') : ''),
          { size: 22, color: '#1a4d8f' });
        doc.gap(8);
        doc.text('对话上下文（▶ 是命中的那句）', { size: 24, bold: true });
        doc.gap(4);
        s.ctx.forEach((c) => {
          const hit = c.i === s.hit.i;
          doc.text((hit ? '▶ ' : '　 ') + hm(c.ts) + '  ' + c.name + '：' + c.text,
            { size: hit ? 24 : 22, lh: hit ? 40 : 36, color: hit ? '#111111' : '#666666' });
        });
        if (s.hist.length) {
          doc.gap(8);
          doc.text('同玩家更早的发言（' + s.hit.name + '，' + s.hist.length + ' 条）', { size: 24, bold: true });
          doc.gap(4);
          s.hist.forEach((c) => {
            doc.text('　 ' + hm(c.ts) + '  ' + c.text, { size: 21, lh: 34, color: '#777777' });
          });
        }
        doc.gap(16);
      }
    }

    doc.finish('3C3U情报站');

    log('拼 PDF…');
    const imgs = doc.pages.map((p) => {
      const url = p.c.toDataURL('image/jpeg', 0.8);
      return { u8: jpegBytes(url), w: p.c.width, h: p.c.height };
    });
    return buildPdf(imgs);
  }

  function save(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  /* ============================ UI ============================ */

  /* ===================== 频道实时列表（可往上翻历史） ===================== */

  const CHAN_KEY = 'i3c_chan_v1';
  const KILL_KEY = 'i3c_kill_v1';    // 手动删掉的单条：记在这里，以后再翻到也不收
  const CHAN_MAX = 400;
  const chan = [];
  const chanSeen = new Set();
  const chanKill = new Set();
  let chanPageN = 0;                // 页面已加载到第几条（状态行用，不是去重集合）
  let chanEnd = false;
  let chanLoading = false;
  let chanBusyAt = 0;               // 最近一次真正在翻的时刻，给卡死看门狗用
  let chanUi = null;               // 有新帖时通知面板
  let chanTick = null;             // 翻页途中的轻量重绘（节流后调用）

  function chanBoot() {
    const d = STORE.get(CHAN_KEY, null);
    if (Array.isArray(d)) {
      d.forEach((x) => { if (x && x.key) { chan.push(x); chanSeen.add(x.key); } });
      if (chan.length > CHAN_MAX) chan.splice(CHAN_MAX);
    }
    const k = STORE.get(KILL_KEY, null);
    if (Array.isArray(k)) k.forEach((x) => { if (x) chanKill.add(String(x)); });
  }
  function chanSave() { try { STORE.set(CHAN_KEY, chan.slice(0, CHAN_MAX)); } catch (e) {} }
  function chanKillSave() {
    const a = Array.from(chanKill);
    try { STORE.set(KILL_KEY, a.length > 1500 ? a.slice(-1500) : a); } catch (e) {}
  }
  // 删掉单条：从列表拿掉、记进黑名单，之后再翻到同一条也不收
  function chanDel(key) {
    if (!key) return;
    chanKill.add(key);
    for (let i = chan.length - 1; i >= 0; i--) if (chan[i].key === key) chan.splice(i, 1);
    chanKillSave();
    chanSave();
  }

  // 一页 feed → 过线的进列表（新→旧），返回新增条数
  function chanAddFeeds(feeds) {
    const batch = [];
    (feeds || []).forEach((f) => {
      const id = String(f.id || '');
      if (!id) return;
      const key = 'p' + id;
      if (chanSeen.has(key) || chanKill.has(key)) return;
      chanSeen.add(key);
      const text = feedText(f);
      const judge = liveJudge(text, false);
      if (!judge) return;
      const cands = feedImgCands(f);
      batch.push({
        key, ts: +(f.createTime || 0) * 1000,
        name: (f.poster || {}).nick || '匿名', text,
        score: judge.score, coords: judge.coords,
        url: CFG.home + '/post/' + id,
        thumb: (cands[0] || [])[0] || '',
        nImg: cands.length,
        nVid: feedVids(f).length
      });
    });
    if (!batch.length) return 0;
    batch.sort((a, b) => b.ts - a.ts).forEach((x) => {
      let i = 0;
      while (i < chan.length && chan[i].ts > x.ts) i++;
      chan.splice(i, 0, x);
    });
    if (chan.length > CHAN_MAX) chan.splice(CHAN_MAX);
    chanSave();
    return batch.length;
  }

  // 翻页诊断：把每次请求的「发什么 / 收什么」记进本地存储，出问题能直接读出来看
  function dbgPush(o) {
    try {
      const k = 'i3c_dbg_v1';
      let a = [];
      try { a = JSON.parse(localStorage.getItem(k) || '[]') || []; } catch (e) { a = []; }
      a.push(o);
      if (a.length > 30) a = a.slice(-30);
      localStorage.setItem(k, JSON.stringify(a));
    } catch (e) {}
  }

  // 往上翻：一次手势就一路往更早推，没有轮次上限、没有时间上限、也不按新增条数停
  // 只有两种情况收手：页面自己说「没有更早的了」（真到头），或者连着推不动（先歇手，下次上滑接着翻）
  async function chanMore(log, opts) {
    // 卡死看门狗：万一某次没正常收尾，超过 2 分钟就当作没在跑，不然会永远卡在「加载中…」
    if (chanLoading && Date.now() - chanBusyAt > 120000) chanLoading = false;
    if (chanLoading || !liveOn) return 0;
    if (chanEnd && !(opts && opts.force)) return 0;
    const say = typeof log === "function" ? log : () => {};
    if (!bootstrap(say)) return 0;
    chanLoading = true;
    chanBusyAt = Date.now();
    let added = 0, fails = 0, stalls = 0, pages = 0, finTries = 0, lastPaint = 0;
    try {
      while (liveOn) {
        if (pages > 500) break;                 // 纯防失控，正常翻不到这里
        pages++;
        chanBusyAt = Date.now();
        say("加载中…");
        const r = await pullOlder(pages === 1 ? 5000 : 4000);
        const n = chanAddFeeds(r.items);
        added += n;
        chanPageN = r.n;
        // 一边翻一边把新筛到的画出来，别等这一轮跑完才显示
        if (n && chanTick && Date.now() - lastPaint > 700) {
          lastPaint = Date.now();
          try { chanTick(); } catch (err) {}
        }
        dbgPush({ t: Date.now(), k: "more", got: r.n, add: n, grew: r.grew, fin: r.fin, sc: r.sc, tries: r.tries });
        if (r.grew) { fails = 0; stalls = 0; finTries = 0; }
        if (r.fin && !r.grew) {
          // 页面说「没更早的了」：先别信，隔一会儿再推两次，两次都空才算真到头
          finTries++;
          if (finTries <= 2) { await sleep(1500); continue; }
          chanEnd = true; break;
        }
        if (!r.grew) {
          fails++;
          if (fails >= 3) { fails = 0; stalls++; await sleep(1200); }  // 推不动：歇一下再推
          if (stalls >= 3) break;             // 连试三轮都不动：这轮先停，下次上滑继续
        }
        await sleep(60);
      }
    } finally { chanLoading = false; }
    return added;
  }

  /* ===================== 打包：ZIP / DOCX / 文件夹 ===================== */

  const enc8 = new TextEncoder();
  const hmOf = (ts) => {
    const d = new Date((+ts || 0) * 1000);
    return isNaN(d.getTime()) ? '' : pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  };
  const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  const CRC_T = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function dosTime(d) {
    const y = Math.max(1980, d.getFullYear());
    return {
      date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
      time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)
    };
  }

  // 极简 ZIP（只存不压，够用且零依赖）
  function zipBlob(entries) {
    const parts = [];
    const cen = [];
    let off = 0;
    const dt = dosTime(new Date());
    entries.forEach((e) => {
      const name = enc8.encode(e.name);
      const data = e.u8;
      const crc = crc32(data);
      const lh = new Uint8Array(30 + name.length);
      const dv = new DataView(lh.buffer);
      dv.setUint32(0, 0x04034b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 0x0800, true);
      dv.setUint16(8, 0, true);
      dv.setUint16(10, dt.time, true);
      dv.setUint16(12, dt.date, true);
      dv.setUint32(14, crc, true);
      dv.setUint32(18, data.length, true);
      dv.setUint32(22, data.length, true);
      dv.setUint16(26, name.length, true);
      dv.setUint16(28, 0, true);
      lh.set(name, 30);
      parts.push(lh, data);

      const ch = new Uint8Array(46 + name.length);
      const cv = new DataView(ch.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dt.time, true);
      cv.setUint16(14, dt.date, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, data.length, true);
      cv.setUint32(24, data.length, true);
      cv.setUint16(28, name.length, true);
      cv.setUint32(42, off, true);
      ch.set(name, 46);
      cen.push(ch);
      off += lh.length + data.length;
    });
    const cenSize = cen.reduce((a, b) => a + b.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, cen.length, true);
    ev.setUint16(10, cen.length, true);
    ev.setUint32(12, cenSize, true);
    ev.setUint32(16, off, true);
    return new Blob(parts.concat(cen, [end]), { type: 'application/zip' });
  }

  // 极简 .docx：一份 document.xml 就够，Word / WPS 都能开
  function docxBlob(paras) {
    const body = paras.map((p) => {
      const rpr = (p.b ? '<w:b/>' : '') +
        (p.sz ? '<w:sz w:val="' + p.sz + '"/><w:szCs w:val="' + p.sz + '"/>' : '') +
        (p.color ? '<w:color w:val="' + p.color + '"/>' : '');
      return '<w:p><w:r>' + (rpr ? '<w:rPr>' + rpr + '</w:rPr>' : '') +
        '<w:t xml:space="preserve">' + xmlEsc(p.t || '') + '</w:t></w:r></w:p>';
    }).join('');
    const doc = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      body +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr>' +
      '</w:body></w:document>';
    return zipBlob([
      { name: '[Content_Types].xml', u8: enc8.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>') },
      { name: '_rels/.rels', u8: enc8.encode('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>') },
      { name: 'word/document.xml', u8: enc8.encode(doc) }
    ]);
  }

  async function writeDir(dir, files, log) {
    const made = {};
    for (const f of files) {
      const seg = f.name.split('/');
      let d = dir;
      for (let i = 0; i < seg.length - 1; i++) {
        const key = seg.slice(0, i + 1).join('/');
        if (!made[key]) made[key] = await d.getDirectoryHandle(seg[i], { create: true });
        d = made[key];
      }
      const fh = await d.getFileHandle(seg[seg.length - 1], { create: true });
      const w = await fh.createWritable();
      await w.write(f.u8);
      await w.close();
    }
    if (log) log('写进文件夹：' + files.length + ' 个文件');
  }

  /* ---------------------- 频道：导出 PDF / ZIP / 文件夹 ---------------------- */

  const inRangeOf = (rng) => (tsMs) => tsMs >= rng.from && (rng.to == null || tsMs <= rng.to);

  async function exportChan(mode, kind, frames, log, dir) {
    const rng = rangeOf(mode);
    if (!(await bootstrap(log))) throw new Error('没找到帖子列表：等频道帖子刷出来，再点导出');
    log('翻页取帖…');
    const all = await grabAll(rng.from, log);
    const within = inRangeOf(rng);
    const inR = all.filter((r) => within(r.ts * 1000));
    const cand = inR.filter((r) => r.score >= CFG.threshold)
      .sort((a, b) => b.score - a.score).slice(0, CFG.maxPosts)
      .sort((a, b) => b.ts - a.ts);
    log('区间内 ' + inR.length + ' 帖，过线 ' + cand.length + ' 条');

    if (kind === 'pdf') {
      const res = {
        rng, mode, posts: cand,
        chat: { total: 0, segs: [] },
        stat: { all: all.length, inRange: inR.length, cand: cand.length },
        sources: { qq: true, info: false }
      };
      const blob = await render(res, log);
      const name = '3C3U情报_' + stamp() + '.pdf';
      save(blob, name);
      return { name, n: cand.length, img: 0, frame: 0, size: blob.size };
    }

    const files = [];
    const idx = [];
    idx.push('3C3U情报站 · 频道帖子');
    idx.push('时间范围：' + (rng.to
      ? fmt(new Date(rng.from)) + ' 至 ' + fmt(new Date(rng.to))
      : fmt(new Date(rng.from)) + ' 起'));
    idx.push('生成时间：' + fmt(new Date()));
    idx.push('扫描 ' + all.length + ' 帖 → 区间内 ' + inR.length + ' → 过线 ' + cand.length + ' 条');
    idx.push('');
    let imgN = 0, frameN = 0;

    for (let i = 0; i < cand.length; i++) {
      const p = cand[i];
      const no = String(i + 1).padStart(3, '0');
      const coord = p.coords.length
        ? p.coords.map((c) => numStr(c[0]) + ', ' + numStr(c[1])).join(' / ') : '';
      const meta = fmt(p.date) + ' · ' + p.board + ' · 评分 ' + p.score + (coord ? ' · 坐标 ' + coord : '');
      idx.push('#' + (i + 1) + '  ' + p.author + ' · ' + meta + ' · ' +
        String(p.text || '').replace(/\s+/g, ' ').slice(0, 60) + '…');
      let body = '#' + (i + 1) + '  ' + p.author + '\n' + meta + '\n原帖：' + p.url + '\n\n' +
        (p.text || '（无正文）') + '\n';
      const pics = [];

      for (let k = 0; k < Math.min((p.images || []).length, CFG.maxImgs); k++) {
        try {
          const s = await shrink(p.images[k]);
          const nm = 'img/' + no + '_' + (k + 1) + '.jpg';
          files.push({ name: nm, u8: jpegBytes(s.dataUrl) });
          pics.push(nm);
          imgN += 1;
        } catch (e) {}
      }
      if (frames && p.videos && p.videos.length) {
        for (let vi = 0; vi < Math.min(p.videos.length, 2); vi++) {
          try {
            const frs = await grabFrames(p.videos[vi]);
            frs.forEach((f, fi) => {
              const nm = 'video/' + no + '_' + (vi + 1) + '-' + (fi + 1) + '.jpg';
              files.push({ name: nm, u8: jpegBytes(f.dataUrl) });
              pics.push(nm + '（视频 ' + (vi + 1) + ' 第 ' + (fi + 1) + ' 帧）');
              frameN += 1;
            });
          } catch (e) { log('#' + (i + 1) + ' 抽帧失败：' + e.message); }
        }
      }
      if (pics.length) body += '\n图片：\n' + pics.join('\n') + '\n';
      files.push({ name: 'posts/' + no + '.txt', u8: enc8.encode(body) });
      log('#' + (i + 1) + ' 完成' + (pics.length ? '（' + pics.length + ' 张）' : ''));
    }

    files.unshift({ name: 'index.txt', u8: enc8.encode(idx.join('\n')) });

    if (kind === 'dir') {
      await writeDir(dir, files, log);
      return { name: (dir && dir.name) || '文件夹', n: cand.length, img: imgN, frame: frameN, size: 0 };
    }
    const blob = zipBlob(files);
    const name = '3C3U情报_' + stamp() + '.zip';
    save(blob, name);
    return { name, n: cand.length, img: imgN, frame: frameN, size: blob.size };
  }

  /* ---------------------- 聊天：导出 PDF / Word / TXT ---------------------- */

  async function exportChat(kind, opt, log) {
    chatFlush();
    const o = opt || { scope: 'all' };
    const sc = o.scope === 'custom' ? 'custom' : 'all';
    let from = 0, to = null;
    if (sc === 'custom') {
      from = isFinite(o.from) && o.from > 0 ? o.from : 0;
      to = isFinite(o.to) && o.to > 0 ? o.to : null;
    }
    const seg = chatSegments(from, to, log);
    const c = { from, to, scope: sc, total: seg.total, segs: seg.segs };

    if (kind === 'pdf') {
      const res = {
        rng: { from: 0, to: null }, mode: '3', posts: [],
        chat: c, stat: { all: 0, inRange: 0, cand: 0 },
        sources: { qq: false, info: true }
      };
      const blob = await render(res, log);
      const name = '3C3U聊天_' + stamp() + '.pdf';
      save(blob, name);
      return { name, n: c.segs.length, total: c.total, size: blob.size };
    }

    const rangeLine = c.scope === 'custom'
      ? '范围：' + fmt(new Date(c.from)) + ' 至 ' + fmt(new Date(c.to || Date.now()))
      : '范围：本地聊天库全部记录';
    const lines = ['3C3U.info 服务器聊天命中', rangeLine, '生成时间：' + fmt(new Date()),
      '记到 ' + c.total + ' 条 → 命中 ' + c.segs.length + ' 段', ''];
    const paras = [
      { t: '3C3U.info 服务器聊天命中', b: 1, sz: 34 },
      { t: rangeLine, sz: 20 },
      { t: '生成时间：' + fmt(new Date()), sz: 20 },
      { t: '记到 ' + c.total + ' 条 → 命中 ' + c.segs.length + ' 段', b: 1, sz: 24 },
      { t: '', sz: 18 }
    ];

    c.segs.forEach((s, i) => {
      const coord = s.coords.length
        ? ' · 坐标 ' + s.coords.map((x) => numStr(x[0]) + ', ' + numStr(x[1])).join(' / ') : '';
      const meta = fmt(new Date(s.hit.ts * 1000)) + ' · 评分 ' + s.hit.score + coord;
      lines.push('== 聊#' + (i + 1) + ' ' + s.hit.name + ' ==', meta);
      paras.push({ t: '聊#' + (i + 1) + '  ' + s.hit.name, b: 1, sz: 28 });
      paras.push({ t: meta, sz: 20 });
      s.ctx.forEach((cc) => {
        const ln = (cc.i === s.hit.i ? '▶ ' : '　 ') + hmOf(cc.ts) + '  ' + cc.name + '：' + cc.text;
        lines.push(ln);
        paras.push({ t: ln, b: cc.i === s.hit.i ? 1 : 0, sz: 21 });
      });
      if (s.hist.length) {
        lines.push('同玩家更早：');
        paras.push({ t: '同玩家更早的发言（' + s.hit.name + '）', sz: 22 });
        s.hist.forEach((cc) => {
          const ln = '　 ' + hmOf(cc.ts) + '  ' + cc.text;
          lines.push(ln);
          paras.push({ t: ln, sz: 20 });
        });
      }
      lines.push('');
      paras.push({ t: '', sz: 18 });
    });
    if (!c.segs.length) {
      lines.push('（这段没有命中关键词的聊天）');
      paras.push({ t: '（这段没有命中关键词的聊天）', sz: 22 });
    }

    let blob, name;
    if (kind === 'docx') {
      blob = docxBlob(paras);
      name = '3C3U聊天_' + stamp() + '.docx';
    } else {
      blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
      name = '3C3U聊天_' + stamp() + '.txt';
    }
    save(blob, name);
    return { name, n: c.segs.length, total: c.total, size: blob.size };
  }



  function initUI() {
    if (document.getElementById('i3c-host')) return;
    const host = document.createElement('div');
    host.id = 'i3c-host';
    host.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:2147483000;';
    document.documentElement.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });

    root.innerHTML = `
      <style>
        .box{width:360px;max-height:calc(100vh - 36px);display:flex;flex-direction:column;
             background:#111214;border:1px solid #26272b;border-radius:14px;overflow:hidden;
             box-shadow:0 12px 40px rgba(0,0,0,.55);color:#e9e9ea;
             font:13px/1.55 "Microsoft YaHei",-apple-system,sans-serif}
        .hd{display:flex;align-items:center;gap:8px;padding:10px 13px;background:#161719;
            border-bottom:1px solid #26272b;font-weight:600;cursor:move;flex:0 0 auto;
            user-select:none;touch-action:none}
        .hd.drag{cursor:grabbing}
        .hd .t{font-size:13.5px;pointer-events:none}
        .hd .m{margin-left:auto;display:flex;gap:12px;font-size:11.5px;font-weight:400;
                color:#8d9096;cursor:pointer}
        .hd .sw{color:#6fb4ff;cursor:pointer}
        .pane{overflow:auto;max-height:calc(100vh - 80px)}
        .pane::-webkit-scrollbar,.feed::-webkit-scrollbar,.st::-webkit-scrollbar{width:6px}
        .pane::-webkit-scrollbar-thumb,.feed::-webkit-scrollbar-thumb,.st::-webkit-scrollbar-thumb{
            background:#33353a;border-radius:3px}
        .mod{padding:10px 12px 12px;border-bottom:1px solid #222327}
        .mhd{display:flex;align-items:center;gap:6px;margin-bottom:7px}
        .mhd b{font-size:13px;letter-spacing:.3px}
        .mhd .sub{margin-left:auto;font-size:10.5px;color:#8d9096}
        .mhd .sw{font-size:10.5px;cursor:pointer;color:#6fb4ff;padding:0 2px;user-select:none}
        .ft{padding:7px 12px 9px;font-size:10.5px;color:#8d9096;text-align:center;
            border-top:1px solid #222327;background:#161719;flex:0 0 auto;user-select:none}
        .ft b{color:#8d9096;font-weight:600}
        .ft .upd{margin-left:8px;color:#6fb4ff;cursor:pointer}
        .ft .upd:hover{text-decoration:underline}
        .ft .upd.dim{color:#8d9096;text-decoration:none}
        .dot{width:7px;height:7px;border-radius:50%;background:#4a4c52;flex:0 0 auto}
        .dot.on{background:#38d06a;box-shadow:0 0 0 3px rgba(56,208,106,.15)}
        .feed{height:198px;overflow:auto;background:#0c0d0e;border:1px solid #222327;
              border-radius:10px;padding:6px}
        .feed.short{height:148px}
        .top{text-align:center;font-size:10.5px;color:#8d9096;padding:4px 0 6px;user-select:none}
        .top.act{cursor:pointer;color:#6fb4ff}
        .top.blank{padding:8px 0 10px;line-height:1.6;color:#8d9096}
        .it{background:#191a1d;border:1px solid #26272b;border-radius:9px;padding:7px 8px;margin-bottom:6px}
        .ih{display:flex;align-items:center;gap:6px;font-size:10.5px;color:#8d9096}
        .ih .dl{margin-left:auto;color:#4d5057;font-size:13px;line-height:1;padding:0 2px;
                cursor:pointer;user-select:none}
        .ih .dl:hover{color:#e05a5a}
        .ih b{font-size:12px;color:#e9e9ea;font-weight:600;max-width:136px;overflow:hidden;
              text-overflow:ellipsis;white-space:nowrap}
        .ih .tm{margin-left:auto;flex:0 0 auto}
        .ih .sc{color:#ff7a52;font-weight:600;flex:0 0 auto}
        .tx{font-size:12px;color:#c9cace;margin-top:3px;line-height:1.5;white-space:pre-wrap;
            word-break:break-all;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
        .med{display:flex;gap:5px;margin-top:5px;flex-wrap:wrap;align-items:center}
        .med img{width:56px;height:56px;object-fit:cover;border-radius:6px;background:#26272b;cursor:pointer}
        .med .vt{font-size:10px;color:#ffd479;background:#2a2416;border:1px solid #4a3c1c;
                 padding:1px 5px;border-radius:5px}
        .ia{margin-top:5px;display:flex;gap:10px;flex-wrap:wrap}
        .ia a,.ia button{font:10.5px/1 inherit;color:#6fb4ff;background:none;border:0;padding:1px 0;
                         cursor:pointer;text-decoration:none;font-family:inherit}
        .empty{font-size:11px;color:#8d9096;text-align:center;padding:20px 8px;line-height:1.8;white-space:pre-wrap}
        .exp{margin-top:8px}
        .row{display:flex;align-items:center;gap:7px;margin-bottom:6px}
        .row .lbl{flex:0 0 26px;font-size:10.5px;color:#8d9096}
        .chips{flex:1;display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:5px}
        .chip{text-align:center;padding:4px 0;border:1px solid #33353a;border-radius:7px;font-size:11px;
              color:#b9bbc1;background:#17181b;cursor:pointer;user-select:none;white-space:nowrap}
        .chip.on{background:#21466f;border-color:#3d7ec0;color:#eaf3ff;font-weight:600}
        .custom{display:none;gap:5px;align-items:center;margin:-1px 0 6px 33px}
        .custom input{flex:1;min-width:0;font:11px/1.4 inherit;padding:3px 5px;border:1px solid #33353a;
                      border-radius:6px;background:#17181b;color:#d7d8dc;color-scheme:dark}
        .custom span{font-size:10.5px;color:#8d9096}
        .custom.col{flex-direction:column;gap:4px}
        .custom .crow{display:flex;align-items:center;gap:6px}
        .custom .crow span{flex:0 0 12px}
        .custom .crow input{flex:1;min-width:0}
        .vf{display:flex;align-items:center;gap:6px;font-size:11.5px;color:#c9cace;cursor:pointer;
            margin:2px 0 0 33px;user-select:none}
        .vf input{appearance:none;-webkit-appearance:none;width:13px;height:13px;margin:0;border:1px solid #4a4c52;
            border-radius:3px;background:#0c0d0e;position:relative;cursor:pointer}
        .vf input:checked{background:#e8543f;border-color:#e8543f}
        .vf input:checked::after{content:"";position:absolute;left:3.5px;top:1px;width:4px;height:7px;
            border:1.8px solid #fff;border-top:0;border-left:0;transform:rotate(40deg)}
        .warn{display:none;margin:3px 0 2px 52px;font-size:10px;color:#ff5a45;line-height:1.5}
        .go{width:100%;margin-top:7px;padding:8px 0;border:0;border-radius:9px;background:#e8543f;
            color:#fff;font:600 13px/1.4 inherit;cursor:pointer}
        .go[disabled]{background:#3a3b3f;color:#8d9096;cursor:default}
        .st{margin-top:6px;font-size:10.5px;color:#8d9096;min-height:14px;white-space:pre-wrap;
            max-height:76px;overflow:auto;line-height:1.5}
        .st:empty{display:none}
        .ai{border-top:1px solid #222327;padding:9px 12px 12px}
        .ai summary{font-size:11px;color:#6fb4ff;cursor:pointer;outline:none;user-select:none}
        .aif{display:flex;flex-direction:column;gap:5px;margin-top:7px}
        .aif input{font:11.5px/1.4 inherit;padding:4px 6px;border:1px solid #33353a;border-radius:6px;
                   background:#17181b;color:#d7d8dc}
        .aif button{padding:6px 0;border:0;border-radius:7px;background:#21466f;color:#eaf3ff;
                    font:600 12px/1.4 inherit;cursor:pointer}
        .aif button[disabled]{background:#3a3b3f;color:#8d9096}
        .aist{font-size:10px;color:#8d9096;line-height:1.5;word-break:break-all}
        .aiout{display:none;margin:0;max-height:150px;overflow:auto;white-space:pre-wrap;
               word-break:break-all;background:#0c0d0e;border:1px solid #222327;border-radius:7px;
               padding:6px 7px;font:11.5px/1.55 inherit;color:#d7d8dc;cursor:copy}
        .kw{border-top:1px solid #222327;padding:9px 12px 12px}
        .kw summary{font-size:11px;color:#6fb4ff;cursor:pointer;outline:none;user-select:none}
        .kwf{display:flex;flex-direction:column;gap:5px;margin-top:7px}
        .kwsec{margin-top:9px;padding-top:7px;border-top:1px dashed #2a2c31;font-size:11px;
               font-weight:600;color:#b9bcc2;letter-spacing:.2px}
        .kwf > .kwsec:first-child{margin-top:0;padding-top:0;border-top:0}
        .kwt{font-size:11px;color:#c9cace}
        .kwt .sub{font-size:10.5px;color:#8d9096;margin-left:3px}
        .kwt textarea{display:block;width:100%;box-sizing:border-box;height:66px;margin-top:4px;
                      resize:vertical;font:11.5px/1.55 inherit;padding:5px 6px;border:1px solid #33353a;
                      border-radius:6px;background:#0c0d0e;color:#d7d8dc;outline:none;
                      white-space:pre-wrap;word-break:break-all}
        .kwt textarea[readonly]{background:#131417;color:#9a9da4;cursor:default}
        .kwt textarea:focus{border-color:#3d6a9e}
        .kwb{display:flex;gap:6px}
        .kwb button{flex:1;padding:5px 0;border:0;border-radius:7px;background:#2a2c31;color:#d7d8dc;
                    font:500 11.5px/1.4 inherit;cursor:pointer}
        .kwb button:hover{background:#34363c}
        .kwb button.pri{background:#21466f;color:#eaf3ff;font-weight:600}
        .kwb button.pri:hover{background:#265180}
        .kwst{font-size:10.5px;color:#8d9096;min-height:13px;line-height:1.5}
        .kwst:empty{display:none}
        .kwnote{font-size:10px;color:#8d9096;line-height:1.65}
        .kwnote b{color:#b9bcc2;font-weight:600}
        .hid .pane{display:none}
      </style>
      <div class="box" id="box">
        <div class="hd" id="hd">
          <span class="t" id="ttl">3C3U情报站</span>
          <span class="m"><span id="fold">收起</span></span>
        </div>
        <div class="pane" id="pane">
          <div class="mod">
            <div class="mhd">
              <span class="dot" id="d1"></span><b>3C3U|禁止广告#</b>
              <span class="sub" id="c1st">频道 · 0 条</span>
              <span class="sw" id="c1clr" style="display:none">清空</span>
              <span class="sw" id="lvsw">暂停</span>
            </div>
            <div class="feed" id="c1list"></div>
            <div class="exp" id="exp1">
              <div class="row"><span class="lbl">时间</span>
                <div class="chips" id="chips">
                  <div class="chip" data-m="today">今天</div>
                  <div class="chip on" data-m="3">近三天</div>
                  <div class="chip" data-m="custom">自定义</div>
                </div>
              </div>
              <div class="custom" id="custom">
                <input type="date" id="df"><span>至</span><input type="date" id="dt">
              </div>
              <div class="row"><span class="lbl">格式</span>
                <div class="chips" id="fchips">
                  <div class="chip on" data-f="pdf">PDF</div>
                  <div class="chip" data-f="zip">ZIP</div>
                  <div class="chip" data-f="dir">文件夹</div>
                </div>
              </div>
              <label class="vf" id="vwrap"><input type="checkbox" id="vf">视频抽帧</label>
              <div class="warn" id="vwarn">每条视频 3 帧，勾选会大幅延长导出速度！</div>
              <button class="go" id="go1">导出</button>
              <div class="st" id="st1">就绪</div>
            </div>
          </div>

          <div class="mod">
            <div class="mhd">
              <span class="dot" id="d2"></span><b>3C3U.info</b>
              <span class="sub" id="c2st">聊天 · 0 条</span>
              <span class="sw" id="c2clr" style="display:none">清空</span>
              <span class="sw" id="chsw">暂停</span>
            </div>
            <div class="feed short" id="c2list"></div>
            <div class="exp">
              <div class="row"><span class="lbl">范围</span>
                <div class="chips" id="schips">
                  <div class="chip on" data-s="all">全部</div>
                  <div class="chip" data-s="custom">自定义</div>
                </div>
              </div>
              <div class="custom col" id="ccustom">
                <div class="crow"><span>从</span><input type="datetime-local" id="cf"></div>
                <div class="crow"><span>到</span><input type="datetime-local" id="ct"></div>
              </div>
              <div class="row"><span class="lbl">格式</span>
                <div class="chips" id="cfchips">
                  <div class="chip on" data-f="pdf">PDF</div>
                  <div class="chip" data-f="docx">Word</div>
                  <div class="chip" data-f="txt">TXT</div>
                </div>
              </div>
              <button class="go" id="go2">导出</button>
              <div class="st" id="st2">就绪</div>
            </div>
          </div>

          <details class="ai" id="aiwrap">
            <summary>接入大模型API</summary>
            <div class="aif">
              <input id="ai-base" placeholder="接口地址，例：http://127.0.0.1:11434/v1">
              <input id="ai-model" placeholder="模型名，例：qwen2.5:7b">
              <input id="ai-key" type="password" placeholder="API Key（本地模型留空）">
              <button id="ai-go">分析当前情报</button>
              <div class="aist" id="ai-st">支持 OpenAI 兼容的 chat/completions；地址填到 /v1 为止</div>
              <pre class="aiout" id="ai-out"></pre>
            </div>
          </details>

          <details class="kw" id="kwwrap">
            <summary>关键词库</summary>
            <div class="kwf">
              <div class="kwsec">频道 · 3C3U|禁止广告#</div>
              <div class="kwt">白名单<span class="sub">（命中即参与筛选）</span>
                <textarea id="kw1-w" spellcheck="false" readonly></textarea>
              </div>
              <div class="kwb">
                <button id="kw1-w-e" class="pri">编辑</button>
                <button id="kw1-w-x">导出</button>
                <button id="kw1-w-i">导入</button>
                <button id="kw1-w-r">恢复默认</button>
              </div>
              <div class="kwt">黑名单<span class="sub">（出现即排除）</span>
                <textarea id="kw1-b" spellcheck="false" readonly></textarea>
              </div>
              <div class="kwb">
                <button id="kw1-b-e" class="pri">编辑</button>
                <button id="kw1-b-x">导出</button>
                <button id="kw1-b-i">导入</button>
                <button id="kw1-b-r">恢复默认</button>
              </div>

              <div class="kwsec">聊天 · 3c3u.info</div>
              <div class="kwt">白名单<span class="sub">（命中即参与筛选）</span>
                <textarea id="kw2-w" spellcheck="false" readonly></textarea>
              </div>
              <div class="kwb">
                <button id="kw2-w-e" class="pri">编辑</button>
                <button id="kw2-w-x">导出</button>
                <button id="kw2-w-i">导入</button>
                <button id="kw2-w-r">恢复默认</button>
              </div>
              <div class="kwt">黑名单<span class="sub">（出现即排除）</span>
                <textarea id="kw2-b" spellcheck="false" readonly></textarea>
              </div>
              <div class="kwb">
                <button id="kw2-b-e" class="pri">编辑</button>
                <button id="kw2-b-x">导出</button>
                <button id="kw2-b-i">导入</button>
                <button id="kw2-b-r">恢复默认</button>
              </div>

              <div class="kwst" id="kw-st"></div>
              <div class="kwnote">
                <b>两套词表互不影响</b>　频道与聊天各自独立判定，改动其一不会影响另一栏。
                <b>TXT 格式说明</b>　每行一条，一行内可写多个词，以英文逗号、中文逗号、顿号或空格分隔；
                以 # 开头的整行为注释，空行自动忽略。白名单中的词可在其后以“=”标注权重，例如 龙蛋=2；
                未标注者按 5 分计，与帖子入选线相同，即单独出现一次即可入选，命中的词不会因句中另有“有人”“怎么”之类的负向词
                或文字过短而被打回。黑名单中的词一经出现即整条排除，不参与计分，句中即使带坐标也不放行；黑名单优先于白名单判定。
                四份词表须分别导入，导入后立即生效，已收录的记录不受影响。
              </div>
            </div>
          </details>
        </div>
        <div class="ft" id="ft" title="点一下复制自检信息"><span id="ftx">3C3U情报站 · <b>v${VER}</b></span><span class="upd" id="upd" title="点一下检查线上是否有新版本">检查更新</span></div>
      </div>`;

    const $ = (s) => root.querySelector(s);
    // 不在频道页时，频道那栏只剩提示卡：导出控件（时间/格式/导出）没有可导的内容，藏掉更清爽
    if (!ON_CHAN) { const e1 = $('#exp1'); if (e1) e1.style.display = 'none'; }
    const p0 = pref();

    const el = (tag, cls, text) => {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text != null) n.textContent = text;
      return n;
    };
    const tshort = (ms) => {
      const d = new Date(ms || 0);
      if (isNaN(d.getTime())) return '';
      return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
        pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    };
    // silent=true 时不做「已复制」提示，由调用方自己管文案（版本行里有按钮，不能被整块覆盖）
    const copyText = (text, btn, silent) => {
      const done = () => {
        if (silent || !btn) return;
        const old = btn.textContent;
        btn.textContent = '已复制';
        setTimeout(() => { btn.textContent = old; }, 1200);
      };
      const fb = () => {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;left:-9999px;top:0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (e) {}
        ta.remove();
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fb);
      } else fb();
    };

    /* ---------------- 偏好：时间档 / 导出格式 ---------------- */
    let mode1 = ['today', '3', 'custom'].indexOf(p0.mode) >= 0 ? p0.mode : '3';
    let fmt1 = ['pdf', 'zip', 'dir'].indexOf(p0.fmtChan) >= 0 ? p0.fmtChan : 'pdf';
    let fmt2 = ['pdf', 'docx', 'txt'].indexOf(p0.fmtChat) >= 0 ? p0.fmtChat : 'pdf';
    let scope2 = p0.chatScope === 'custom' ? 'custom' : 'all';

    const setSt = (n, t) => { $('#st' + n).textContent = t; };
    const paintChips = (id, attr, val) => {
      root.querySelectorAll('#' + id + ' .chip').forEach((x) => {
        x.classList.toggle('on', x.dataset[attr] === val);
      });
    };
    paintChips('chips', 'm', mode1);
    paintChips('fchips', 'f', fmt1);
    paintChips('schips', 's', scope2);
    paintChips('cfchips', 'f', fmt2);

    const df = $('#df'), dt = $('#dt');
    df.value = p0.rangeFrom || todayStr(-6);
    dt.value = p0.rangeTo || todayStr(0);
    const paintCustom = () => { $('#custom').style.display = mode1 === 'custom' ? 'flex' : 'none'; };
    paintCustom();

    // 聊天自定义时间段（精确到分）
    const cf = $('#cf'), ct = $('#ct');
    const dtLocal = (ms) => {
      const d = new Date(ms), q = (x) => String(x).padStart(2, '0');
      return d.getFullYear() + '-' + q(d.getMonth() + 1) + '-' + q(d.getDate()) +
        'T' + q(d.getHours()) + ':' + q(d.getMinutes());
    };
    cf.value = p0.chatFrom || dtLocal(Date.now() - 6 * 3600000);
    ct.value = p0.chatTo || dtLocal(Date.now());
    const paintCCustom = () => { $('#ccustom').style.display = scope2 === 'custom' ? 'flex' : 'none'; };
    paintCCustom();
    [cf, ct].forEach((x) => x.addEventListener('change', () => {
      if (cf.value && ct.value && cf.value > ct.value) { const t = cf.value; cf.value = ct.value; ct.value = t; }
      setPref({ chatFrom: cf.value, chatTo: ct.value });
    }));

    $('#chips').addEventListener('click', (e) => {
      const c = e.target.closest('.chip');
      if (!c) return;
      mode1 = c.dataset.m;
      setPref({ mode: mode1 });
      paintChips('chips', 'm', mode1);
      paintCustom();
      if (mode1 === 'custom') {
        if (df.value && dt.value && df.value > dt.value) { const t = df.value; df.value = dt.value; dt.value = t; }
        setPref({ rangeFrom: df.value, rangeTo: dt.value });
      }
    });
    [df, dt].forEach((x) => x.addEventListener('change', () => {
      if (df.value && dt.value && df.value > dt.value) { const t = df.value; df.value = dt.value; dt.value = t; }
      setPref({ rangeFrom: df.value, rangeTo: dt.value });
    }));

    $('#fchips').addEventListener('click', (e) => {
      const c = e.target.closest('.chip');
      if (!c) return;
      fmt1 = c.dataset.f;
      setPref({ fmtChan: fmt1 });
      paintChips('fchips', 'f', fmt1);
    });
    $('#cfchips').addEventListener('click', (e) => {
      const c = e.target.closest('.chip');
      if (!c) return;
      fmt2 = c.dataset.f;
      setPref({ fmtChat: fmt2 });
      paintChips('cfchips', 'f', fmt2);
    });
    $('#schips').addEventListener('click', (e) => {
      const c = e.target.closest('.chip');
      if (!c) return;
      scope2 = c.dataset.s;
      setPref({ chatScope: scope2 });
      paintChips('schips', 's', scope2);
      paintCCustom();
    });

    // 抽帧只有油猴版能用；勾了才亮红字
    const vf = $('#vf');
    if (!HAS_GM) $('#vwrap').style.display = 'none';
    vf.checked = !!p0.frames;
    const paintWarn = () => { $('#vwarn').style.display = vf.checked ? 'block' : 'none'; };
    paintWarn();
    vf.addEventListener('change', () => { setPref({ frames: vf.checked }); paintWarn(); });

    /* ---------------- 频道列表 ---------------- */
    const feed1 = $('#c1list'), feed2 = $('#c2list');
    let moreBusy = false;

    const cardPost = (x) => {
      const it = el('div', 'it');
      const h = el('div', 'ih');
      h.appendChild(el('b', '', x.name || '匿名'));
      h.appendChild(el('span', 'tm', tshort(x.ts)));
      h.appendChild(el('span', 'sc', String(x.score)));
      const dl = el('span', 'dl', '×');
      dl.title = '删除这条（以后翻到也不收）';
      dl.addEventListener('click', (e) => {
        e.stopPropagation();
        chanDel(x.key);
        paintChan(false);
      });
      h.appendChild(dl);
      it.appendChild(h);
      it.appendChild(el('div', 'tx', x.text || ''));
      if (x.thumb || x.nVid) {
        const med = el('div', 'med');
        if (x.thumb) {
          const im = document.createElement('img');
          im.src = x.thumb;
          im.loading = 'lazy';
          im.alt = '';
          im.addEventListener('click', () => window.open(x.url, '_blank'));
          med.appendChild(im);
          if (x.nImg > 1) med.appendChild(el('span', 'vt', '图 ' + x.nImg));
        }
        if (x.nVid) med.appendChild(el('span', 'vt', '▶ 视频 ' + x.nVid));
        it.appendChild(med);
      }
      if (x.url) {
        const bar = el('div', 'ia');
        const a = document.createElement('a');
        a.href = x.url; a.target = '_blank'; a.textContent = '看原帖';
        bar.appendChild(a);
        if (x.coords && x.coords.length) {
          const c = x.coords[0];
          const b = el('button', '', '复制坐标 ' + numStr(c[0]) + ', ' + numStr(c[1]));
          b.addEventListener('click', () => copyText(numStr(c[0]) + ' ' + numStr(c[1]), b));
          bar.appendChild(b);
        }
        it.appendChild(bar);
      }
      return it;
    };

    let chanInit = false;
    const paintChan = (anchor) => {
      // 不在频道页：这栏只留一张提示卡，点一下就把频道页打开
      if (!ON_CHAN) {
        feed1.textContent = '';
        const hint = el('div', 'empty');
        hint.textContent = '频道情报只能在本频道页取到。\n点这里打开：pd.qq.com/g/Minecraft3c3u';
        hint.style.cursor = 'pointer';
        hint.addEventListener('click', () => { try { window.open(CHAN_URL, '_blank'); } catch (e) {} });
        feed1.appendChild(hint);
        $('#c1st').textContent = '频道 · 需频道页';
        $('#c1clr').style.display = 'none';
        return;
      }
      const h0 = feed1.scrollHeight, t0 = feed1.scrollTop;
      const atBottom = h0 - t0 - feed1.clientHeight < 24;   // 原本就贴在底部（看最新）
      feed1.textContent = '';
      const oldTs = chan.length ? chan[chan.length - 1].ts : 0;
      // 顶行只说三件事：正在加载 / 真的到头了 / 已暂停（空列表时才提「点开始」）；其余时候整行不占位置
      const head = chanEnd ? '这里已经到头了'
        : (liveOn ? (chanLoading ? '加载中…' : '')
          : (chan.length ? '' : '已暂停，点「开始」继续'));
      const top = el('div', 'top' + (chanEnd || !liveOn ? ' blank' : ' act'), head);
      if (!head) top.style.display = 'none';
      if (liveOn) top.addEventListener('click', () => {
        if (chanEnd) { chanEnd = false; }     // 到头了也给一次重试机会
        more();
      });
      feed1.appendChild(top);
      // 时间从旧到新：最上面最旧，越往下越新；往上滑＝加载更旧的
      if (chan.length) chan.slice().reverse().forEach((x) => feed1.appendChild(cardPost(x)));
      if (!chanInit) {
        chanInit = true;
        feed1.scrollTop = feed1.scrollHeight;       // 第一次画：直接停在最新那条
      } else if (anchor) {
        if (t0 < 10) {
          feed1.scrollTop = 0;                          // 本来就贴在顶部：停在顶上，接着往上翻
        } else if (atBottom) {
          feed1.scrollTop = feed1.scrollHeight;         // 本来就贴在底部：继续跟着最新
        } else {
          feed1.scrollTop = feed1.scrollHeight - h0 + t0;   // 在中间：位置不动，补回新增高度
        }
      }
      $('#c1st').textContent = '频道 · ' + chan.length + ' 条';
      $('#c1clr').style.display = chan.length ? '' : 'none';
      $('#c1st').title = (chanPageN ? '页面 ' + chanPageN + ' 条' : '') +
        (oldTs ? ' · 最早 ' + fmt(new Date(oldTs)) : '');
    };

    const more = async () => {
      if (moreBusy || !liveOn) return;
      moreBusy = true;
      const say = (msg) => {
        const t = feed1.querySelector('.top');
        if (!t) return;
        t.textContent = msg;
        t.style.display = msg ? '' : 'none';
      };
      say('加载中…');
      let added = 0;
      try { added = await chanMore(say, { force: true }); } catch (e) {}
      moreBusy = false;
      paintChan(true);
      // 列表还没满一屏时接着补，直到能滚或到头
      if (!chanEnd && liveOn && feed1.scrollHeight <= feed1.clientHeight + 8) setTimeout(() => more(), 80);
    };

    // 滚轮/触摸往上推、或者滚到顶，都直接翻，不用非点那行小字
    feed1.addEventListener('wheel', (e) => {
      if (!liveOn || moreBusy) return;
      if (e.deltaY < 0 && feed1.scrollTop <= 4) {
        e.preventDefault();
        if (chanEnd) { chanEnd = false; }   // 到底了也能再试
        more();
      }
    }, { passive: false });
    feed1.addEventListener('touchstart', (e) => {
      feed1.__y = e.touches && e.touches[0] ? e.touches[0].clientY : 0;
    }, { passive: true });
    feed1.addEventListener('touchmove', (e) => {
      if (!liveOn || moreBusy || !feed1.__y) return;
      const y = e.touches && e.touches[0] ? e.touches[0].clientY : 0;
      if (y - feed1.__y > 24 && feed1.scrollTop <= 4) {
        feed1.__y = y;
        if (chanEnd) { chanEnd = false; }
        more();
      }
    }, { passive: true });
    feed1.addEventListener('scroll', () => {
      if (!liveOn || moreBusy) return;
      if (feed1.scrollTop < 60 && !chanEnd) more();
    });

    /* ---------------- 聊天列表（记录就在框里，旧在上、新在下） ---------------- */
    let chatInit = false;
    const CHAT_SHOW_MAX = 200;

    const cardChat = (x) => {
      const it = el('div', 'it');
      const h = el('div', 'ih');
      h.appendChild(el('b', '', x.name || '匿名'));
      h.appendChild(el('span', 'tm', tshort(x.ts)));
      h.appendChild(el('span', 'sc', String(x.score)));
      const dl = el('span', 'dl', '×');
      dl.title = '删除这条（以后收到也不再显示）';
      dl.addEventListener('click', (e) => {
        e.stopPropagation();
        chatDel(x.k);
        paintChat();
      });
      h.appendChild(dl);
      it.appendChild(h);
      it.appendChild(el('div', 'tx', x.text || ''));
      if (x.coords && x.coords.length) {
        const c = x.coords[0];
        const bar = el('div', 'ia');
        const b = el('button', '', '复制坐标 ' + numStr(c[0]) + ', ' + numStr(c[1]));
        b.addEventListener('click', () => copyText(numStr(c[0]) + ' ' + numStr(c[1]), b));
        bar.appendChild(b);
        it.appendChild(bar);
      }
      return it;
    };

    const paintChat = () => {
      const h0 = feed2.scrollHeight, t0 = feed2.scrollTop;
      const atBottom = h0 - t0 - feed2.clientHeight < 24;
      feed2.textContent = '';
      // 记录直接长在框里，不另开抽屉：按时间旧在上、新在下
      const all = clogGet().filter((r) => !chatKill.has(r.k));
      const sorted = all.slice().sort((a, b) => a.ts - b.ts);   // 旧→新
      const items = sorted.slice(-CHAT_SHOW_MAX);
      if (items.length) {
        items.forEach((x) => feed2.appendChild(cardChat(x)));
        if (!chatInit) { chatInit = true; feed2.scrollTop = feed2.scrollHeight; }  // 首次打开停在最新
        else if (atBottom) feed2.scrollTop = feed2.scrollHeight;                  // 原本贴着底部就跟着最新
        else feed2.scrollTop = t0;                                               // 正在看旧的：位置不动
      } else if (!chatOn) {
        feed2.appendChild(el('div', 'empty', '已暂停，点「开始」继续'));
      }
      $('#c2st').textContent = '聊天 · ' + all.length + ' 条';
      $('#c2clr').style.display = all.length ? '' : 'none';
    };

    // 清空聊天这栏的所有记录（连本地存档一起清）
    $('#c2clr').addEventListener('click', (e) => {
      e.stopPropagation();
      clogSet([]);
      chatInit = false;
      paintChat();
      setSt(2, '聊天记录已清空');
    });

    /* ---------------- 监听状态 ---------------- */
    liveUiState = () => {
      $('#d1').classList.toggle('on', liveOn);
      $('#d2').classList.toggle('on', chatOn);
      const a = $('#lvsw');
      if (!ON_CHAN) { a.textContent = '去频道页'; a.style.color = '#6fb4ff'; }
      else {
        a.textContent = liveOn ? '暂停' : '开始';
        a.style.color = liveOn ? '#8d9096' : '#6fb4ff';
      }
      const c = $('#chsw');
      c.textContent = chatOn ? '暂停' : '开始';
      c.style.color = chatOn ? '#8d9096' : '#6fb4ff';
    };
    chanUi = (n) => {
      paintChan(true);
      if (folded) {
        liveUnread += (n || 1);
        $('#ttl').textContent = '3C3U情报站 · ' + liveUnread + ' 新';
      }
    };
    liveUiChat = () => { paintChat(); };
    // 翻页途中只重画频道列表（不碰未读角标），让结果边翻边出现
    chanTick = () => paintChan(true);

    // 清空频道这栏已经筛好的记录（连本地缓存一起删，刷新不会再冒出来）
    $('#c1clr').addEventListener('click', (e) => {
      e.stopPropagation();
      chan.length = 0;
      try { chanSeen.clear(); } catch (err) {}
      chanPageN = 0; chanEnd = false; chanInit = false;
      try { STORE.set(CHAN_KEY, []); } catch (err) { try { localStorage.removeItem(CHAN_KEY); } catch (e2) {} }
      paintChan(false);
      setSt(1, '频道记录已清空');
    });

    $('#lvsw').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!ON_CHAN) {          // 别的网页上按「去频道页」：直接开新标签页过去
        try { window.open(CHAN_URL, '_blank'); } catch (err) {}
        setSt(1, '频道情报要在 ' + CHAN_URL + ' 页面才能取到（已帮你打开）');
        return;
      }
      if (liveOn) { liveStop(); setSt(1, '已暂停'); }
      else { liveStart(); setSt(1, ''); }
      paintChan(false);          // 顶部提示跟着变：暂停后不再提示「上滑加载」
    });

    // 点最底下那行版本号 = 复制自检信息，出问题直接把它发给我
    $('#ft').addEventListener('click', (e) => {
      e.stopPropagation();
      if (e.target && e.target.id === 'upd') return;      // 右边的「检查更新」自己处理
      let t = '';
      try { t = JSON.stringify(selfReport(), null, 1); } catch (err) { t = '自检失败：' + err; }
      copyText(t, null, true);
      const ftx = $('#ftx');
      if (!ftx) return;
      const old = ftx.innerHTML;
      ftx.textContent = '自检信息已复制，粘贴发给作者即可';
      setTimeout(() => { ftx.innerHTML = old; }, 2600);
    });

    // 版本号右边「检查更新」：拉线上脚本比 @version，多个源取最高
    const updEl = $('#upd');
    const verOf = (t) => { const m = /@version\s+([0-9.]+)/.exec(t || ''); return m ? m[1] : ''; };
    const verGt = (a, b) => {
      const x = String(a).split('.'), y = String(b).split('.');
      for (let i = 0; i < 3; i++) {
        const p = +x[i] || 0, q = +y[i] || 0;
        if (p !== q) return p > q;
      }
      return false;
    };
    const grab = (u) => Promise.race([
      fetch(u, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : '')).catch(() => ''),
      new Promise((res) => setTimeout(() => res(''), 6000))
    ]);
    let updBusy = false;
    updEl.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (updBusy) return;
      updBusy = true;
      updEl.classList.remove('dim');
      updEl.textContent = '检查中…';
      let best = '';
      try {
        const all = await Promise.all(UPD_URLS.map(grab));
        all.forEach((t) => {
          const v = verOf(t);
          if (v && (!best || verGt(v, best))) best = v;
        });
      } catch (err) {}
      if (!best) {
        updEl.textContent = '检查失败，稍后再试';
        updEl.classList.add('dim');
      } else if (verGt(best, VER)) {
        updEl.textContent = '有新版 v' + best + (HAS_GM ? '，去油猴点「检查更新」' : '，刷新后重开书签');
      } else {
        updEl.textContent = '已是最新版本';
        updEl.classList.add('dim');
      }
      updEl.title = '点一下重新检查';
      updBusy = false;
    });

    // 聊天单独一个开关：只是不抓 3c3u.info，频道那边照常
    $('#chsw').addEventListener('click', (e) => {
      e.stopPropagation();
      if (chatOn) { chatHalt(); setSt(2, '已暂停'); }
      else { chatGo(); setSt(2, ''); }
      paintChat();
    });

    /* ---------------- 拖动：按住标题栏挪走整块面板（收起成一条时也能拖） ---------------- */
    const placePos = (l, t, save) => {
      const w = host.offsetWidth || 360, h = host.offsetHeight || 40;
      const mx = Math.max(0, window.innerWidth - w - 2);
      const mt = Math.max(0, window.innerHeight - h - 2);
      l = Math.round(Math.min(Math.max(2, l), mx));
      t = Math.round(Math.min(Math.max(2, t), mt));
      host.style.right = 'auto';
      host.style.bottom = 'auto';
      host.style.left = l + 'px';
      host.style.top = t + 'px';
      if (save) setPref({ pos: { l: l, t: t } });
    };
    const reclamp = () => {
      if (!host.style.left) return;
      const r = host.getBoundingClientRect();
      placePos(r.left, r.top, false);
    };

    let hdDragged = false;
    (() => {
      const hd = $('#hd');
      let on = false, moved = false, px = 0, py = 0, ol = 0, ot = 0;
      hd.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const r = host.getBoundingClientRect();
        on = true; moved = false;
        px = e.clientX; py = e.clientY; ol = r.left; ot = r.top;
        hd.classList.add('drag');
        try { hd.setPointerCapture(e.pointerId); } catch (err) {}
      });
      hd.addEventListener('pointermove', (e) => {
        if (!on) return;
        const dx = e.clientX - px, dy = e.clientY - py;
        if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
        moved = true;
        placePos(ol + dx, ot + dy, false);
      });
      const end = (e) => {
        if (!on) return;
        on = false;
        hd.classList.remove('drag');
        try { hd.releasePointerCapture(e.pointerId); } catch (err) {}
        if (!moved) return;
        const r = host.getBoundingClientRect();
        placePos(r.left, r.top, true);
        hdDragged = true;   // 松手后浏览器还会补一个 click，别让它被当成「收起」
      };
      hd.addEventListener('pointerup', end);
      hd.addEventListener('pointercancel', end);
      // 记住上次拖到的位置
      const p = pref().pos;
      if (p && typeof p.l === 'number' && typeof p.t === 'number') placePos(p.l, p.t, false);
      window.addEventListener('resize', reclamp);
    })();

    // 收起 / 展开
    let folded = false;

    $('#hd').addEventListener('click', (e) => {
      if (e.target.id === 'lvsw') return;
      if (hdDragged) { hdDragged = false; return; }
      if (e.detail > 1) return;
      folded = !folded;
      $('#box').classList.toggle('hid', folded);
      $('#fold').textContent = folded ? '展开' : '收起';
      if (folded) {
        $('#ttl').textContent = liveUnread ? '3C3U情报站 · ' + liveUnread + ' 新' : '3C3U情报站';
      } else {
        liveUnread = 0;
        $('#ttl').textContent = '3C3U情报站';
      }
      // 收起/展开会改高度，贴边时把面板拉回可视区
      reclamp();
    });

    /* ---------------- 导出 ---------------- */
    let busy1 = false, busy2 = false;

    $('#go1').addEventListener('click', async () => {
      if (busy1) return;
      if (!ON_CHAN) {
        setSt(1, '频道情报要在 ' + CHAN_URL + ' 页面才能导出');
        paintChan(false);
        return;
      }
      let dir = null;
      if (fmt1 === 'dir') {
        if (!window.showDirectoryPicker) { setSt(1, '浏览器不支持，请选择其它格式'); return; }
        try { dir = await window.showDirectoryPicker({ mode: 'readwrite' }); }
        catch (e) { setSt(1, '已取消'); return; }
      }
      busy1 = true;
      const btn = $('#go1');
      btn.disabled = true;
      btn.textContent = '处理中…';
      try {
        const r = await exportChan(mode1, fmt1, vf.checked, (m) => setSt(1, m), dir);
        setSt(1, '已导出：' + r.name + '\n' + r.n + ' 条' +
          (r.img ? ' · 图 ' + r.img : '') + (r.frame ? ' · 抽帧 ' + r.frame : '') +
          (r.size ? ' · ' + (r.size / 1048576).toFixed(2) + ' MB' : ''));
      } catch (e) {
        setSt(1, '失败：' + (e && e.message ? e.message : e));
      } finally {
        busy1 = false;
        btn.disabled = false;
        btn.textContent = '导出';
      }
    });

    $('#go2').addEventListener('click', async () => {
      if (busy2) return;
      busy2 = true;
      const btn = $('#go2');
      btn.disabled = true;
      btn.textContent = '处理中…';
      try {
        const r = await exportChat(fmt2, {
          scope: scope2,
          from: scope2 === 'custom' && cf.value ? new Date(cf.value).getTime() : 0,
          to: scope2 === 'custom' && ct.value ? new Date(ct.value).getTime() : null
        }, (m) => setSt(2, m));
        setSt(2, '已导出：' + r.name + '\n记到 ' + r.total + ' 条 · 命中 ' + r.n + ' 段' +
          (r.size ? ' · ' + (r.size / 1048576).toFixed(2) + ' MB' : ''));
      } catch (e) {
        setSt(2, '失败：' + (e && e.message ? e.message : e));
      } finally {
        busy2 = false;
        btn.disabled = false;
        btn.textContent = '导出';
      }
    });

    /* ---------------- 关键词库（频道 / 聊天 各一套白黑名单） ---------------- */
    const kwSt = $('#kw-st');
    const kwSay = (t) => { kwSt.textContent = t || ''; };
    const KW_NAME = { c: '频道', h: '聊天' };

    // 一张表 = 面板元素 + 作用域 + 白/黑
    const KW_TBL = [
      { ta: $('#kw1-w'), edit: $('#kw1-w-e'), exp: $('#kw1-w-x'), imp: $('#kw1-w-i'), rst: $('#kw1-w-r'), scope: 'c', kind: 'w' },
      { ta: $('#kw1-b'), edit: $('#kw1-b-e'), exp: $('#kw1-b-x'), imp: $('#kw1-b-i'), rst: $('#kw1-b-r'), scope: 'c', kind: 'b' },
      { ta: $('#kw2-w'), edit: $('#kw2-w-e'), exp: $('#kw2-w-x'), imp: $('#kw2-w-i'), rst: $('#kw2-w-r'), scope: 'h', kind: 'w' },
      { ta: $('#kw2-b'), edit: $('#kw2-b-e'), exp: $('#kw2-b-x'), imp: $('#kw2-b-i'), rst: $('#kw2-b-r'), scope: 'h', kind: 'b' }
    ];
    const kwKeyOf = (t) => KW_KEY[t.scope][t.kind];
    const kwLabel = (t) => KW_NAME[t.scope] + (t.kind === 'b' ? '黑名单' : '白名单');

    const kwFill = (t) => { t.ta.value = kwRaw(t.scope, t.kind); };
    KW_TBL.forEach(kwFill);

    const kwSave = (t, txt) => {
      const patch = {};
      patch[kwKeyOf(t)] = txt;
      setPref(patch);
      kwReset(t.scope);
      t.ta.value = kwRaw(t.scope, t.kind);
    };

    KW_TBL.forEach((t) => {
      let editing = false;

      // 编辑 → 保存
      t.edit.addEventListener('click', () => {
        if (!editing) {
          editing = true;
          t.ta.readOnly = false;
          t.ta.focus();
          t.ta.setSelectionRange(t.ta.value.length, t.ta.value.length);
          t.edit.textContent = '保存';
          kwSay('正在编辑' + kwLabel(t) + '，改完点「保存」生效。');
          return;
        }
        const items = parseKW(t.ta.value);
        if (!items.length) { kwSay('内容为空或全部是注释行，未保存。'); return; }
        editing = false;
        t.ta.readOnly = true;
        t.edit.textContent = '编辑';
        kwSave(t, t.ta.value);
        kwSay(kwLabel(t) + '已保存 ' + items.length + ' 个词，此后按新词表判定；已收录的记录不变。');
      });

      // 导出 TXT：把当前这份词表存成文件，改完还能导回来
      t.exp.addEventListener('click', () => {
        const name = '3C3U-' + KW_NAME[t.scope] + (t.kind === 'b' ? '-黑名单' : '-白名单') + '.txt';
        const head = '# 3C3U情报站 · ' + kwLabel(t) + '\n' +
          '# 每行一条；一行内可用英文逗号、中文逗号、顿号或空格分隔多个词；以 # 开头的整行为注释\n' +
          (t.kind === 'b' ? '# 词条一经出现即整条排除，不参与计分\n'
            : '# 词后可用 =数字 指定权重，未标注者按 5 分计\n');
        const blob = new Blob([head + t.ta.value.replace(/\s+$/, '') + '\n'], { type: 'text/plain;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        kwSay('已导出「' + name + '」，改完再用「导入」放回来。');
      });

      // 导入 TXT → 直接生效
      t.imp.addEventListener('click', () => {
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = '.txt,text/plain';
        inp.style.display = 'none';
        document.body.appendChild(inp);
        inp.addEventListener('change', () => {
          const f = inp.files && inp.files[0];
          if (!f) { inp.remove(); return; }
          const fr = new FileReader();
          fr.onload = () => {
            const txt = String(fr.result || '');
            const items = parseKW(txt);
            if (!items.length) {
              kwSay('「' + f.name + '」里没有读到词条（空文件或全是注释）。');
            } else {
              editing = false;
              t.ta.readOnly = true;
              t.edit.textContent = '编辑';
              kwSave(t, txt.trim());
              kwSay('已从「' + f.name + '」导入 ' + items.length + ' 个词到' + kwLabel(t) + '并生效。');
            }
            inp.remove();
          };
          fr.onerror = () => { kwSay('读取文件失败。'); inp.remove(); };
          fr.readAsText(f, 'utf-8');
        });
        inp.click();
      });

      // 恢复默认（内置词库）
      t.rst.addEventListener('click', () => {
        editing = false;
        t.ta.readOnly = true;
        t.edit.textContent = '编辑';
        kwSave(t, '');
        kwSay('已恢复内置' + kwLabel(t) + '。');
      });
    });

    /* ---------------- 自己接 AI（可选） ---------------- */
    const AI_KEY = 'i3c_aikey_v1';
    const aiBase = $('#ai-base'), aiModel = $('#ai-model'), aiKey = $('#ai-key');
    const aiGo = $('#ai-go'), aiOut = $('#ai-out'), aiSt = $('#ai-st');
    const aiCfg = p0.ai || {};
    aiBase.value = aiCfg.base || '';
    aiModel.value = aiCfg.model || '';
    try { aiKey.value = STORE.get(AI_KEY, '') || ''; } catch (e) {}
    const saveAI = () => setPref({ ai: { base: aiBase.value.trim(), model: aiModel.value.trim() } });
    [aiBase, aiModel].forEach((x) => x.addEventListener('change', saveAI));
    aiKey.addEventListener('change', () => {
      try { STORE.set(AI_KEY, aiKey.value.trim()); } catch (e) {}
    });

    const AI_SYS = '你是 Minecraft 服务器情报分析助手。用户会给你一份服务器里筛出来的情报列表（帖子 + 聊天）。' +      '请按「值不值得专门跑一趟」排序，逐条说明理由：物资价值、是否可能已被掏空、距离/风险、建议带什么。' +
      '坐标必须原样照抄，不许编造或推算；信息不足就写「需人工确认」。中文回答，控制在 15 行以内。';

    const aiText = () => {
      const rows = []
        .concat(chan.map((x) => ({ ...x, kind: '帖子' })))
        .concat(live.filter((x) => x.src === 'chat').map((x) => ({ ...x, kind: '聊天' })))
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 40);
      return rows.map((x, i) => {
        const d = tshort(x.ts);
        const c = x.coords && x.coords.length
          ? x.coords.map((y) => numStr(y[0]) + ',' + numStr(y[1])).join(' / ') : '无';
        return [i + 1, x.kind, x.name || '匿名', d, x.score, c,
          String(x.text || '').replace(/\s+/g, ' ').slice(0, 200)].join(' | ');
      }).join('\n');
    };

    const gmPost = (url, headers, data, ms) => new Promise((res, rej) => {
      GM_xmlhttpRequest({
        method: 'POST', url, headers, data, timeout: ms || 90000,
        onload: (r) => res({ status: r.status, text: r.responseText || '' }),
        onerror: () => rej(new Error('请求未发出（地址错误、被墙或被挡）')),
        ontimeout: () => rej(new Error('超时'))
      });
    });

    const callAI = async () => {
      const base = aiBase.value.trim().replace(/\/+$/, '');
      const model = aiModel.value.trim();
      if (!base || !model) throw new Error('请先填写接口地址和模型名');
      const txt = aiText();
      if (!txt) throw new Error('列表为空');
      const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
      const headers = { 'content-type': 'application/json' };
      const key = aiKey.value.trim();
      if (key) headers.authorization = 'Bearer ' + key;
      const body = JSON.stringify({
        model,
        messages: [
          { role: 'system', content: AI_SYS },
          { role: 'user', content: '以下是当前的情报列表：\n' + txt }
        ],
        temperature: 0.3,
        stream: false
      });
      let r;
      if (HAS_GM) {
        r = await gmPost(url, headers, body, 90000);
      } else {
        const resp = await fetch(url, { method: 'POST', headers, body });
        r = { status: resp.status, text: await resp.text() };
      }
      let js = null;
      try { js = JSON.parse(r.text); } catch (e) {}
      if (r.status < 200 || r.status >= 300) {
        const msg = (js && js.error && (js.error.message || js.error)) ||
          String(r.text || '').slice(0, 160) || ('HTTP ' + r.status);
        throw new Error('接口回 ' + r.status + '：' + msg);
      }
      const out = js && js.choices && js.choices[0] &&
        js.choices[0].message && js.choices[0].message.content;
      if (!out) throw new Error('未拿到内容：' + String(r.text || '').slice(0, 160));
      return String(out).trim();
    };

    aiGo.addEventListener('click', async () => {
      if (aiGo.disabled) return;
      aiGo.disabled = true;
      aiOut.style.display = 'none';
      aiSt.textContent = '问 AI 中，等它回…';
      try {
        const txt = await callAI();
        aiOut.textContent = txt;
        aiOut.style.display = 'block';
        aiSt.textContent = '点结果可复制';
      } catch (e) {
        const m = e && e.message ? e.message : String(e);
        aiSt.textContent = '失败：' + m +
          (/fetch|Failed|NetworkError|跨域|CORS/i.test(m) && !HAS_GM
            ? '（书签版受跨域限制，换用油猴版或填写一个允许跨域的地址）' : '');
      } finally {
        aiGo.disabled = false;
      }
    });

    aiOut.addEventListener('click', () => {
      const t = aiOut.textContent;
      if (!t) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(t).then(() => { aiSt.textContent = '已复制到剪贴板'; }, () => {});
      }
    });

    /* ---------------- 起跑 ---------------- */
    chanBoot();
    liveBoot();
    chatKillBoot();
    // 频道那路只在频道页起；别的网页上 liveOn 保持 false，只跑 3c3u.info
    if (ON_CHAN && p0.live !== false) liveStart();
    if (p0.chat !== false) chatGo();      // 聊天流单独起，和频道互不影响
    paintChan();
    paintChat();
    liveUiState();
    // 首屏拉完如果还不够一屏，主动补一页，省得用户看不出这里能往上翻
    setTimeout(() => {
      try { if (liveOn && !chanEnd && feed1.scrollHeight <= feed1.clientHeight + 8) more(); } catch (e) {}
    }, 8000);
    setSt(1, ON_CHAN ? (liveOn ? '' : '已暂停') : '频道情报需在频道页使用，本页只有 3c3u.info');
    setSt(2, chatOn ? '' : '已暂停');

    // 调试入口（加 ?i3cdebug=1 才暴露，供自动化测试与排错）
    if (DEBUG) {
      window.__i3c = {
        VER, CFG, chan, chanEnd, chanMore, bootstrap, pullOlder, piniaFeed, chanAddFeeds, chanBoot,
        pref, setPref, chatStore, chatStart, chatStop, chatSegments, chatFlush, cleanMCText,
        live, liveBoot, livePush, liveJudge, liveRender: paintChat,
        chanRender: paintChan, pollBoards, liveStart, liveStop, chatGo, chatHalt, syncStream,
        clogGet, clogSet, SESS, isChatOn: () => chatOn, isLiveOn: () => liveOn,
        kwGet, parseKW, scoreText, kwRaw, kwReset,
        callAI, aiText, exportChan, exportChat, zipBlob, docxBlob, paintChanNow: paintChan,
      isChanLoading: () => chanLoading, chanBusyAt: () => chanBusyAt
      };
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initUI);
  } else {
    initUI();
  }
  // 关页/切后台前把攒着的聊天落盘，别丢
  window.addEventListener('pagehide', () => { try { chatFlush(); } catch (e) {} });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { try { chatFlush(); } catch (e) {} }
  });
})();