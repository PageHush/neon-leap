/*
 * 霓虹跃迁 · 渲染层
 * 只依赖标准 Canvas 2D API，浏览器和小程序共用。
 * 坐标系：逻辑宽 375，高 = 屏幕高 / 缩放，地面在 groundY。
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.GameRender = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var C = {
    cyan: "#22e0ff",
    cyanSoft: "rgba(34,224,255,0.55)",
    magenta: "#ff2d6f",
    magentaSoft: "rgba(255,45,111,0.5)",
    purple: "#7b61ff",
    gold: "#ffd166",
    ink: "#05070e"
  };

  var bgCache = null;
  var DEFAULT_SKIN = {
    c1: "#b9f6ff", c2: "#22e0ff", c3: "#0b85a8",
    glow: "rgba(34,224,255,0.95)", trail: "#22e0ff", ring: "rgba(34,224,255,0.35)"
  };

  function rr(ctx, x, y, w, h, r) {
    var rr2 = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr2, y);
    ctx.lineTo(x + w - rr2, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rr2);
    ctx.lineTo(x + w, y + h - rr2);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rr2, y + h);
    ctx.lineTo(x + rr2, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rr2);
    ctx.lineTo(x, y + rr2);
    ctx.quadraticCurveTo(x, y, x + rr2, y);
    ctx.closePath();
  }

  function makeStars(count, w, h) {
    var rng = mulberry(20261210);
    var out = [];
    for (var i = 0; i < count; i++) {
      out.push({
        x: rng() * w,
        y: rng() * h * 0.82,
        r: 0.6 + rng() * 1.5,
        a: 0.18 + rng() * 0.55,
        p: rng() < 0.35 ? 1 : 0.45
      });
    }
    return out;
  }

  // 渲染层自己的小随机（只影响视觉，不影响逻辑）
  function mulberry(a) {
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function bg(ctx, w, h) {
    if (!bgCache || bgCache.w !== w || bgCache.h !== h) {
      var g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#04060d");
      g.addColorStop(0.45, "#080d1c");
      g.addColorStop(0.8, "#101a36");
      g.addColorStop(1, "#0a1024");
      bgCache = { w: w, h: h, g: g };
    }
    ctx.fillStyle = bgCache.g;
    ctx.fillRect(0, 0, w, h);
  }

  function sun(ctx, w, groundY, t) {
    var cx = w * 0.76;
    var cy = groundY - 112;
    var r = 58;

    // 外圈光晕
    var halo = ctx.createRadialGradient(cx, cy, r * 0.3, cx, cy, r * 2.6);
    halo.addColorStop(0, "rgba(255,45,111,0.30)");
    halo.addColorStop(0.45, "rgba(255,45,111,0.10)");
    halo.addColorStop(1, "rgba(255,45,111,0)");
    ctx.fillStyle = halo;
    ctx.fillRect(cx - r * 3, cy - r * 3, r * 6, r * 6);

    // 圆盘
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.clip();
    var disc = ctx.createLinearGradient(0, cy - r, 0, cy + r);
    disc.addColorStop(0, "#ffd166");
    disc.addColorStop(0.42, "#ff6b8a");
    disc.addColorStop(1, "#c81f6b");
    ctx.fillStyle = disc;
    ctx.fillRect(cx - r, cy - r, r * 2, r * 2);

    // 横向扫描线
    ctx.fillStyle = "rgba(6,8,18,0.55)";
    for (var y = cy - r; y < cy + r; y += 9) {
      ctx.fillRect(cx - r, y + (t * 6) % 9, r * 2, 3.2);
    }
    ctx.restore();

    // 外圈细环
    ctx.strokeStyle = "rgba(255,209,102,0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 6, 0, Math.PI * 2);
    ctx.stroke();
  }

  function stars(ctx, list, w, worldX) {
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      var off = worldX * 0.045 * s.p;
      var x = s.x - (off % w);
      if (x < 0) x += w;
      ctx.globalAlpha = s.a;
      ctx.fillStyle = i % 9 === 0 ? C.cyan : "#ffffff";
      ctx.beginPath();
      ctx.arc(x, s.y, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function horizon(ctx, w, groundY) {
    var g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, "rgba(34,224,255,0)");
    g.addColorStop(0.28, "rgba(34,224,255,0.85)");
    g.addColorStop(0.62, "rgba(123,97,255,0.75)");
    g.addColorStop(1, "rgba(255,45,111,0)");
    ctx.strokeStyle = g;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, groundY);
    ctx.lineTo(w, groundY);
    ctx.stroke();
  }

  function ground(ctx, w, h, groundY, worldX) {
    ctx.fillStyle = "#04060c";
    ctx.fillRect(0, groundY, w, h - groundY + 2);

    // 横向网格
    for (var k = 0; k < 7; k++) {
      var y = groundY + 14 + k * 22;
      if (y > h) break;
      ctx.strokeStyle = "rgba(34,224,255," + (0.13 - k * 0.015) + ")";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }

    // 纵向滚动网格
    var gap = 46;
    var off = (worldX * 0.55) % gap;
    ctx.strokeStyle = "rgba(123,97,255,0.13)";
    for (var x = -off; x < w + gap; x += gap) {
      ctx.beginPath();
      ctx.moveTo(x, groundY);
      ctx.lineTo(x - 26, h);
      ctx.stroke();
    }
  }

  function obstacle(ctx, ob) {
    var x = ob.x, y = ob.y, w = ob.w, h = ob.h;
    if (x > 420 || x + w < -40) return;

    var pal = ob.tag === "high"
      ? ["#ffd166", "#ff8a3d", "#7a3b00"]
      : ob.tag === "mover"
        ? ["#c8a8ff", "#7b61ff", "#2b1a5e"]
        : ["#ff5c8d", "#ff2d6f", "#8e0f3c"];
    var glow = ob.tag === "high"
      ? "rgba(255,209,102,0.9)"
      : ob.tag === "mover"
        ? "rgba(123,97,255,0.9)"
        : "rgba(255,45,111,0.9)";

    ctx.save();
    ctx.shadowColor = glow;
    ctx.shadowBlur = 16;

    var g = ctx.createLinearGradient(x, y, x, y + h);
    g.addColorStop(0, pal[0]);
    g.addColorStop(0.5, pal[1]);
    g.addColorStop(1, pal[2]);
    ctx.fillStyle = g;
    rr(ctx, x, y, w, h, 5);
    ctx.fill();
    ctx.restore();

    // 顶部高光
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    rr(ctx, x + 3, y + 2, w - 6, 2.6, 1.3);
    ctx.fill();

    // 内部斜纹
    ctx.save();
    rr(ctx, x, y, w, h, 5);
    ctx.clip();
    ctx.strokeStyle = "rgba(255,255,255,0.10)";
    ctx.lineWidth = 3;
    for (var i = -h; i < w + h; i += 10) {
      ctx.beginPath();
      ctx.moveTo(x + i, y + h);
      ctx.lineTo(x + i + h, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  function trail(ctx, list, color) {
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var a = (p.life / p.max) * 0.5;
      ctx.globalAlpha = a;
      ctx.fillStyle = color || C.cyan;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * (p.life / p.max), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function player(ctx, s, t, skin) {
    var sp = skin || DEFAULT_SKIN;
    var x = 64;
    var y = s.playerY;

    var blink = s.invuln > 0 ? (0.55 + 0.45 * Math.abs(Math.sin(t * 26))) : 1;

    ctx.save();
    ctx.globalAlpha = blink;
    ctx.shadowColor = sp.glow;
    ctx.shadowBlur = 20;

    var core = ctx.createRadialGradient(x - 3, y - 4, 1, x, y, 15);
    core.addColorStop(0, "#ffffff");
    core.addColorStop(0.35, sp.c1);
    core.addColorStop(0.75, sp.c2);
    core.addColorStop(1, sp.c3);
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 外环
    ctx.globalAlpha = blink * 0.85;
    ctx.strokeStyle = "rgba(255,255,255,0.55)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, 17 + Math.sin(t * 4) * 1.4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.globalAlpha = 1;

    // 连击
    if (s.combo >= 2) {
      ctx.font = "700 13px sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = C.gold;
      ctx.shadowColor = "rgba(255,209,102,0.8)";
      ctx.shadowBlur = 12;
      ctx.fillText("×" + s.combo, x, y - 30);
      ctx.shadowBlur = 0;
    }
  }

  function particles(ctx, list) {
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var a = p.life / p.max;
      ctx.globalAlpha = Math.max(0, a);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * (0.4 + a * 0.6), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function popups(ctx, list) {
    ctx.textAlign = "center";
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      var a = p.life / p.max;
      ctx.globalAlpha = Math.max(0, a);
      ctx.fillStyle = p.color;
      ctx.font = "700 " + (p.size || 12) + "px sans-serif";
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 8;
      ctx.fillText(p.text, p.x, p.y - (1 - a) * 26);
      ctx.shadowBlur = 0;
    }
    ctx.globalAlpha = 1;
  }

  function crystals(ctx, list, time) {
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (c.taken) continue;
      var gold = !!c.gold;
      var y = c.y + Math.sin(time * 4 + c.x * 0.05) * 2;
      var size = gold ? 17 : 13;
      ctx.save();
      ctx.translate(c.x, y);
      ctx.rotate(Math.PI / 4);
      ctx.shadowColor = gold ? "rgba(255,209,102,0.95)" : "rgba(127,233,255,0.95)";
      ctx.shadowBlur = gold ? 16 : 10;
      var g = ctx.createLinearGradient(-size / 2, -size / 2, size / 2, size / 2);
      if (gold) {
        g.addColorStop(0, "#fff6d0");
        g.addColorStop(0.55, "#ffd166");
        g.addColorStop(1, "#ff9f43");
      } else {
        g.addColorStop(0, "#eaffff");
        g.addColorStop(0.55, "#7fe9ff");
        g.addColorStop(1, "#22a6c9");
      }
      ctx.fillStyle = g;
      ctx.fillRect(-size / 2, -size / 2, size, size);
      ctx.restore();
    }
  }

  function shieldRing(ctx, x, y, t, skin) {
    ctx.save();
    ctx.strokeStyle = (skin && skin.c2) || "rgba(34,224,255,0.9)";
    ctx.lineWidth = 2;
    ctx.shadowColor = (skin && skin.glow) || "rgba(34,224,255,0.9)";
    ctx.shadowBlur = 14;
    ctx.beginPath();
    ctx.arc(x, y, 21 + Math.sin(t * 5) * 1.6, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  function scene(ctx, s, fx, view) {
    var w = view.w;
    var h = view.h;
    var g = view.groundY;

    ctx.save();
    if (fx.shake > 0) {
      var m = fx.shake * 9;
      ctx.translate((Math.random() * 2 - 1) * m, (Math.random() * 2 - 1) * m);
    }

    bg(ctx, w, h);
    stars(ctx, fx.stars, w, s.worldX);
    sun(ctx, w, g, fx.t);
    ground(ctx, w, h, g, s.worldX);
    horizon(ctx, w, g);

    for (var i = 0; i < s.obstacles.length; i++) obstacle(ctx, s.obstacles[i]);

    crystals(ctx, s.crystals, fx.t);
    trail(ctx, fx.trail);
    player(ctx, s, fx.t);
    if (s.shield) shieldRing(ctx, 64, s.playerY, fx.t);
    particles(ctx, fx.particles);
    popups(ctx, fx.popups);

    ctx.restore();

    if (fx.flash > 0) {
      ctx.fillStyle = "rgba(255,45,111," + (fx.flash * 0.32) + ")";
      ctx.fillRect(0, 0, w, h);
    }
  }

  function backdrop(ctx, fx, view) {
    var w = view.w;
    var h = view.h;
    var g = view.groundY;

    bg(ctx, w, h);
    stars(ctx, fx.stars, w, fx.t * 26);
    sun(ctx, w, g - 72, fx.t);
    ground(ctx, w, h, g, fx.t * 46);
    horizon(ctx, w, g);

    // 一个悬浮的球，做首页主体
    var bob = Math.sin(fx.t * 1.6) * 7;
    var x = w * 0.5;
    var y = g - 208 + bob;

    ctx.save();
    ctx.shadowColor = "rgba(34,224,255,0.9)";
    ctx.shadowBlur = 26;
    var core = ctx.createRadialGradient(x - 5, y - 6, 2, x, y, 20);
    core.addColorStop(0, "#ffffff");
    core.addColorStop(0.4, "#b9f6ff");
    core.addColorStop(0.8, C.cyan);
    core.addColorStop(1, "#0b85a8");
    ctx.fillStyle = core;
    ctx.beginPath();
    ctx.arc(x, y, 19, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = "rgba(34,224,255,0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x, y, 30 + Math.sin(fx.t * 2.2) * 3, 0, Math.PI * 2);
    ctx.stroke();
  }

  return {
    COLORS: C,
    makeStars: makeStars,
    scene: scene,
    backdrop: backdrop
  };
});
