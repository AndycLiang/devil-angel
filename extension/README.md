# Devil & Angel 😇😈

A Manifest V3 Chrome/Edge extension prototype. A **devil** sits on the right edge
of every page and tempts you into built-in mini-games; an **angel** on the left
holds your tasks and nudges you to finish them. Everything you do swings a live
**Heaven ↔ Hell Soul Meter**. Playful and cheeky — it teases you both ways and
never moralizes.

> Prototype status: fully functional core loop. Add a task, complete it and watch
> the angel win; get tempted into a game and watch the meter swing toward Hell.

## Load it in Chrome (unpacked — no build step)

1. Open `chrome://extensions`.
2. Toggle **Developer mode** on (top-right).
3. Click **Load unpacked** and select **this `extension/` folder** (the one with `manifest.json`).
4. The **Devil & Angel** icon appears in the toolbar. Pin it.

Works the same in Edge at `edge://extensions`.

## Try the core loop (2 minutes)

1. **Add a task.** Click the toolbar icon. Type a task, pick a size
   (S +10 / M +25 / L +50), optionally set a due time, hit **Add**.
2. **Complete it.** Click the ☐ next to a task. Halo points jump and the Soul
   Meter needle climbs toward Heaven. The popup verdict updates ("leaning
   Heaven 😇").
3. **Get tempted.** Open a distraction site (e.g. youtube.com or reddit.com — the
   default distraction list). The **devil peeks in from the right** and taunts
   you. Sit on the page and Sin quietly accrues.
4. **Play a game.** Click the devil. Pick **Pitchfork Frenzy**, **Hell Run**, or
   **Soul Match** — all real and playable. While you play, the Sin counter ticks
   and the meter swings toward Hell. The whole joke is the games are actually fun.
5. **Watch the avatars fight.** When you're productive the angel grows and
   brightens while the devil shrinks; when you procrastinate it flips. Go idle for
   ~10s and whichever side is relevant peeks in, Snapchat-style.
6. **Due reminders.** Give a task a due time a few minutes out; ~20 min before due
   (or immediately for near times) the angel slides in on your active tab to
   present it. If no tab is focused, you get a system notification.

Open two tabs to see cross-tab sync: completing a task or playing a game in one
updates the meter in both, and a game is only counted once (single-writer model).

## File structure

The runnable extension lives in this `extension/` folder. Andy's original concept
spec is the repo-root `README.md`; the expanded Part-1 technical spec is the
repo-root `SPEC.md`.

```
devil-angel/                 (repo root)
├── README.md                Original concept spec (unchanged)
├── SPEC.md                  Part 1 — full technical spec (architecture, data model, scoring, state machine)
└── extension/               ← load THIS folder as "Load unpacked"
    ├── manifest.json        MV3 manifest (storage, alarms, idle, tabs, notifications; <all_urls>)
    ├── background/sw.js     Service worker: single writer, alarms, scoring, rollover, due reminders
    ├── content/content.js   Real-time engine: fast loop, avatars, Soul Meter, mini-games (Shadow DOM overlay)
    ├── popup/               Task console + soul dashboard (popup.html / popup.js / popup.css)
    ├── icons/               16/32/48/128 PNGs
    └── README.md            This file
```

## How the pieces fit (short version)

- The **content script** runs the ~500ms loop that makes the avatars alive,
  classifies the current site, and measures dwell time. It emits events; it never
  writes the score.
- The **service worker** is the single writer of Halo/Sin in
  `chrome.storage.local`, schedules due reminders with `chrome.alarms`, and runs a
  per-minute tick for overdue penalties and day/week rollover. It's allowed to die
  between events (MV3 constraint), so no logic depends on it staying alive.
- `chrome.storage.onChanged` broadcasts every change to all tabs and the popup.

Full details, scoring math, and the avatar state machine are in the repo-root **SPEC.md**.

## Scoring at a glance

| Event | Effect |
|---|---|
| Complete a task | +10 / +25 / +50 (S/M/L) |
| Task goes overdue | −2 / min (cap 60/task) |
| Sit on a distraction site (focused, visible, active) | −3 / min |
| Play a mini-game | −1 per 30s (cap 20/session) |
| Focus on a productive site | +1 / min (cap 60/day) |

All thresholds live in `DEFAULT_SETTINGS` in `background/sw.js` and are easy to
tweak. You can edit the distraction/productive site lists from the popup.

## Known gaps / assumptions

- Vanilla JS instead of TypeScript (loads unpacked with no build step; TS port is
  mechanical). Avatars are styled emoji, not custom art. See SPEC.md → "Prototype
  deviations" for the full list and reasoning.
- Broad `<all_urls>` host permission is inherent to an overlay-everywhere design;
  Chrome shows a broad-permission warning at install. That's expected.
