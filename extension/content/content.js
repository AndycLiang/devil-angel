/* Devil & Angel — content script (the real-time engine).
 * Injected into every page. Runs the fast loop that makes the avatars feel
 * alive, classifies the current site, accrues distraction/productive dwell,
 * renders the Soul Meter and the devil's mini-games. It NEVER writes the
 * canonical score — it emits events to the service worker (single writer) and
 * re-renders from chrome.storage.onChanged. All extension UI lives inside a
 * Shadow DOM so the host page can't break it and it can't leak into the page.
 */
(() => {
  if (window.__devilAngelLoaded) return;
  window.__devilAngelLoaded = true;
  if (window.top !== window) return; // top frame only

  const FAST_LOOP_MS = 500;
  const DEFAULTS = {
    idleThresholdMs: 9000,
    devilCooldownMs: 75000,
    distractionSinPerMin: 3,
    productiveHaloPerMin: 1,
    siteRules: { distraction: [], productive: [] }
  };

  let settings = { ...DEFAULTS };
  let score = { haloToday: 0, sinToday: 0, haloWeek: 0, sinWeek: 0 };
  let openTaskCount = 0;

  // ---- per-tab (never persisted) presentation state ----
  let lastActivityAt = Date.now();
  let systemIdle = false;
  let windowFocused = document.hasFocus();
  let distractionAccum = 0;   // seconds pending report
  let productiveAccum = 0;
  let lastLoopAt = Date.now();
  let lastDevilOfferAt = 0;
  let gameOpen = false;
  let gameStartedAt = 0;
  let currentGameStop = null;
  let angelState = "hidden";  // hidden | peeking | active
  let devilState = "hidden";
  let angelBubbleUntil = 0;
  let devilBubbleUntil = 0;

  // ---------- shadow DOM overlay ----------
  const host = document.createElement("div");
  host.id = "devil-angel-root";
  host.style.cssText = "all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;";
  const root = host.attachShadow({ mode: "open" });
  const mount = () => {
    (document.documentElement || document.body).appendChild(host);
  };
  if (document.body) mount(); else document.addEventListener("DOMContentLoaded", mount);

  root.innerHTML = `
    <style>${CSS()}</style>
    <div class="da-meter" part="meter">
      <div class="da-meter-label heaven">😇 Heaven</div>
      <div class="da-track"><div class="da-zone hell"></div><div class="da-zone purg"></div><div class="da-zone heaven"></div>
        <div class="da-needle"></div></div>
      <div class="da-meter-label hell">Hell 😈</div>
      <div class="da-verdict">—</div>
    </div>

    <div class="da-avatar angel" data-state="hidden">
      <div class="da-bubble angel-bubble"></div>
      <div class="da-face">😇</div>
    </div>

    <div class="da-avatar devil" data-state="hidden">
      <div class="da-bubble devil-bubble"></div>
      <div class="da-face">😈</div>
    </div>

    <div class="da-gamepanel" hidden>
      <div class="da-gp-head">
        <span class="da-gp-title">The Devil's Distractions</span>
        <button class="da-gp-close" title="Close">✕</button>
      </div>
      <div class="da-gp-menu">
        <button data-game="frenzy">🔱 Pitchfork Frenzy<small>Tap the imps. Fast.</small></button>
        <button data-game="run">🔥 Hell Run<small>Jump the flames. Endless.</small></button>
        <button data-game="match">🃏 Soul Match<small>Match the pairs. Sneaky.</small></button>
      </div>
      <div class="da-gp-stage" hidden>
        <div class="da-gp-bar"><button class="da-gp-back">‹ back</button><span class="da-gp-score"></span><span class="da-gp-sin">Sin ticking… 😈</span></div>
        <canvas class="da-canvas" width="360" height="300"></canvas>
        <div class="da-gp-hint"></div>
      </div>
    </div>
  `;

  const $ = (s) => root.querySelector(s);
  const elAngel = $(".da-avatar.angel");
  const elDevil = $(".da-avatar.devil");
  const elAngelBubble = $(".angel-bubble");
  const elDevilBubble = $(".devil-bubble");
  const elNeedle = $(".da-needle");
  const elVerdict = $(".da-verdict");
  const elPanel = $(".da-gamepanel");
  const elMenu = $(".da-gp-menu");
  const elStage = $(".da-gp-stage");
  const elCanvas = $(".da-canvas");
  const elScore = $(".da-gp-score");
  const elHint = $(".da-gp-hint");

  // ---------- activity + focus + idle wiring ----------
  const bump = () => { lastActivityAt = Date.now(); };
  ["mousemove", "keydown", "scroll", "click", "wheel", "touchstart"].forEach((ev) =>
    window.addEventListener(ev, bump, { passive: true, capture: true }));
  window.addEventListener("focus", () => { windowFocused = true; bump(); });
  window.addEventListener("blur", () => { windowFocused = false; });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) bump(); });

  // devil clickable to open games; angel clickable to open popup-ish task hint
  elDevil.addEventListener("click", () => { if (!gameOpen) openPanel(); });
  elAngel.addEventListener("click", () => { flashAngel(openTaskCount
    ? `${openTaskCount} task${openTaskCount === 1 ? "" : "s"} waiting. Open the popup to knock them out. ✨`
    : `All clear. Look at you, halo polished. ✨`, 4000); });

  $(".da-gp-close").addEventListener("click", closePanel);
  $(".da-gp-back").addEventListener("click", backToMenu);
  elMenu.querySelectorAll("button[data-game]").forEach((b) =>
    b.addEventListener("click", () => startGame(b.dataset.game)));

  // ---------- messaging with service worker ----------
  function emit(type, extra) {
    try { chrome.runtime.sendMessage({ type, ...extra }, () => void chrome.runtime.lastError); }
    catch (e) { /* worker asleep; will retry next report */ }
  }
  function refreshState() {
    try {
      chrome.runtime.sendMessage({ type: "GET_STATE" }, (res) => {
        if (chrome.runtime.lastError || !res) return;
        applyState(res);
      });
    } catch (e) {}
  }
  function applyState(s) {
    if (s.settings) settings = { ...DEFAULTS, ...s.settings };
    if (s.score) score = s.score;
    if (s.tasks) openTaskCount = s.tasks.filter((t) => t.status === "open").length;
    renderMeter();
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.score) score = changes.score.newValue || score;
    if (changes.settings) settings = { ...DEFAULTS, ...(changes.settings.newValue || {}) };
    if (changes.tasks) openTaskCount = (changes.tasks.newValue || []).filter((t) => t.status === "open").length;
    renderMeter();
  });
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === "PRESENT_TASK" && msg.task) presentTask(msg.task);
  });

  // ---------- site classification ----------
  function siteCategory() {
    const host = location.hostname.replace(/^www\./, "");
    const match = (list) => (list || []).some((d) => host === d || host.endsWith("." + d));
    if (match(settings.siteRules.distraction)) return "distraction";
    if (match(settings.siteRules.productive)) return "productive";
    return "neutral";
  }

  // ---------- the meter ----------
  function balance() { return (score.haloToday || 0) - (score.sinToday || 0); }
  function normNeedle() {
    // clamp balance to [-100,100] -> 0..100% of track height (0=hell top offset)
    const b = Math.max(-100, Math.min(100, balance()));
    return (1 - (b + 100) / 200) * 100; // higher balance -> nearer top (heaven)
  }
  function verdict() {
    const b = balance();
    const left = openTaskCount;
    if (b >= 40) return `Destination: Heaven 😇 — keep it smug.`;
    if (b >= 10) return `Purgatory, leaning Heaven 😇`;
    if (b > -10) return `Dead even in Purgatory. ${left ? left + " task" + (left === 1 ? "" : "s") + " could tip it." : "Pick a side."}`;
    if (b > -40) return `Sliding toward Hell 😈 ${left ? "— " + left + " task" + (left === 1 ? "" : "s") + " left, get moving." : ""}`;
    return `You're going to Hell this week 😈 ${left ? "— " + left + " undone." : "— purely for fun, apparently."}`;
  }
  function renderMeter() {
    if (elNeedle) elNeedle.style.top = normNeedle() + "%";
    if (elVerdict) elVerdict.textContent = verdict();
    resolveAvatars();
  }

  // ---------- avatar state machine ----------
  // priority ladder: game open (devil active) > bubble showing > site emphasis >
  // idle peek > hidden. prominence (scale/brightness) reflects who's winning.
  function resolveAvatars() {
    const now = Date.now();
    const idle = (now - lastActivityAt) > settings.idleThresholdMs || systemIdle;
    const cat = siteCategory();
    const b = balance();

    // angel
    if (now < angelBubbleUntil) angelState = "active";
    else if (cat === "productive") angelState = "peeking";
    else if (idle && openTaskCount > 0) angelState = "peeking";
    else angelState = "hidden";

    // devil
    if (gameOpen) devilState = "active";
    else if (now < devilBubbleUntil) devilState = "active";
    else if (cat === "distraction") devilState = "peeking";
    else if (idle) devilState = "peeking";
    else devilState = "hidden";

    elAngel.dataset.state = angelState;
    elDevil.dataset.state = devilState;

    // winning side looms: scale by balance
    const angelScale = 1 + Math.max(0, Math.min(0.5, b / 200));
    const devilScale = 1 + Math.max(0, Math.min(0.5, -b / 200));
    elAngel.style.setProperty("--scale", angelScale.toFixed(3));
    elDevil.style.setProperty("--scale", devilScale.toFixed(3));
    elAngel.style.setProperty("--dim", b < -20 ? "0.55" : "1");
    elDevil.style.setProperty("--dim", b > 20 ? "0.55" : "1");
  }

  function flashAngel(text, ms = 4500) {
    elAngelBubble.textContent = text;
    angelBubbleUntil = Date.now() + ms;
    resolveAvatars();
  }
  function flashDevil(text, ms = 4500) {
    elDevilBubble.textContent = text;
    devilBubbleUntil = Date.now() + ms;
    resolveAvatars();
  }
  function presentTask(task) {
    flashAngel(`Do this one: “${task.title}” (+${task.points}). I'll wait. Smugly.`, 8000);
  }

  const DEVIL_LINES = [
    "Psst. One quick game. You've earned it… probably.",
    "That task can wait. This imp can't.",
    "Come on. Five minutes. What's the worst that happens? (Hell. It's Hell.)",
    "You look busy. Let's fix that."
  ];

  // ---------- the fast loop ----------
  function loop() {
    const now = Date.now();
    const dt = (now - lastLoopAt) / 1000;
    lastLoopAt = now;

    const idle = (now - lastActivityAt) > settings.idleThresholdMs || systemIdle;
    const cat = siteCategory();

    // distraction dwell — gated by all four conditions
    if (cat === "distraction" && document.visibilityState === "visible" && windowFocused && !idle && !gameOpen) {
      distractionAccum += dt;
    }
    if (cat === "productive" && document.visibilityState === "visible" && windowFocused && !idle && !gameOpen) {
      productiveAccum += dt;
    }
    // report deltas every ~12s
    if (distractionAccum >= 12) { emit("DISTRACTION_DWELL", { seconds: distractionAccum }); distractionAccum = 0; }
    if (productiveAccum >= 12) { emit("PRODUCTIVE_DWELL", { seconds: productiveAccum }); productiveAccum = 0; }

    // devil tempts on distraction sites, respecting cooldown
    if (!gameOpen && cat === "distraction" && (now - lastDevilOfferAt) > settings.devilCooldownMs) {
      lastDevilOfferAt = now;
      flashDevil(DEVIL_LINES[Math.floor(Math.random() * DEVIL_LINES.length)], 7000);
    }

    resolveAvatars();
    setTimeout(loop, FAST_LOOP_MS);
  }

  // ---------- chrome.idle (system-level) ----------
  try {
    if (chrome.idle && chrome.idle.setDetectionInterval) {
      chrome.idle.setDetectionInterval(15);
      chrome.idle.onStateChanged.addListener((state) => { systemIdle = state !== "active"; });
    }
  } catch (e) {}

  // report pending dwell before the tab goes away
  window.addEventListener("pagehide", () => {
    if (distractionAccum > 0) emit("DISTRACTION_DWELL", { seconds: distractionAccum });
    if (productiveAccum > 0) emit("PRODUCTIVE_DWELL", { seconds: productiveAccum });
    if (gameOpen) reportGameTime();
  });

  // ---------- game panel plumbing ----------
  function openPanel() {
    elPanel.hidden = false;
    elMenu.hidden = false;
    elStage.hidden = true;
    flashDevil("Good choice. Terrible, but good.", 3000);
  }
  function closePanel() {
    if (gameOpen) endGame();
    elPanel.hidden = true;
  }
  function backToMenu() {
    if (gameOpen) endGame();
    elMenu.hidden = false;
    elStage.hidden = true;
  }
  function startGame(kind) {
    elMenu.hidden = true;
    elStage.hidden = false;
    gameOpen = true;
    gameStartedAt = Date.now();
    resolveAvatars();
    const ctx = elCanvas.getContext("2d");
    if (currentGameStop) currentGameStop();
    if (kind === "frenzy") currentGameStop = gameFrenzy(ctx);
    else if (kind === "run") currentGameStop = gameRun(ctx);
    else currentGameStop = gameMatch(ctx);
  }
  function reportGameTime() {
    const secs = Math.round((Date.now() - gameStartedAt) / 1000);
    if (secs > 0) emit("GAME_PLAYED", { seconds: secs });
  }
  function endGame() {
    if (!gameOpen) return;
    reportGameTime();
    gameOpen = false;
    if (currentGameStop) { currentGameStop(); currentGameStop = null; }
    flashDevil("Hah. Meter's dropping. Worth it though, right?", 4000);
    resolveAvatars();
  }

  function setScore(n) { elScore.textContent = "Score: " + n; }
  function setHint(t) { elHint.textContent = t; }

  // ===== Game 1: Pitchfork Frenzy (reflex whack) =====
  function gameFrenzy(ctx) {
    let running = true, score = 0, target = null, spawnAt = 0, timeLeft = 25000, start = Date.now();
    setHint("Click the imps before they vanish. 25 seconds.");
    function spawn() {
      const r = 26;
      target = { x: 30 + Math.random() * 300, y: 40 + Math.random() * 220, r, born: Date.now(), ttl: 900 + Math.random() * 500 };
    }
    function onClick(e) {
      if (!target) return;
      const rect = elCanvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) * (elCanvas.width / rect.width);
      const y = (e.clientY - rect.top) * (elCanvas.height / rect.height);
      if (Math.hypot(x - target.x, y - target.y) <= target.r + 4) { score++; setScore(score); target = null; spawn(); }
    }
    elCanvas.addEventListener("click", onClick);
    spawn();
    function frame() {
      if (!running) return;
      timeLeft = 25000 - (Date.now() - start);
      ctx.clearRect(0, 0, 360, 300);
      ctx.fillStyle = "#2a1020"; ctx.fillRect(0, 0, 360, 300);
      if (target && Date.now() - target.born > target.ttl) { target = null; spawn(); }
      if (target) {
        ctx.font = target.r + "px serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillText("👹", target.x, target.y);
      }
      ctx.fillStyle = "#ffb3c1"; ctx.font = "14px sans-serif"; ctx.textAlign = "left";
      ctx.fillText("⏱ " + Math.max(0, (timeLeft / 1000)).toFixed(1) + "s", 10, 20);
      if (timeLeft <= 0) {
        running = false;
        ctx.fillStyle = "rgba(0,0,0,.6)"; ctx.fillRect(0, 0, 360, 300);
        ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.font = "22px sans-serif";
        ctx.fillText("Imps whacked: " + score, 180, 150);
        setHint("Nice. The devil is delighted. Play again from ‹ back.");
        return;
      }
      requestAnimationFrame(frame);
    }
    setScore(0); frame();
    return () => { running = false; elCanvas.removeEventListener("click", onClick); };
  }

  // ===== Game 2: Hell Run (endless jumper) =====
  function gameRun(ctx) {
    let running = true, score = 0, y = 240, vy = 0, ground = 240, gravity = 0.9, obstacles = [], t = 0, speed = 4, dead = false;
    setHint("Click or press Space to jump the flames.");
    function jump() { if (!dead && y >= ground - 1) vy = -14; else if (dead) restart(); }
    function restart() { dead = false; score = 0; y = ground; vy = 0; obstacles = []; t = 0; speed = 4; setScore(0); }
    function onKey(e) { if (e.code === "Space") { e.preventDefault(); jump(); } }
    elCanvas.addEventListener("click", jump);
    window.addEventListener("keydown", onKey, true);
    function frame() {
      if (!running) return;
      t++;
      if (t % Math.max(40, 90 - Math.floor(score / 3)) === 0) obstacles.push({ x: 360, w: 16 + Math.random() * 14 });
      vy += gravity; y += vy; if (y > ground) { y = ground; vy = 0; }
      ctx.clearRect(0, 0, 360, 300); ctx.fillStyle = "#160812"; ctx.fillRect(0, 0, 360, 300);
      ctx.fillStyle = "#3a1a2a"; ctx.fillRect(0, ground + 22, 360, 40);
      ctx.font = "26px serif"; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      ctx.fillText("🏃", 40, y + 26);
      for (const o of obstacles) {
        o.x -= speed;
        ctx.font = (o.w) + "px serif"; ctx.fillText("🔥", o.x, ground + 26);
        if (!dead && o.x < 40 + 22 && o.x + o.w > 40 && y > ground - 10) dead = true;
        if (o.x + o.w < 0) { obstacles.shift(); if (!dead) { score++; setScore(score); speed = 4 + score * 0.15; } }
      }
      ctx.fillStyle = "#ffcf6b"; ctx.font = "14px sans-serif"; ctx.fillText("Cleared: " + score, 10, 20);
      if (dead) {
        ctx.fillStyle = "rgba(0,0,0,.6)"; ctx.fillRect(0, 0, 360, 300);
        ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.font = "20px sans-serif";
        ctx.fillText("🔥 Toasted at " + score, 180, 140);
        ctx.font = "14px sans-serif"; ctx.fillText("click to run again", 180, 170);
      }
      requestAnimationFrame(frame);
    }
    setScore(0); frame();
    return () => { running = false; elCanvas.removeEventListener("click", jump); window.removeEventListener("keydown", onKey, true); };
  }

  // ===== Game 3: Soul Match (memory) =====
  function gameMatch(ctx) {
    let running = true;
    const symbols = ["😈", "😇", "🔥", "🔱", "👼", "👹"];
    let deck = shuffle([...symbols, ...symbols]).map((s, i) => ({ s, i, up: false, done: false }));
    let first = null, lock = false, matched = 0, moves = 0;
    const cols = 4, rows = 3, cw = 84, ch = 92, pad = 6, ox = 12, oy = 8;
    setHint("Flip two cards. Match all six pairs. The devil counts every peek.");
    function cardAt(x, y) {
      const c = Math.floor((x - ox) / cw), r = Math.floor((y - oy) / ch);
      if (c < 0 || c >= cols || r < 0 || r >= rows) return -1;
      return r * cols + c;
    }
    function onClick(e) {
      if (lock) return;
      const rect = elCanvas.getBoundingClientRect();
      const x = (e.clientX - rect.left) * (elCanvas.width / rect.width);
      const y = (e.clientY - rect.top) * (elCanvas.height / rect.height);
      const idx = cardAt(x, y);
      if (idx < 0 || !deck[idx] || deck[idx].up || deck[idx].done) return;
      deck[idx].up = true; draw();
      if (first === null) { first = idx; }
      else {
        moves++;
        if (deck[first].s === deck[idx].s) {
          deck[first].done = deck[idx].done = true; matched++; first = null;
          if (matched === symbols.length) { setHint("Cleared in " + moves + " moves. Sinfully good."); }
        } else {
          lock = true; const a = first, b = idx; first = null;
          setTimeout(() => { deck[a].up = deck[b].up = false; lock = false; draw(); }, 700);
        }
      }
      setScore(matched + "/" + symbols.length);
    }
    elCanvas.addEventListener("click", onClick);
    function draw() {
      if (!running) return;
      ctx.clearRect(0, 0, 360, 300); ctx.fillStyle = "#1a0e18"; ctx.fillRect(0, 0, 360, 300);
      for (let i = 0; i < deck.length; i++) {
        const r = Math.floor(i / cols), c = i % cols;
        const x = ox + c * cw, y = oy + r * ch;
        ctx.fillStyle = deck[i].done ? "#2c5a3a" : (deck[i].up ? "#5a2c46" : "#3a2233");
        roundRect(ctx, x, y, cw - pad, ch - pad, 10); ctx.fill();
        if (deck[i].up || deck[i].done) {
          ctx.font = "34px serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText(deck[i].s, x + (cw - pad) / 2, y + (ch - pad) / 2);
        } else {
          ctx.fillStyle = "#77556a"; ctx.font = "26px serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
          ctx.fillText("?", x + (cw - pad) / 2, y + (ch - pad) / 2);
        }
      }
    }
    setScore("0/" + symbols.length); draw();
    return () => { running = false; elCanvas.removeEventListener("click", onClick); };
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

  // ---------- go ----------
  refreshState();
  renderMeter();
  loop();

  function CSS() { return `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif; }

    .da-meter { position: fixed; top: 10px; left: 50%; transform: translateX(-50%);
      width: 220px; padding: 6px 10px 8px; background: rgba(18,10,20,.82); color: #fff;
      border: 1px solid rgba(255,255,255,.14); border-radius: 12px; pointer-events: auto;
      backdrop-filter: blur(4px); font-size: 11px; text-align: center; box-shadow: 0 6px 20px rgba(0,0,0,.4); }
    .da-meter-label { font-size: 10px; opacity: .85; letter-spacing: .3px; }
    .da-meter-label.heaven { color: #ffe9a8; }
    .da-meter-label.hell { color: #ff9db0; }
    .da-track { position: relative; height: 96px; width: 20px; margin: 4px auto; border-radius: 10px; overflow: hidden;
      border: 1px solid rgba(255,255,255,.2); }
    .da-zone { position: absolute; left: 0; right: 0; }
    .da-zone.heaven { top: 0; height: 40%; background: linear-gradient(#8fd3ff,#d9f0ff); }
    .da-zone.purg { top: 40%; height: 20%; background: #cbb8cf; }
    .da-zone.hell { bottom: 0; height: 40%; background: linear-gradient(#ff9d54,#c81f3c); }
    .da-needle { position: absolute; left: -4px; width: 28px; height: 4px; background: #fff;
      box-shadow: 0 0 6px #fff, 0 0 2px #000; border-radius: 3px; top: 50%; transition: top .5s cubic-bezier(.4,1.3,.5,1); }
    .da-verdict { margin-top: 4px; font-size: 10.5px; line-height: 1.25; opacity: .95; }

    .da-avatar { position: fixed; bottom: 90px; pointer-events: auto; cursor: pointer; user-select: none;
      transition: transform .5s cubic-bezier(.34,1.56,.64,1), opacity .4s, filter .4s; }
    .da-avatar .da-face { font-size: 54px; line-height: 1; filter: drop-shadow(0 4px 6px rgba(0,0,0,.4)); transition: filter .4s; }
    .da-avatar.angel { left: 0; transform: translateX(-72%) scale(var(--scale,1)); }
    .da-avatar.devil { right: 0; transform: translateX(72%) scale(var(--scale,1)); }
    .da-avatar.angel[data-state="peeking"] { transform: translateX(-38%) scale(var(--scale,1)); }
    .da-avatar.devil[data-state="peeking"]  { transform: translateX(38%) scale(var(--scale,1)); }
    .da-avatar.angel[data-state="active"]  { transform: translateX(6%) scale(var(--scale,1)); }
    .da-avatar.devil[data-state="active"]   { transform: translateX(-6%) scale(var(--scale,1)); }
    .da-avatar[data-state="hidden"] { opacity: .0; }
    .da-avatar[data-state="peeking"] { opacity: .92; }
    .da-avatar[data-state="active"] { opacity: 1; }
    .da-avatar .da-face { opacity: var(--dim, 1); }

    .da-bubble { position: absolute; bottom: 58px; max-width: 190px; padding: 8px 10px; font-size: 12px; line-height: 1.3;
      background: #fff; color: #1b1b1b; border-radius: 12px; box-shadow: 0 6px 18px rgba(0,0,0,.35);
      opacity: 0; transform: translateY(6px); transition: opacity .3s, transform .3s; pointer-events: none; }
    .angel-bubble { left: 4px; }
    .devil-bubble { right: 4px; background: #2a0f1c; color: #ffd9e2; }
    .da-avatar.angel[data-state="active"] .angel-bubble,
    .da-avatar.devil[data-state="active"] .devil-bubble { opacity: 1; transform: translateY(0); }

    .da-gamepanel { position: fixed; right: 16px; bottom: 150px; width: 384px; background: #150a13; color: #fff;
      border: 1px solid rgba(255,255,255,.16); border-radius: 14px; pointer-events: auto; overflow: hidden;
      box-shadow: 0 14px 40px rgba(0,0,0,.55); }
    .da-gp-head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px;
      background: linear-gradient(90deg,#3a0f22,#5a1330); font-weight: 600; }
    .da-gp-close, .da-gp-back { background: transparent; border: 0; color: #fff; cursor: pointer; font-size: 14px; }
    .da-gp-menu { display: flex; flex-direction: column; gap: 8px; padding: 12px; }
    .da-gp-menu button { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; text-align: left;
      background: #241220; color: #fff; border: 1px solid rgba(255,255,255,.12); border-radius: 10px;
      padding: 10px 12px; cursor: pointer; font-size: 14px; }
    .da-gp-menu button small { opacity: .65; font-size: 11px; }
    .da-gp-menu button:hover { background: #3a1a30; }
    .da-gp-stage { padding: 10px 12px 14px; }
    .da-gp-bar { display: flex; align-items: center; gap: 10px; font-size: 12px; margin-bottom: 8px; }
    .da-gp-bar .da-gp-sin { margin-left: auto; color: #ff9db0; }
    .da-canvas { width: 360px; height: 300px; background: #000; border-radius: 8px; display: block; }
    .da-gp-hint { font-size: 11px; opacity: .7; margin-top: 8px; }
  `; }
})();
