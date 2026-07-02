# Devil & Angel — Technical Spec (Part 1)

This is the build spec the prototype in this branch implements (code under `extension/`). It follows the
concept and the MV3 architecture laid out in the repo README, and resolves the
README's one internal tension (an early "single self-contained file" framing vs.
the later, detailed MV3 three-context architecture) in favor of the MV3 design,
because the site-classification superpower and cross-tab behavior only exist as a
real browser extension.

## 1. App architecture — three execution contexts

MV3 forces the logic across three contexts because the background is an
ephemeral **service worker** that Chrome kills after ~30s idle and restarts on
events. It loses in-memory state, so no per-second loop can live there.

- **Content script (`content/content.js`) — the real-time engine.** Injected into
  every page, runs in the page's persistent event loop. Owns the fast loop
  (~500ms): idle detection, site classification, avatar animation, distraction /
  productive dwell measurement, Soul Meter rendering, and the mini-games. It
  never writes canonical score.
- **Service worker (`background/sw.js`) — coordinator + slow clock.** Ephemeral,
  event-driven. The **single writer** of Halo/Sin. Applies events once, schedules
  due-task reminders via `chrome.alarms`, runs a per-minute tick for overdue
  penalties and day/week rollover. Allowed to die between events.
- **`chrome.storage.local` — single source of truth.** Tasks, points, day/week
  totals. `chrome.storage.onChanged` fires in every context and keeps all open
  tabs in sync.

## 2. Data model (`chrome.storage.local`)

```
tasks: [{ id, title, size:'S'|'M'|'L', points:10|25|50, dueAt:number|null,
          status:'open'|'done', createdAt, completedAt, alarmName,
          overdueSinApplied, lastOverdueAt }]
score: { dayKey:'YYYY-MM-DD', weekKey:'YYYY-Www',
         haloToday, sinToday, haloWeek, sinWeek,
         gameSinSession, productiveHaloDay, history:[{dayKey,halo,sin}] }
settings: { idleThresholdMs, dueLeadWindowMs, devilCooldownMs,
            overdueSinPerMin, overdueSinCapPerTask, distractionSinPerMin,
            gameSinPer30s, gameSinCapPerSession, productiveHaloPerMin,
            productiveHaloCap, siteRules:{ distraction:[], productive:[] } }
```

Avatar visual state (hidden/peeking/active, scale, dim) is per-tab presentation
and is **never persisted**.

## 3. Scoring math (exact)

| Event | Effect |
|---|---|
| Task complete | `+points` by size: S/M/L → **+10 / +25 / +50** |
| Overdue task | `−overdueSinPerMin` (**2**/min) past `dueAt`, applied by the per-minute alarm, capped at **60**/task |
| Distraction dwell | `−distractionSinPerMin` (**3**/min), only under the 4-condition gate, reported as deltas |
| Game played | `−gameSinPer30s` (**1** per 30s in a game), capped at **20**/session |
| Productive focus | `+productiveHaloPerMin` (**1**/min), capped at **60**/day |

**Soul balance** over the window = `halo − sin`. Needle position = balance
clamped to `[-100, 100]`, mapped onto a track with a Hell zone (bottom 40%),
Purgatory band (middle 20%), and Heaven zone (top 40%).

Defaults are deliberate and all live in `DEFAULT_SETTINGS` in `sw.js` so they're
easy to override. Rationale: task points reward finishing over fiddling; the game
cap keeps distraction *funny not punishing*; overdue accrual means you can't game
it by never logging distractions.

## 4. Distraction-dwell gate (checked each fast-loop tick)

Sin accrues only when **all** hold: (1) current domain classified
**distraction**, (2) `document.visibilityState === 'visible'`, (3) window focused,
(4) user not idle. The content script accumulates seconds and reports the delta to
the worker every ~12s; the worker applies it to the canonical Sin total. The same
gate, inverted, governs the optional productive Halo bonus. Background distraction
tabs never accrue.

## 5. Avatar state machine

Three states per avatar: **hidden** (off its edge), **peeking** (partway in on
idle / matching site category), **active** (fully in, speaking). Resolved every
tick by a priority ladder:

- **Angel:** active while a bubble is showing (task presented / celebration) →
  peeking on productive sites or on sustained idle with open tasks → else hidden.
- **Devil:** active while a game is open or a taunt bubble shows → peeking on
  distraction sites or on idle → else hidden.

**Prominence reflects who's winning:** each avatar's `--scale` grows with its side
of the balance (up to 1.5×) and the losing side dims (`--dim` 0.55). CSS
transitions do the smooth movement; the state machine only sets the target.

Idle uses two signals: page-level activity listeners vs. an ~9s threshold
(fine-grained "you went quiet" peek), plus `chrome.idle` (15s min) for
"walked away from the machine."

## 6. Due-task presentation & overdue

When a task with `dueAt` is created/edited, the worker registers a
`chrome.alarms` alarm at `dueAt − dueLeadWindowMs` (20 min lead). On fire it
re-reads state, confirms the task is still open, finds the active tab
(`chrome.tabs.query({active:true,lastFocusedWindow:true})`) and sends
`PRESENT_TASK`; the angel slides in with that specific task. If no suitable tab
exists it falls back to a `chrome.notifications` system notification. Tasks with
no `dueAt` are surfaced by the content script's idle rule (angel presents the
highest-value undone one). Overdue penalties are the per-minute alarm's job.

## 7. Cross-tab coherence — single writer

Content scripts never write score. They emit `TASK_COMPLETED`,
`GAME_PLAYED(seconds)`, `DISTRACTION_DWELL(seconds)`, `PRODUCTIVE_DWELL(seconds)`
to the worker via `chrome.runtime.sendMessage`. The worker is the only writer;
`chrome.storage.onChanged` broadcasts new totals to every content script and the
popup, which re-render. This eliminates the five-tabs-count-a-game-five-times
double-counting problem.

## 8. Overlay rendering

A single `position:fixed`, top-`z-index` container attaches a **Shadow DOM** root,
so host-page CSS can't break the UI and the UI can't leak into the page. The
container is `pointer-events:none` with `pointer-events:auto` only on the avatars,
meter, and game panel, so the user clicks through empty overlay space. Mini-games
render on a `<canvas>` inside the panel.

## 9. Daily / weekly reset

On every worker wake and content-script load, compute the current `dayKey` /
`weekKey`. If the stored key differs, roll the finished period into `history`
(day) or reset (week) and update the key. Fresh each day, accumulating across the
week, with no always-on process — reconciled lazily.

## Prototype deviations from the README (stated on purpose)

- **Vanilla JS, not TypeScript.** The README prefers TS compiled via a bundler.
  This prototype ships plain JS so it loads **unpacked with zero build step** —
  the fastest path to "test it in Chrome." Porting to TS + esbuild is mechanical
  and doesn't change the architecture.
- **Avatars are styled emoji (😇 / 😈), not custom sprite art.** Keeps the payload
  tiny and the states/animation legible; swapping in art is a CSS/asset change.
- **`chrome.storage.session` not used yet.** The README suggests it for transient
  worker coordination (`lastDevilOfferAt`); this prototype keeps the devil
  cooldown per-tab in the content script, which is enough for a single-session
  demo. Easy to promote later.
