/*
 * 霓虹跃迁 · 核心逻辑 v2
 * ---------------------------------------------------------------
 * v2 新增：
 *   - 可变跳跃高度：按下起跳，松手切短（点一下小跳，按住大跳）
 *   - 障碍分档：低 / 中 / 高 / 宽 / 上下浮动
 *   - 能量晶体 + 护盾（每 10 颗晶体获得一次护盾）
 *   - 无尽模式（速度随距离提升）
 *
 * 仍然是纯逻辑、固定步长、种子化、可回放校验。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.GameCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* ============================ 常量 ============================ */

  var WORLD_W = 375;
  var GROUND_MARGIN = 127;
  var DT = 1 / 60;
  var GRAVITY = 1800;
  var JUMP_V = 640;          // 满蓄力起跳速度
  var JUMP_CUT = 400;        // 提前松手时保留的上升速度
  var BUFFER_TIME = 0.12;
  var INVULN_TIME = 1.15;
  var PLAYER_R = 13;
  var PLAYER_X = 64;
  var METER = 20;
  var MAX_INPUTS = 4000;
  var MAX_STEPS = 60 * 600;
  var SHIELD_EVERY = 10;     // 每收集 10 颗晶体获得护盾

  var SAVE_SCHEMA = 3;
  var SAVE_SALT = "neon-leap::save::v3::2026";
  var LEVEL_COUNT = 12;

  var DAILY_LEVEL = {
    index: -2,
    n: 0,
    name: "每日挑战",
    target: 120,
    speed: 240,
    gap: 1.15,
    tier: 3
  };

  var SKINS = [
    { id: "cyan",     name: "霓虹青",  desc: "默认皮肤", c1: "#b9f6ff", c2: "#22e0ff", c3: "#0b85a8", glow: "rgba(34,224,255,0.95)",  trail: "#22e0ff", ring: "rgba(34,224,255,0.35)" },
    { id: "sunset",   name: "落日橙",  desc: "通关第 3 关解锁", c1: "#fff3c4", c2: "#ff9f43", c3: "#b03a00", glow: "rgba(255,159,67,0.95)",  trail: "#ff9f43", ring: "rgba(255,159,67,0.35)" },
    { id: "mint",     name: "薄荷绿",  desc: "累计 100 颗晶体解锁", c1: "#e6fffa", c2: "#31d07a", c3: "#0b6b45", glow: "rgba(49,208,122,0.95)",  trail: "#31d07a", ring: "rgba(49,208,122,0.35)" },
    { id: "violet",   name: "紫罗兰",  desc: "无尽模式 150 米解锁", c1: "#f0e6ff", c2: "#a06bff", c3: "#4b1d99", glow: "rgba(160,107,255,0.95)", trail: "#a06bff", ring: "rgba(160,107,255,0.35)" },
    { id: "obsidian", name: "黑曜",    desc: "通关全部 12 关解锁", c1: "#c7d3df", c2: "#39424f", c3: "#05080f", glow: "rgba(154,167,181,0.85)", trail: "#9aa7b5", ring: "rgba(154,167,181,0.35)" },
    { id: "stardust", name: "星尘",    desc: "12 关全部三星解锁", c1: "#ffffff", c2: "#ffd166", c3: "#a86b00", glow: "rgba(255,209,102,0.95)", trail: "#ffd166", ring: "rgba(255,209,102,0.4)" }
  ];

  var LEVEL_NAMES = [
    "启程", "霓虹初现", "逆风", "光速边缘",
    "脉冲", "磁暴", "断层", "引力井",
    "超频", "临界", "星火", "终点线"
  ];

  var ENDLESS_LEVEL = {
    index: -1,
    n: 0,
    name: "无尽",
    target: Infinity,
    speed: 200,
    gap: 1.25,
    tier: 1
  };

  /* ============================ 工具 ============================ */

  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fnv1a(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  /* ============================ 关卡 ============================ */

  var LEVELS = (function () {
    var out = [];
    for (var i = 0; i < LEVEL_COUNT; i++) {
      out.push({
        index: i,
        n: i + 1,
        name: LEVEL_NAMES[i],
        target: 50 + i * 15,
        speed: 205 + i * 11,
        gap: 1.25 - i * 0.02,
        // 1: 只出普通障碍；2: 更容易出高/宽障碍；3: 加入浮动障碍
        tier: i < 4 ? 1 : (i < 8 ? 2 : 3)
      });
    }
    return out;
  })();

  function levelAt(index) {
    return LEVELS[clamp(index | 0, 0, LEVELS.length - 1)];
  }

  /* ============================ 一局 ============================ */

  function computeGap(s) {
    var base = s.endless
      ? Math.max(1.02, 1.25 - (s.worldX / 1200) * 0.03)
      : s.level.gap;
    return s.speed * base * (0.9 + s.rng() * 0.2);
  }

  function createSession(levelIndex, seed, groundY, mode, day) {
    var endless = mode === "endless";
    var daily = mode === "daily";
    var g = typeof groundY === "number" ? groundY : 540;
    var lv = endless ? ENDLESS_LEVEL : (daily ? DAILY_LEVEL : levelAt(levelIndex));

    var s = {
      mode: daily ? "daily" : (endless ? "endless" : "level"),
      endless: endless,
      daily: daily,
      day: typeof day === "string" ? day : "",
      levelIndex: (endless || daily) ? -1 : lv.index,
      level: lv,
      seed: (seed >>> 0) || 1,
      groundY: g,
      rng: mulberry32(seed),
      steps: 0,
      worldX: 0,
      targetX: endless ? Infinity : lv.target * METER,
      speed: lv.speed,
      playerY: g - PLAYER_R,
      vy: 0,
      onGround: true,
      jumping: false,
      buffer: 0,
      invuln: 0.7,
      obstacles: [],
      crystals: [],
      spawnAcc: 0,
      nextGap: 250,
      hearts: 3,
      combo: 0,
      bestCombo: 0,
      perfect: 0,
      crystalCount: 0,
      crystalScore: 0,
      shield: false,
      score: 0,
      over: false,
      win: false,
      inputs: [],
      events: []
    };
    return s;
  }

  /* ---------------- 输入 ---------------- */

  function press(s) {
    if (!s || s.over) return false;
    if (s.inputs.length >= MAX_INPUTS) return false;
    s.inputs.push({ step: s.steps, a: "down" });
    if (s.onGround) {
      startJump(s);
    } else {
      s.buffer = BUFFER_TIME;
    }
    return true;
  }

  function release(s) {
    if (!s || s.over) return false;
    if (s.inputs.length >= MAX_INPUTS) return false;
    s.inputs.push({ step: s.steps, a: "up" });
    // 松手时把上升速度砍半：点一下是小跳，按住是大跳
    if (s.jumping) s.vy *= 0.5;
    s.jumping = false;
    return true;
  }

  function startJump(s) {
    s.vy = -JUMP_V;
    s.onGround = false;
    s.jumping = true;
    s.buffer = 0;
    s.events.push({ type: "jump", x: PLAYER_X, y: s.playerY, power: 1 });
  }

  /* ---------------- 生成 ---------------- */

  function spawnObstacle(s) {
    var tier = s.endless
      ? Math.min(3, 1 + Math.floor(s.worldX / 1500))
      : s.level.tier;
    var kind = "block";
    if (tier >= 3 && s.rng() < 0.34) kind = "mover";

    var w = 26;
    var h;
    var y;
    var heightTag = "mid";

    if (kind === "block") {
      var hr = s.rng();
      if (hr < 0.36) {
        h = 28 + s.rng() * 8;         // 低：轻点就能过
        heightTag = "low";
      } else if (hr < 0.72) {
        h = 46 + s.rng() * 12;        // 中：要跳一下
        heightTag = "mid";
      } else {
        h = 64 + s.rng() * 12;        // 高：必须按住
        heightTag = "high";
      }
      if (s.rng() < 0.18) w = 42;
      y = s.groundY - h;
    } else {
      h = 34;
      heightTag = "mover";
      y = s.groundY - 40;
    }

    var ob = {
      kind: kind,
      tag: heightTag,
      x: WORLD_W + 30,
      w: w,
      h: h,
      y: y,
      baseY: y,
      passed: false,
      dead: false,
      clearMax: -999,
      phase: s.rng() * Math.PI * 2
    };
    s.obstacles.push(ob);

    // 普通障碍上方摆一串弧形晶体，鼓励跳得高一点
    if (kind === "block" && s.rng() < 0.55) {
      for (var i = 0; i < 5; i++) {
        s.crystals.push({
          x: ob.x - 6 + i * 13,
          y: s.groundY - (72 + Math.sin((i / 4) * Math.PI) * 32),
          r: 6,
          gold: i === 2 && s.rng() < 0.45,
          taken: false
        });
      }
    }
  }

  /* ---------------- 一步模拟 ---------------- */

  function step(s) {
    if (!s || s.over) return [];
    var events = s.events;
    events.length = 0;

    if (s.buffer > 0) s.buffer -= DT;

    // 缓冲起跳
    if (s.buffer > 0 && s.onGround) startJump(s);

    // 重力
    s.vy += GRAVITY * DT;
    s.playerY += s.vy * DT;

    var floorY = s.groundY - PLAYER_R;
    if (s.playerY >= floorY) {
      s.playerY = floorY;
      s.vy = 0;
      if (!s.onGround) events.push({ type: "land", x: PLAYER_X, y: floorY });
      s.onGround = true;
      s.jumping = false;
    } else {
      s.onGround = false;
    }

    // 无尽模式：越跑越快
    if (s.endless) {
      s.speed = 200 + Math.min(190, Math.floor(s.worldX / 500) * 10);
    }

    s.worldX += s.speed * DT;
    s.score = Math.floor(s.worldX / METER) + s.perfect * 3 + s.crystalScore;

    // 生成
    s.spawnAcc += s.speed * DT;
    var guard = 0;
    while (s.spawnAcc >= s.nextGap && guard++ < 4) {
      s.spawnAcc -= s.nextGap;
      spawnObstacle(s);
      s.nextGap = computeGap(s);
    }

    var i, ob;
    // 障碍移动 + 浮动
    for (i = 0; i < s.obstacles.length; i++) {
      ob = s.obstacles[i];
      ob.x -= s.speed * DT;
      if (ob.kind === "mover") {
        var g2 = 8 + 54 * (0.5 + 0.5 * Math.sin(ob.phase + s.worldX * 0.016));
        ob.y = s.groundY - g2 - ob.h;
      }
    }

    // 碰撞
    for (i = 0; i < s.obstacles.length; i++) {
      ob = s.obstacles[i];
      if (ob.dead) continue;

      var cx = clamp(PLAYER_X, ob.x, ob.x + ob.w);
      var cy = clamp(s.playerY, ob.y, ob.y + ob.h);
      var dx = PLAYER_X - cx;
      var dy = s.playerY - cy;
      var hit = dx * dx + dy * dy < PLAYER_R * PLAYER_R;

      if (hit && s.invuln <= 0) {
        if (s.shield) {
          s.shield = false;
          s.invuln = 0.9;
          ob.dead = true;
          events.push({ type: "shield", x: PLAYER_X, y: s.playerY });
        } else {
          s.hearts -= 1;
          s.combo = 0;
          s.invuln = INVULN_TIME;
          ob.dead = true;
          events.push({ type: "hit", x: PLAYER_X, y: s.playerY });
          if (s.hearts <= 0) {
            s.hearts = 0;
            s.over = true;
            s.win = false;
          }
        }
      }

      if (ob.x < PLAYER_X + PLAYER_R && ob.x + ob.w > PLAYER_X - PLAYER_R) {
        var clearance = ob.y - (s.playerY + PLAYER_R);
        if (clearance > ob.clearMax) ob.clearMax = clearance;
      }

      if (!ob.dead && !ob.passed && ob.x + ob.w < PLAYER_X - PLAYER_R) {
        ob.passed = true;
        s.combo += 1;
        if (s.combo > s.bestCombo) s.bestCombo = s.combo;
        if (ob.clearMax > 34) {
          s.perfect += 1;
          events.push({ type: "perfect", x: PLAYER_X, y: s.playerY });
        } else {
          events.push({ type: "clear", x: PLAYER_X, y: s.playerY });
        }
      }
    }

    // 晶体
    for (i = 0; i < s.crystals.length; i++) {
      var cr = s.crystals[i];
      if (cr.taken) continue;
      cr.x -= s.speed * DT;
      var ddx = PLAYER_X - cr.x;
      var ddy = s.playerY - cr.y;
      if (ddx * ddx + ddy * ddy < (cr.r + PLAYER_R) * (cr.r + PLAYER_R)) {
        cr.taken = true;
        s.crystalCount += 1;
        s.crystalScore += cr.gold ? 5 : 2;
        events.push({ type: "crystal", x: cr.x, y: cr.y, gold: !!cr.gold });
        if (s.crystalCount % SHIELD_EVERY === 0) {
          s.shield = true;
          events.push({ type: "shieldGet", x: PLAYER_X, y: s.playerY });
        }
      }
    }

    // 清理
    if (s.obstacles.length && s.obstacles[0].x + s.obstacles[0].w < -40) {
      var keep = [];
      for (i = 0; i < s.obstacles.length; i++) {
        if (s.obstacles[i].x + s.obstacles[i].w > -40) keep.push(s.obstacles[i]);
      }
      s.obstacles = keep;
    }
    if (s.crystals.length && s.crystals[0].x < -30) {
      var keepC = [];
      for (i = 0; i < s.crystals.length; i++) {
        if (s.crystals[i].x > -30 && !s.crystals[i].taken) keepC.push(s.crystals[i]);
      }
      s.crystals = keepC;
    }

    if (!s.endless && !s.over && s.worldX >= s.targetX) {
      s.over = true;
      s.win = true;
      events.push({ type: "win", x: PLAYER_X, y: s.playerY });
    }

    if (s.invuln > 0) s.invuln -= DT;
    s.steps += 1;
    return events;
  }

  /* ============================ 结算记录 ============================ */

  function makeRecord(s) {
    return {
      v: 3,
      mode: s.mode,
      day: s.day || "",
      level: s.levelIndex,
      seed: s.seed,
      groundY: s.groundY,
      steps: s.steps,
      worldX: s.worldX,
      hearts: s.hearts,
      score: s.score,
      perfect: s.perfect,
      crystals: s.crystalCount,
      bestCombo: s.bestCombo,
      win: !!s.win,
      inputs: s.inputs.slice(0)
    };
  }

  function verifyRecord(rec) {
    if (!rec || typeof rec !== "object") return { ok: false, reason: "记录格式错误" };
    var mode = rec.mode === "endless" ? "endless" : (rec.mode === "daily" ? "daily" : "level");
    if (mode === "daily") {
      if (typeof rec.day !== "string" || !rec.day) return { ok: false, reason: "每日记录缺少日期" };
      if ((rec.seed >>> 0) !== dailySeed(rec.day)) return { ok: false, reason: "每日种子被篡改" };
    }
    if (mode === "level" && !(rec.level >= 0 && rec.level < LEVELS.length)) {
      return { ok: false, reason: "关卡越界" };
    }
    if (!(rec.steps > 0 && rec.steps <= MAX_STEPS)) return { ok: false, reason: "步数异常" };
    if (!Array.isArray(rec.inputs)) return { ok: false, reason: "输入缺失" };
    if (rec.inputs.length > MAX_INPUTS) return { ok: false, reason: "输入过多" };

    var i;
    for (i = 0; i < rec.inputs.length; i++) {
      var it = rec.inputs[i];
      if (!it || !(it.step >= 0) || it.step > rec.steps) return { ok: false, reason: "输入时间越界" };
      if (it.a !== "down" && it.a !== "up") return { ok: false, reason: "输入类型异常" };
      if (i > 0 && it.step < rec.inputs[i - 1].step) return { ok: false, reason: "输入顺序异常" };
    }

    var s = createSession(rec.level, rec.seed, rec.groundY, mode, rec.day);
    var k = 0;
    var guard = 0;
    while (s.steps < rec.steps && !s.over && guard++ < MAX_STEPS) {
      while (k < rec.inputs.length && rec.inputs[k].step === s.steps) {
        if (rec.inputs[k].a === "up") release(s);
        else press(s);
        k++;
      }
      step(s);
    }

    var dx = Math.abs(s.worldX - rec.worldX);
    var same =
      dx < 0.01 &&
      s.hearts === rec.hearts &&
      s.score === rec.score &&
      s.perfect === rec.perfect &&
      s.crystalCount === rec.crystals &&
      !!s.win === !!rec.win;

    return {
      ok: same,
      reason: same ? "" : "回放结果与记录不一致",
      replay: {
        worldX: s.worldX,
        hearts: s.hearts,
        score: s.score,
        perfect: s.perfect,
        crystals: s.crystalCount,
        win: s.win,
        steps: s.steps
      }
    };
  }

  /* ============================ 存档 ============================ */

  function defaultSave() {
    return {
      schema: SAVE_SCHEMA,
      unlocked: 1,
      stars: {},
      best: {},
      endlessBest: 0,
      skin: "cyan",
      totalCrystals: 0,
      totalPerfect: 0,
      dailyDay: "",
      dailyBest: 0,
      music: true,
      playMs: 0,
      day: "",
      plays: 0,
      comboBest: 0
    };
  }

  function normalizeSave(o) {
    var d = defaultSave();
    if (!o || typeof o !== "object") return d;
    d.unlocked = clamp(parseInt(o.unlocked, 10) || 1, 1, LEVELS.length);
    d.plays = clamp(parseInt(o.plays, 10) || 0, 0, 999999);
    d.playMs = clamp(parseInt(o.playMs, 10) || 0, 0, 24 * 3600 * 1000);
    d.comboBest = clamp(parseInt(o.comboBest, 10) || 0, 0, 9999);
    d.endlessBest = clamp(parseInt(o.endlessBest, 10) || 0, 0, 1000000);
    d.totalCrystals = clamp(parseInt(o.totalCrystals, 10) || 0, 0, 10000000);
    d.totalPerfect = clamp(parseInt(o.totalPerfect, 10) || 0, 0, 10000000);
    d.dailyBest = clamp(parseInt(o.dailyBest, 10) || 0, 0, 100000);
    d.dailyDay = typeof o.dailyDay === "string" ? o.dailyDay.slice(0, 10) : "";
    var skinId = typeof o.skin === "string" ? o.skin : "cyan";
    d.skin = "cyan";
    for (var si = 0; si < SKINS.length; si++) {
      if (SKINS[si].id === skinId) d.skin = skinId;
    }
    d.day = typeof o.day === "string" ? o.day.slice(0, 10) : "";
    d.music = o.music !== false;

    d.stars = {};
    d.best = {};
    if (o.stars && typeof o.stars === "object") {
      for (var k in o.stars) {
        if (!Object.prototype.hasOwnProperty.call(o.stars, k)) continue;
        var lv = parseInt(k, 10);
        if (lv >= 1 && lv <= LEVELS.length) {
          d.stars[lv] = clamp(parseInt(o.stars[k], 10) || 0, 0, 3);
        }
      }
    }
    if (o.best && typeof o.best === "object") {
      for (var b in o.best) {
        if (!Object.prototype.hasOwnProperty.call(o.best, b)) continue;
        var lv2 = parseInt(b, 10);
        if (lv2 >= 1 && lv2 <= LEVELS.length) {
          d.best[lv2] = clamp(parseInt(o.best[b], 10) || 0, 0, 100000);
        }
      }
    }
    return d;
  }

  function bodyOf(d, schema) {
    var body = {
      schema: schema,
      unlocked: d.unlocked,
      stars: d.stars,
      best: d.best,
      music: d.music,
      playMs: d.playMs,
      day: d.day,
      plays: d.plays,
      comboBest: d.comboBest
    };
    if (schema >= 2) body.endlessBest = d.endlessBest;
    if (schema >= 3) {
      body.skin = d.skin;
      body.totalCrystals = d.totalCrystals;
      body.totalPerfect = d.totalPerfect;
      body.dailyDay = d.dailyDay;
      body.dailyBest = d.dailyBest;
    }
    return body;
  }

  function encodeSave(d) {
    var body = bodyOf(d, SAVE_SCHEMA);
    body.hash = fnv1a(JSON.stringify(body) + "|" + SAVE_SALT);
    return JSON.stringify(body);
  }

  function decodeSave(raw) {
    if (!raw || typeof raw !== "string") {
      return { ok: false, reason: "empty", data: defaultSave() };
    }
    var o;
    try {
      o = JSON.parse(raw);
    } catch (e) {
      return { ok: false, reason: "parse", data: defaultSave() };
    }
    if (!o || (o.schema !== 1 && o.schema !== 2 && o.schema !== SAVE_SCHEMA)) {
      return { ok: false, reason: "schema", data: defaultSave() };
    }
    var schema = o.schema;
    var given = o.hash;
    var body = bodyOf(normalizeSave(o), schema);
    // v1 / v2 存档用的是旧盐，保留迁移能力
    var salt = schema === 1
      ? "neon-leap::save::v1::2026"
      : (schema === 2 ? "neon-leap::save::v2::2026" : SAVE_SALT);
    var expect = fnv1a(JSON.stringify(body) + "|" + salt);
    if (given !== expect) {
      return { ok: false, reason: "tamper", data: defaultSave() };
    }
    return { ok: true, reason: "", data: normalizeSave(body) };
  }

  /* ============================ 健康防护 ============================ */

  var DAILY_LIMIT_MS = 40 * 60 * 1000;

  function dayKey(ts) {
    var d = new Date(ts || Date.now());
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }

  function guardPlayTime(save, now) {
    var today = dayKey(now);
    if (save.day !== today) {
      save.day = today;
      save.playMs = 0;
    }
    var left = DAILY_LIMIT_MS - (save.playMs || 0);
    if (left <= 0) {
      return { allowed: false, remainingMs: 0, reason: "今日游戏时间已到 40 分钟，休息一下明天再来" };
    }
    return { allowed: true, remainingMs: left, reason: "" };
  }

  /* ============================ 每日 / 皮肤 / 成就 ============================ */

  function dailySeed(day) {
    var h = parseInt(fnv1a("daily|" + String(day || "")), 16);
    return (h >>> 0) || 1;
  }

  function totalStars(save) {
    var n = 0;
    var s = (save && save.stars) || {};
    for (var k in s) {
      if (Object.prototype.hasOwnProperty.call(s, k) && s[k] > 0) n += s[k];
    }
    return n;
  }

  function clearedCount(save) {
    var n = 0;
    var s = (save && save.stars) || {};
    for (var k in s) {
      if (Object.prototype.hasOwnProperty.call(s, k) && s[k] > 0) n++;
    }
    return n;
  }

  function allCleared(save) {
    var s = (save && save.stars) || {};
    for (var i = 1; i <= LEVELS.length; i++) {
      if (!(s[i] > 0)) return false;
    }
    return true;
  }

  function skinUnlocked(id, save) {
    switch (id) {
      case "cyan": return true;
      case "sunset": return (((save && save.stars) || {})[3] || 0) > 0;
      case "mint": return (save.totalCrystals || 0) >= 100;
      case "violet": return (save.endlessBest || 0) >= 150;
      case "obsidian": return allCleared(save);
      case "stardust": return totalStars(save) >= 36;
      default: return false;
    }
  }

  function resolveSkin(save) {
    for (var i = 0; i < SKINS.length; i++) {
      if (SKINS[i].id === save.skin && skinUnlocked(save.skin, save)) return SKINS[i];
    }
    return SKINS[0];
  }

  function achievementsOf(save) {
    var stars = totalStars(save);
    var s3 = (save && save.stars) || {};
    var anyThree = false;
    for (var k in s3) {
      if (Object.prototype.hasOwnProperty.call(s3, k) && s3[k] === 3) anyThree = true;
    }
    var cleared = clearedCount(save);

    return [
      { id: "first", name: "初次跃迁", desc: "通关第 1 关", done: (s3[1] || 0) > 0, progress: (s3[1] || 0) > 0 ? "已完成" : "0/1" },
      { id: "combo10", name: "节奏大师", desc: "单局连击 10 次", done: (save.comboBest || 0) >= 10, progress: Math.min(10, save.comboBest || 0) + "/10" },
      { id: "perfect5", name: "完美主义", desc: "累计 5 次完美", done: (save.totalPerfect || 0) >= 5, progress: Math.min(5, save.totalPerfect || 0) + "/5" },
      { id: "crystal100", name: "晶体猎人", desc: "累计收集 100 颗晶体", done: (save.totalCrystals || 0) >= 100, progress: Math.min(100, save.totalCrystals || 0) + "/100" },
      { id: "nohit", name: "无伤通关", desc: "满血通过任意一关", done: anyThree, progress: anyThree ? "已完成" : "0/1" },
      { id: "endless150", name: "长跑者", desc: "无尽模式跑到 150 米", done: (save.endlessBest || 0) >= 150, progress: Math.min(150, save.endlessBest || 0) + "/150" },
      { id: "all12", name: "十二关全通", desc: "通关全部 12 关", done: allCleared(save), progress: cleared + "/12" },
      { id: "star36", name: "三星收藏家", desc: "12 关全部拿到三星", done: stars >= 36, progress: stars + "/36" }
    ];
  }

  /* ============================ 导出 ============================ */

  return {
    WORLD_W: WORLD_W,
    GROUND_MARGIN: GROUND_MARGIN,
    DT: DT,
    PLAYER_R: PLAYER_R,
    PLAYER_X: PLAYER_X,
    LEVELS: LEVELS,
    LEVEL_NAMES: LEVEL_NAMES,
    ENDLESS_LEVEL: ENDLESS_LEVEL,
    DAILY_LEVEL: DAILY_LEVEL,
    SKINS: SKINS,
    METER: METER,
    SHIELD_EVERY: SHIELD_EVERY,
    DAILY_LIMIT_MS: DAILY_LIMIT_MS,
    mulberry32: mulberry32,
    fnv1a: fnv1a,
    clamp: clamp,
    levelAt: levelAt,
    dailySeed: dailySeed,
    totalStars: totalStars,
    clearedCount: clearedCount,
    skinUnlocked: skinUnlocked,
    resolveSkin: resolveSkin,
    achievementsOf: achievementsOf,
    createSession: createSession,
    press: press,
    release: release,
    step: step,
    makeRecord: makeRecord,
    verifyRecord: verifyRecord,
    defaultSave: defaultSave,
    normalizeSave: normalizeSave,
    encodeSave: encodeSave,
    decodeSave: decodeSave,
    dayKey: dayKey,
    guardPlayTime: guardPlayTime
  };
});
