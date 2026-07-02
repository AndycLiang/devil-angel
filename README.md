## Tentative README for a new meme browser extension

**THE CORE CONCEPT**
When you open the app, a **devil avatar sits on the right edge** of the screen and an **angel avatar on the left edge**. The devil constantly tempts you to procrastinate — it offers you mini-games and distractions. The angel shows you your tasks and nudges you to stay productive. Everything you do tips a **Heaven ↔ Hell balance**, and you can check your day or week to see whether you're "headed to Heaven or Hell" based on what you completed versus how much you goofed off.

The tone is **playful and cheeky — it teases you both ways and never moralizes.** The devil is fun and a little seductive, not evil. The angel is encouraging but smug when it wins. Neither side is "correct" — the app enjoys watching you struggle. Think mischievous, not preachy.

**THE AVATARS — BEHAVIOR & ANIMATION (this detail matters, get it right)**
The two avatars are alive and reactive, not static art. They have three visual states:
- **Hidden** — mostly off-screen on their edge when nothing's happening.
- **Peeking** — when idle, they peek partway in from their edge, like the Snapchat "someone's in the chat but not typing yet" presence. Subtle, curious, waiting.
- **Active / speaking** — when they have something to say, they slide fully into view: the angel to present a task or celebrate a completion, the devil to dangle a game or gloat when you procrastinate.
Transitions between states should be smooth and characterful. The devil peeks more eagerly (impatient, tempting); the angel peeks more gently. Their **size and prominence also reflect who's winning** — when you're being productive, the angel is bigger and brighter and the devil sulks/shrinks; when you're procrastinating, the devil looms and the angel dims. This live tug-of-war is the soul of the app.

