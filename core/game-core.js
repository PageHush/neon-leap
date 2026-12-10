/*
 * 霓虹跃迁 · 核心逻辑
 * ---------------------------------------------------------------
 * 纯逻辑，不依赖任何平台 API：
 *   - 浏览器：<script src="core/game-core.js"> → window.GameCore
 *   - 微信小程序：const Core = require('../../core/game-core')
 *   - Node（自测）：require('./game-core')
 *
 * 设计要点（防护网相关）：
 *   1. 固定步长 1/60s 的确定性模拟：同样的种子 + 同样的输入，
 *      必然得到同样的结果，这是“回放校验”成立的前提。
 *   2. 关卡障碍由种子化 RNG（mulberry32）生成，不依赖 Math.random。
 *   3. 每局记录输入时间线（第几步按了一下），结算时整局重放比对。
 *   4. 存档用 FNV-1a + 盐 做签名，改一个数字就验签失败。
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

  var WORLD_W = 375;          // 逻辑宽度，渲染时按屏幕宽度等比缩放
  var GROUND_MARGIN = 127;    // 地面距屏幕底部的逻辑高度
  var DT = 1 / 60;            // 固定步长（秒）
  var GRAVITY = 1800;         // 重力（逻辑像素/秒²）
  var JUMP_V = 620;           // 起跳初速度
  var PLAYER_R = 13;          // 小球半径
  var PLAYER_X = 64;          // 小球固定横坐标
  var OB_W = 26;              // 障碍宽度
  var BUFFER_TIME = 0.13;     // 跳跃缓冲（落地瞬间自动起跳）
  var INVULN_TIME = 1.15;     // 受击无敌时间
  var METER = 20;             // 20 逻辑像素 = 1 米
  var MAX_INPUTS = 2000;      // 一局最多记录多少次输入
  var MAX_STEPS = 60 * 600;   // 一局最多 10 分钟，防止异常死循环

  var SAVE_SCHEMA = 1;
  var SAVE_SALT = "neon-leap::save::v1::2026";
  var LEVEL_COUNT = 12;

  var LEVEL_NAMES = [
    "启程", "霓虹初现", "逆风", "光速边缘",
    "脉冲", "磁暴", "断层", "引力井",
    "超频", "临界", "星火", "终点线"
  ];

  /* ============================ 工具 ============================ */

  // mulberry32：小而稳的种子随机数，同一 seed 必然同一序列
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // FNV-1a 32 位，用于存档签名（不是加密，是防手改）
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
        // 目标米数：50 米起，每关 +15 米
        target: 50 + i * 15,
        // 速度：205 起，每关 +11
        speed: 205 + i * 11,
        // 障碍间隔（秒）：1.25 起，每关 -0.02，最低 1.03
        // 注意：间隔时间缓慢收紧，难度主要靠速度提升，避免高关卡变成“不可能”
        gap: 1.25 - i * 0.02
      });
    }
    return out;
  })();

  function levelAt(index) {
    return LEVELS[clamp(index | 0, 0, LEVELS.length - 1)];
  }

  /* ============================ 一局 ============================ */

  function computeGap(s) {
    // 基础间隔随关卡收紧，再叠加 ±12% 的抖动
    return s.level.speed * s.level.gap * (0.88 + s.rng() * 0.24);
  }

  function createSession(levelIndex, seed, groundY) {
    var g = typeof groundY === "number" ? groundY : 540;
    var lv = levelAt(levelIndex);
    var s = {
      levelIndex: lv.index,
      level: lv,
      seed: (seed >>> 0) || 1,
      groundY: g,
      rng: mulberry32(seed),
      steps: 0,
      worldX: 0,
      targetX: lv.target * METER,
      speed: lv.speed,
      playerY: g - PLAYER_R,
      vy: 0,
      onGround: true,
      buffer: 0,
      invuln: 0.7,
      obstacles: [],
      spawnAcc: 0,
      nextGap: 0,
      hearts: 3,
      combo: 0,
      bestCombo: 0,
      perfect: 0,
      score: 0,
      over: false,
      win: false,
      inputs: [],
      events: []
    };
    // 开局先跑一小段空路，别一上来就撞
    s.nextGap = 250;
    s.spawnAcc = 0;
    return s;
  }

  // 玩家按下：只记录“第几步按的”，并给一个缓冲
  function press(s) {
    if (!s || s.over) return false;
    if (s.inputs.length >= MAX_INPUTS) return false;
    s.inputs.push({ step: s.steps });
    s.buffer = BUFFER_TIME;
    return true;
  }

  // 推进一个固定步长；返回本步产生的事件（供音效/粒子用）
  function step(s) {
    if (!s || s.over) return [];
    var events = s.events;
    events.length = 0;

    if (s.buffer > 0) s.buffer -= DT;

    // 起跳判定：有缓冲且在地面
    if (s.buffer > 0 && s.onGround) {
      s.vy = -JUMP_V;
      s.onGround = false;
      s.buffer = 0;
      events.push({ type: "jump", x: PLAYER_X, y: s.playerY });
    }

    // 重力积分
    s.vy += GRAVITY * DT;
    s.playerY += s.vy * DT;

    var floorY = s.groundY - PLAYER_R;
    if (s.playerY >= floorY) {
      s.playerY = floorY;
      s.vy = 0;
      if (!s.onGround) events.push({ type: "land", x: PLAYER_X, y: floorY });
      s.onGround = true;
    } else {
      s.onGround = false;
    }

    // 前进
    s.worldX += s.speed * DT;
    s.score = Math.floor(s.worldX / METER) + s.perfect * 3;

    // 生成障碍
    s.spawnAcc += s.speed * DT;
    var guard = 0;
    while (s.spawnAcc >= s.nextGap && guard++ < 4) {
      s.spawnAcc -= s.nextGap;
      var h = 42 + s.rng() * 22;
      s.obstacles.push({
        x: WORLD_W + 30,
        w: OB_W,
        h: h,
        y: s.groundY - h,
        passed: false,
        dead: false,
        clearMax: -999
      });
      s.nextGap = computeGap(s);
    }

    // 移动 / 碰撞 / 计分
    for (var i = 0; i < s.obstacles.length; i++) {
      var ob = s.obstacles[i];
      ob.x -= s.speed * DT;

      if (!ob.dead) {
        // 圆与矩形最近点检测
        var cx = clamp(PLAYER_X, ob.x, ob.x + ob.w);
        var cy = clamp(s.playerY, ob.y, ob.y + ob.h);
        var dx = PLAYER_X - cx;
        var dy = s.playerY - cy;
        if (dx * dx + dy * dy < PLAYER_R * PLAYER_R && s.invuln <= 0) {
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

        // 记录“从障碍上方经过时”的最大净空，用于判定完美
        if (ob.x < PLAYER_X + PLAYER_R && ob.x + ob.w > PLAYER_X - PLAYER_R) {
          var clearance = ob.y - (s.playerY + PLAYER_R);
          if (clearance > ob.clearMax) ob.clearMax = clearance;
        }

        if (!ob.dead && !ob.passed && ob.x + ob.w < PLAYER_X - PLAYER_R) {
          ob.passed = true;
          s.combo += 1;
          if (s.combo > s.bestCombo) s.bestCombo = s.combo;
          // 整个穿越过程中最高净空 34px 以上记“完美”
          if (ob.clearMax > 34) {
            s.perfect += 1;
            events.push({ type: "perfect", x: PLAYER_X, y: s.playerY });
          } else {
            events.push({ type: "clear", x: PLAYER_X, y: s.playerY });
          }
        }
      }
    }

    // 清理出屏
    if (s.obstacles.length && s.obstacles[0].x + s.obstacles[0].w < -40) {
      var keep = [];
      for (var k = 0; k < s.obstacles.length; k++) {
        if (s.obstacles[k].x + s.obstacles[k].w > -40) keep.push(s.obstacles[k]);
      }
      s.obstacles = keep;
    }

    if (!s.over && s.worldX >= s.targetX) {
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
      v: 1,
      level: s.levelIndex,
      seed: s.seed,
      groundY: s.groundY,
      steps: s.steps,
      worldX: s.worldX,
      hearts: s.hearts,
      score: s.score,
      perfect: s.perfect,
      bestCombo: s.bestCombo,
      win: !!s.win,
      inputs: s.inputs.slice(0)
    };
  }

  /**
   * 回放校验：把这一局的种子和输入完整重跑一遍，逐项比对。
   * 任何改分数、改米数、删输入的行为都会在这里暴露。
   */
  function verifyRecord(rec) {
    if (!rec || typeof rec !== "object") return { ok: false, reason: "记录格式错误" };
    if (!(rec.level >= 0 && rec.level < LEVELS.length)) return { ok: false, reason: "关卡越界" };
    if (!(rec.steps > 0 && rec.steps <= MAX_STEPS)) return { ok: false, reason: "步数异常" };
    if (!Array.isArray(rec.inputs)) return { ok: false, reason: "输入缺失" };
    if (rec.inputs.length > MAX_INPUTS) return { ok: false, reason: "输入过多" };

    var i;
    for (i = 0; i < rec.inputs.length; i++) {
      var it = rec.inputs[i];
      if (!it || !(it.step >= 0) || it.step > rec.steps) return { ok: false, reason: "输入时间越界" };
      if (i > 0 && it.step < rec.inputs[i - 1].step) return { ok: false, reason: "输入顺序异常" };
    }

    var s = createSession(rec.level, rec.seed, rec.groundY);
    var k = 0;
    var guard = 0;
    while (s.steps < rec.steps && !s.over && guard++ < MAX_STEPS) {
      while (k < rec.inputs.length && rec.inputs[k].step === s.steps) {
        press(s);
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
      !!s.win === !!rec.win;

    return {
      ok: same,
      reason: same ? "" : "回放结果与记录不一致",
      replay: {
        worldX: s.worldX,
        hearts: s.hearts,
        score: s.score,
        perfect: s.perfect,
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

  function signSave(d) {
    // 固定字段顺序，保证 encode / decode 时参与签名的字符串完全一致
    var body = {
      schema: d.schema,
      unlocked: d.unlocked,
      stars: d.stars,
      best: d.best,
      music: d.music,
      playMs: d.playMs,
      day: d.day,
      plays: d.plays,
      comboBest: d.comboBest
    };
    return JSON.stringify(body) + "|" + SAVE_SALT;
  }

  function encodeSave(d) {
    var body = {
      schema: SAVE_SCHEMA,
      unlocked: d.unlocked,
      stars: d.stars,
      best: d.best,
      music: d.music,
      playMs: d.playMs,
      day: d.day,
      plays: d.plays,
      comboBest: d.comboBest
    };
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
    if (!o || o.schema !== SAVE_SCHEMA) {
      return { ok: false, reason: "schema", data: defaultSave() };
    }
    var given = o.hash;
    var body = {
      schema: o.schema,
      unlocked: o.unlocked,
      stars: o.stars,
      best: o.best,
      music: o.music,
      playMs: o.playMs,
      day: o.day,
      plays: o.plays,
      comboBest: o.comboBest
    };
    var expect = fnv1a(JSON.stringify(body) + "|" + SAVE_SALT);
    if (given !== expect) {
      return { ok: false, reason: "tamper", data: defaultSave() };
    }
    return { ok: true, reason: "", data: normalizeSave(body) };
  }

  /* ============================ 健康防护 ============================ */

  var DAILY_LIMIT_MS = 40 * 60 * 1000;   // 每天 40 分钟

  function dayKey(ts) {
    var d = new Date(ts || Date.now());
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }

  // 返回 { allowed, remainingMs, reason }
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

  /* ============================ 导出 ============================ */

  return {
    WORLD_W: WORLD_W,
    GROUND_MARGIN: GROUND_MARGIN,
    DT: DT,
    PLAYER_R: PLAYER_R,
    PLAYER_X: PLAYER_X,
    LEVELS: LEVELS,
    LEVEL_NAMES: LEVEL_NAMES,
    METER: METER,
    DAILY_LIMIT_MS: DAILY_LIMIT_MS,
    mulberry32: mulberry32,
    fnv1a: fnv1a,
    clamp: clamp,
    levelAt: levelAt,
    createSession: createSession,
    press: press,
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