**THE SOUL / JUDGMENT SYSTEM — CORE LOGIC (build exactly this)**
- Completing a task earns **Halo points (+)**. Point value scales with the task (let the user set a task as small/medium/large → e.g. +10 / +25 / +50).
- Engaging with a devil distraction earns **Sin points (–)**, scaled to time spent in it (e.g. –1 per 30 seconds in a mini-game, capped per session so it's funny not punishing).
- **Ignoring tasks that are due also accrues Sin points** over time — you can't game it by simply never logging distractions. Neglect drags you down too.
- The **Soul Meter** is the running net balance (Halo minus Sin) over the selected window. A clearly visualized needle/bar swings between a Hell zone (bottom) and Heaven zone (top), with purgatory in the middle.
- **Day view and Week view:** show the balance for today and for the week, with a verdict readout ("Current destination: Purgatory, leaning Heaven 😇" / "You're going to Hell this week 😈 — 4 tasks left, get moving"). The verdict tone is playful and reacts to the specifics.
- Include a simple **daily reset + weekly rollup** so each day is fresh but the week accumulates.

**THE DEVIL'S DISTRACTIONS — REAL, BUILT-IN MINI-GAMES**
The devil actually offers **real, playable mini-games built into the app** — not links out, not placeholders. Build at least **2–3 genuinely playable ones** (e.g. a quick reflex/tapping game, a simple endless-style game, a memory or match game — your call, keep them lightweight but real and fun). When the user plays, the Sin counter ticks up and the devil gloats. The whole joke is that the games are *actually enjoyable*, which is exactly why the devil is dangerous.

**THE ANGEL'S TASK SYSTEM**
- Add / edit / complete / delete tasks. Each task has a title, a size (small/medium/large → point value), and optionally a due time.
- Completing a task triggers an angel celebration animation and adds Halo points.
- The angel surfaces what's due and gently (or smugly) reminds you.

**WHAT TO DELIVER**

**Part 1 — Technical Spec.** Before writing code, lay out: the full app architecture, the data model (tasks, points, sessions, daily/weekly state), the exact point/scoring math, the avatar state machine (hidden → peeking → active, plus the winning/losing prominence logic and what triggers each transition), the screen/layout structure, and how state persists during the session. Make the logic complete and unambiguous — someone should be able to read this spec and understand exactly how every number and animation is decided.

**Part 2 — Working Prototype.** Then build it as a **single self-contained file that runs in the browser**, fully clickable and functional: real tasks, real scoring, a real live Soul Meter that moves, the peeking/active avatar animations, and the real playable mini-games. It should genuinely work end-to-end so I can add a task, complete it and watch the angel win, then get tempted into a game and watch the meter swing toward Hell. Prioritize that the core loop actually functions over visual polish — but make it feel alive and characterful.

**CONSTRAINTS & GUIDANCE**
- Do NOT use browser localStorage/sessionStorage — keep all state in memory for the prototype.
- Make deliberate design choices and state your reasoning where it matters (point values, animation timing, which mini-games) so I can override you.
- The feel should be mischievous and alive — this is a game first, a productivity tool second. If it feels like a boring to-do list with clip art, it's wrong.
## Language & stack

**TypeScript**, compiled to JavaScript via a lightweight bundler (esbuild or Vite). Extensions ship JS, so the TS is a build-time layer — but for a state machine this intricate (avatar states, scoring, scheduling, cross-tab sync) static typing prevents a class of bugs that would otherwise surface only at runtime inside an injected page you can't easily debug.

**Manifest V3** — the required standard for new Chromium extensions (Chrome/Edge). MV2 is deprecated.

**Vanilla TS + CSS for the overlay UI**, not React. The overlay is injected into *every page the user visits*, so weight matters; a framework runtime on every page is wasteful. The avatars are driven by a small hand-written state machine plus CSS transitions. **Canvas** for the mini-games.

So: TypeScript + HTML/CSS + Canvas, on top of the MV3 extension APIs (`chrome.storage`, `chrome.alarms`, `chrome.idle`, `chrome.tabs`, `chrome.runtime`).

## The three-part architecture — and the constraint that forces it

An MV3 extension has three execution contexts, and the logic *must* be split across them in a specific way because of one hard rule.

**The constraint:** In MV3 the background is a **service worker**, not a persistent page. Chrome **terminates it after a short period of inactivity — on the order of 30 seconds** — and restarts it when an event fires. It loses all in-memory state on termination. This means you **cannot** run the per-second "tick loop" from the previous design inside the service worker and expect it to survive. A naive `setInterval` in the background dies within a minute.

That single fact splits the app cleanly:

**1. Content script — the real-time engine.** Injected into every page, it runs in the page's normal, persistent event loop for as long as that tab is open. This is the *only* place a per-second/per-frame loop can reliably live. It owns: idle detection, avatar animation, detecting the current site, measuring distraction/productive dwell time, and rendering the mini-games. It does **not** own the canonical score.

**2. Service worker — the coordinator and slow clock.** Ephemeral, event-driven. It owns the authoritative state mutations, scheduling of due-task reminders, and cross-tab coordination. It wakes on events (alarms, messages, tab updates), does its work, writes to storage, and is allowed to die between events.

**3. `chrome.storage.local` — the single source of truth.** Tasks, points, daily/weekly totals. Both other contexts read it; the service worker is the authority that writes score changes. Critically, `chrome.storage.onChanged` **fires in every context** — this is the mechanism that keeps all open tabs' displays in sync.

## Where the "tick" actually lives

The previous single tick loop is now two loops at two cadences:

**Fast loop (content script):** `requestAnimationFrame` or `setInterval` at ~250ms–1s. Per iteration it updates the idle timer, reads the current site category, resolves and animates avatar state via the priority ladder, and locally accumulates distraction/productive seconds. This is what makes the avatars feel alive.

**Slow loop (service worker via `chrome.alarms`):** `chrome.alarms` wakes the terminated worker on a schedule. Its **minimum granularity is roughly one minute** — you cannot get sub-minute alarms in a released extension. So the alarm handles coarse, time-based work: applying overdue penalties, authoritative time-based accruals, daily/weekly rollover checks, and firing due-task reminders. Anything needing sub-minute precision stays in the content script.

For transient coordination state the worker needs to survive its own termination *within a browsing session*, use **`chrome.storage.session`** — in-memory, cleared when the browser closes, readable by the service worker, and it persists across service-worker restarts inside the session. Good for things like "when did the devil last make an offer" that shouldn't hit disk.

## Idle / peek detection

Two complementary signals:

**Page-level (content script):** listeners on `mousemove`, `keydown`, `scroll`, `click`, each resetting a `lastActivityAt` timestamp. The fast loop compares `Date.now() - lastActivityAt` against an ~8–10s threshold. Crossing it flips the tab to **idle**, which triggers the peek. This is finer-grained than the platform API and is what produces the Snapchat-style "you went quiet" peek.

**System-level (`chrome.idle`):** `chrome.idle.setDetectionInterval` (minimum **15 seconds**) plus the `onStateChanged` event reports `active` / `idle` / `locked` for the *whole machine*. Use this as a secondary signal for "user physically walked away," which is a deeper state than "quiet on this page" — the avatars can fully retreat rather than peek.

## Site classification — the extension-only superpower

The content script reads `window.location.hostname` and matches it against a **ruleset** with three categories, seeded with defaults and fully user-editable:

- **Distraction** — youtube, tiktok, reddit, x/twitter, instagram, twitch, netflix, common game domains.
- **Productive** — docs.google, github, notion, your LMS (Canvas/Blackboard), coursera, etc.
- **Neutral** — everything unmatched.

This category drives avatar behavior and scoring. On a **distraction** domain the devil is emboldened — it peeks more aggressively, gloats, and Sin begins to accrue by dwell time. On a **productive** domain the angel is emboldened and an optional small "focus bonus" accrues. This is the mechanic a standalone page simply cannot do, and it should be central to the design.

## Distraction-dwell accrual — the gating logic

You must **not** penalize a distraction site sitting in a background tab. Sin accrues only when **all** of these hold, checked each fast-loop iteration:

1. Current domain is classified **distraction**, AND
2. `document.visibilityState === 'visible'`, AND
3. the window is focused (track via `window` `focus`/`blur` events), AND
4. the user is **not** idle (per the idle detector above).

Only under all four does a distraction-seconds counter increment. Every ~10–15s the content script **reports the accumulated delta** to the service worker; the worker applies it to the canonical Sin total. The same gating, inverted, governs the optional productive-focus bonus.

## How it knows when to present a task

Not by polling. When a task with a `dueAt` is created or edited, the service worker registers a **`chrome.alarms` alarm** keyed to that task, set to fire at `dueAt − leadWindow` (e.g. 20 minutes before). When the alarm fires:

1. The worker wakes, re-reads state, confirms the task is still open.
2. It locates a target tab — `chrome.tabs.query({ active: true, lastFocusedWindow: true })` — and dispatches a **"present task"** command to that tab's content script via `chrome.tabs.sendMessage`. The angel slides in and presents *that specific task*.
3. If no suitable tab exists (all minimized, browser unfocused), it falls back to a **`chrome.notifications`** system notification so the reminder isn't lost.

Overdue handling is the per-minute alarm's job: each wake, it scans open tasks whose `dueAt` has passed and applies the overdue Sin penalty incrementally. This is event/alarm-driven rather than loop-driven precisely because the loop can't be trusted to survive in the background.

Tasks with **no `dueAt`** get no alarm; instead the content script's idle rule surfaces them — on sustained idle with open tasks, the angel presents the highest-value undone one. And it presents **one item at a time**, queued by urgency then point value, never dogpiling.

## Cross-tab coherence — the double-counting problem

With five tabs open, there are five content scripts. If each independently mutated the score, playing one game would get counted five times. The solution is a strict **single-writer** model resembling event sourcing:

- Content scripts never write score directly. They **emit events** to the service worker via `chrome.runtime.sendMessage`: `TASK_COMPLETED`, `GAME_PLAYED(seconds)`, `DISTRACTION_DWELL(seconds)`, `PRODUCTIVE_DWELL(seconds)`.
- The **service worker is the only writer** of canonical Halo/Sin totals in `chrome.storage.local`. It applies each event once.
- `chrome.storage.onChanged` then broadcasts the new totals to **every** content script, which re-render their Soul Meter from the authoritative value.

For responsiveness, content scripts render **optimistically** (show the meter move immediately on a local action) and then **reconcile** when the `onChanged` event arrives. This is the standard optimistic-UI-plus-authoritative-backend pattern and it eliminates cross-tab drift and double counting.

## Overlay rendering — injecting UI into arbitrary pages

The avatars, Soul Meter, and game panel are injected by the content script, and they must neither be broken by the host page's CSS nor leak styles into it. Mechanics:

- Attach a **Shadow DOM** root to a single top-level injected container; render all extension UI inside it with a stylesheet scoped to that shadow root. This fully isolates styles both directions.
- The container is `position: fixed`, high `z-index`, and **`pointer-events: none`** so it doesn't block the underlying page — with `pointer-events: auto` on only the interactive elements (the avatars, the meter, the game panel). The user clicks through empty overlay space normally but can still interact with the avatars.
- Any bundled assets the mini-games load (sprites, sounds) must be declared in the manifest's **`web_accessible_resources`** in MV3, or the page context is forbidden from loading them.

The avatars' position/size each frame is a pure function of resolved state: `hidden` → translated off-edge; `peeking` → partially in; `active` → fully in and scaled up for the winning side. CSS transitions handle the smooth movement; the state machine only sets the target state.

## Storage schema

`chrome.storage.local`:

```
{
  tasks: [
    { id, title, size: 'S'|'M'|'L', points: 10|25|50,
      dueAt: number|null, status: 'open'|'done',
      createdAt, completedAt, alarmName }
  ],
  score: {
    dayKey: 'YYYY-MM-DD', weekKey: 'YYYY-Www',
    haloToday, sinToday, haloWeek, sinWeek
  },
  settings: {
    idleThresholdMs: 9000,
    dueLeadWindowMs: 1200000,        // 20 min
    devilCooldownMs: 75000,
    overdueSinPerMin, distractionSinPerMin,
    gameSinPer30s, gameSinCapPerSession,
    productiveHaloPerMin, productiveHaloCap,
    siteRules: { distraction: [...], productive: [...] }
  }
}
```

`chrome.storage.session` (in-memory): `{ lastDevilOfferAt, currentSiteCategory, ... }`.

Avatar visual state stays **local to each content script** (it's per-tab presentation, not shared truth) and is never persisted.

## Scoring math (consolidated)

- **Task complete:** `+points` by size (S/M/L → 10/25/50).
- **Overdue:** `−overdueSinPerMin` per minute past `dueAt`, applied by the per-minute alarm, capped per task.
- **Distraction dwell:** `−distractionSinPerMin`, gated by the four-condition rule, reported as deltas.
- **Game played:** `−gameSinPer30s` per 30s in a game, capped per session so it stays playful.
- **Productive focus bonus (optional):** `+productiveHaloPerMin`, capped.
- **Soul balance** over the window = `halo − sin`. Needle position = that balance normalized/clamped to the meter's range, with a Hell zone, Purgatory band, and Heaven zone.

## Daily / weekly reset

On every service-worker wake (alarm) and on content-script load, compute the current `dayKey` and `weekKey` from the system clock. If the stored `dayKey` differs from the current one, roll the finished day's `haloToday`/`sinToday` into history (or reset), then update `dayKey`. Apply the same rollover logic weekly against `weekKey`. This yields the "fresh each day, accumulating across the week" behavior without any always-on process — it's reconciled lazily whenever a context wakes.

## Manifest & permissions

`manifest.json` (MV3) declares:

- `"permissions"`: `"storage"`, `"alarms"`, `"idle"`, `"tabs"`, `"notifications"`
- `"host_permissions"`: `"<all_urls>"` — so content scripts inject everywhere and the worker can message the active tab. (This triggers a broad permission warning at install; it's inherent to an overlay-everywhere design and worth stating to users.)
- `"background"`: `{ "service_worker": "sw.js", "type": "module" }`
- `"content_scripts"`: `[{ "matches": ["<all_urls>"], "js": ["content.js"], "run_at": "document_idle" }]`
- `"web_accessible_resources"`: game assets, matched to `<all_urls>`

## Firefox portability (brief)

Firefox supports MV3 but with API divergences (the promise-based `browser.*` namespace, event-page vs. service-worker background differences). If cross-browser matters, write against `browser.*` via the **`webextension-polyfill`** shim so the same codebase runs on both; otherwise target Chromium MV3 first.

---

That's the full machinery: **content-script real-time loop + service-worker alarm clock + storage-as-truth**, with site classification as the new behavioral driver, all shaped by the MV3 service-worker lifecycle constraint.

Want me to now compile everything from this thread — the concept, the playful devil/angel tone, the mini-games, this extension architecture, and the deliverable framing — into the single ready-to-paste Fable 5 prompt, with all these thresholds and the language choice written in as hard requirements so it builds precisely this?
