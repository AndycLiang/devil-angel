// Devil & Angel — service worker (MV3).
// Role: the coordinator and slow clock. It is the ONLY writer of canonical
// Halo/Sin totals. Content scripts emit events; this worker applies them once
// and writes chrome.storage.local, whose onChanged broadcast re-syncs every tab.
// It is ephemeral: Chrome terminates it when idle, so it never runs a tick loop.
// All time-based work lives on chrome.alarms.

const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULT_SETTINGS = {
  idleThresholdMs: 9000,
  dueLeadWindowMs: 20 * 60 * 1000, // present a task 20 min before it's due
  devilCooldownMs: 75000,          // min gap between devil offers
  overdueSinPerMin: 2,
  overdueSinCapPerTask: 60,
  distractionSinPerMin: 3,
  gameSinPer30s: 1,
  gameSinCapPerSession: 20,
  productiveHaloPerMin: 1,
  productiveHaloCap: 60,
  siteRules: {
    distraction: [
      "youtube.com", "tiktok.com", "reddit.com", "twitter.com", "x.com",
      "instagram.com", "twitch.tv", "netflix.com", "9gag.com",
      "facebook.com", "primevideo.com", "hulu.com"
    ],
    productive: [
      "docs.google.com", "github.com", "notion.so", "instructure.com",
      "canvas.com", "blackboard.com", "coursera.org", "edx.org",
      "stackoverflow.com", "overleaf.com", "sheets.google.com"
    ]
  }
};

// ---------- key helpers ----------
function dayKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function weekKey(d = new Date()) {
  // ISO week number
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = (t.getUTCDay() + 6) % 7;
  t.setUTCDate(t.getUTCDate() - dayNum + 3);
  const firstThursday = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(
    ((t - firstThursday) / DAY_MS - 3 + ((firstThursday.getUTCDay() + 6) % 7)) / 7
  );
  return `${t.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function freshScore() {
  return {
    dayKey: dayKey(),
    weekKey: weekKey(),
    haloToday: 0, sinToday: 0,
    haloWeek: 0, sinWeek: 0,
    gameSinSession: 0,
    history: [] // { dayKey, halo, sin }
  };
}

async function getState() {
  const s = await chrome.storage.local.get(["tasks", "score", "settings"]);
  return {
    tasks: s.tasks || [],
    score: s.score || freshScore(),
    settings: { ...DEFAULT_SETTINGS, ...(s.settings || {}) }
  };
}
async function setState(patch) {
  await chrome.storage.local.set(patch);
}

// Roll the day/week over lazily whenever the worker wakes. No always-on process.
function applyRollover(score) {
  const nowDay = dayKey();
  const nowWeek = weekKey();
  let changed = false;
  if (score.dayKey !== nowDay) {
    (score.history ||= []).push({ dayKey: score.dayKey, halo: score.haloToday, sin: score.sinToday });
    if (score.history.length > 60) score.history = score.history.slice(-60);
    score.haloToday = 0;
    score.sinToday = 0;
    score.gameSinSession = 0;
    score.dayKey = nowDay;
    changed = true;
  }
  if (score.weekKey !== nowWeek) {
    score.haloWeek = 0;
    score.sinWeek = 0;
    score.weekKey = nowWeek;
    changed = true;
  }
  return changed;
}

function addHalo(score, pts) {
  score.haloToday += pts;
  score.haloWeek += pts;
}
function addSin(score, pts) {
  score.sinToday += pts;
  score.sinWeek += pts;
}

// ---------- lifecycle ----------
chrome.runtime.onInstalled.addListener(async () => {
  const cur = await chrome.storage.local.get(["tasks", "score", "settings"]);
  const patch = {};
  if (!cur.tasks) patch.tasks = [];
  if (!cur.score) patch.score = freshScore();
  if (!cur.settings) patch.settings = DEFAULT_SETTINGS;
  if (Object.keys(patch).length) await setState(patch);
  await chrome.alarms.create("tick", { periodInMinutes: 1 });
});
chrome.runtime.onStartup.addListener(async () => {
  await chrome.alarms.create("tick", { periodInMinutes: 1 });
});

// ---------- the slow clock ----------
chrome.alarms.onAlarm.addListener(async (alarm) => {
  const st = await getState();
  let dirty = applyRollover(st.score);

  if (alarm.name === "tick") {
    // overdue penalties, incremental & capped
    const now = Date.now();
    for (const task of st.tasks) {
      if (task.status !== "open" || !task.dueAt) continue;
      if (now <= task.dueAt) continue;
      const minsOver = Math.floor((now - (task.lastOverdueAt || task.dueAt)) / 60000);
      if (minsOver < 1) continue;
      const already = task.overdueSinApplied || 0;
      const room = Math.max(0, st.settings.overdueSinCapPerTask - already);
      const pen = Math.min(room, minsOver * st.settings.overdueSinPerMin);
      if (pen > 0) {
        addSin(st.score, pen);
        task.overdueSinApplied = already + pen;
        task.lastOverdueAt = now;
        dirty = true;
      }
    }
    dirty = true; // rollover check already ran
  } else if (alarm.name.startsWith("due:")) {
    const taskId = alarm.name.slice(4);
    const task = st.tasks.find((t) => t.id === taskId);
    if (task && task.status === "open") {
      await presentTask(task);
    }
  }

  if (dirty) await setState({ tasks: st.tasks, score: st.score });
});

async function presentTask(task) {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = tabs[0];
    if (tab && tab.id != null && /^https?:/.test(tab.url || "")) {
      await chrome.tabs.sendMessage(tab.id, { type: "PRESENT_TASK", task });
      return;
    }
  } catch (e) { /* fall through to notification */ }
  try {
    await chrome.notifications.create(`task-${task.id}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: "😇 The angel has a task for you",
      message: `${task.title} — ${task.points} halo points on the line.`
    });
  } catch (e) { /* notifications may be unavailable */ }
}

// ---------- the single writer ----------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    const st = await getState();
    applyRollover(st.score);
    let handled = true;

    switch (msg.type) {
      case "TASK_COMPLETED": {
        const task = st.tasks.find((t) => t.id === msg.taskId);
        if (task && task.status === "open") {
          task.status = "done";
          task.completedAt = Date.now();
          addHalo(st.score, task.points);
          if (task.alarmName) await chrome.alarms.clear(task.alarmName);
        }
        break;
      }
      case "GAME_PLAYED": {
        const secs = Math.max(0, Number(msg.seconds) || 0);
        const raw = Math.floor(secs / 30) * st.settings.gameSinPer30s;
        const room = Math.max(0, st.settings.gameSinCapPerSession - (st.score.gameSinSession || 0));
        const pen = Math.min(room, raw);
        if (pen > 0) {
          addSin(st.score, pen);
          st.score.gameSinSession = (st.score.gameSinSession || 0) + pen;
        }
        break;
      }
      case "DISTRACTION_DWELL": {
        const secs = Math.max(0, Number(msg.seconds) || 0);
        const pen = (secs / 60) * st.settings.distractionSinPerMin;
        if (pen > 0) addSin(st.score, Math.round(pen * 100) / 100);
        break;
      }
      case "PRODUCTIVE_DWELL": {
        const secs = Math.max(0, Number(msg.seconds) || 0);
        const gain = (secs / 60) * st.settings.productiveHaloPerMin;
        const room = Math.max(0, st.settings.productiveHaloCap - (st.score.productiveHaloDay || 0));
        const applied = Math.min(room, gain);
        if (applied > 0) {
          addHalo(st.score, Math.round(applied * 100) / 100);
          st.score.productiveHaloDay = (st.score.productiveHaloDay || 0) + applied;
        }
        break;
      }
      case "ADD_TASK": {
        const task = normalizeNewTask(msg.task);
        st.tasks.push(task);
        await scheduleDueAlarm(task, st.settings);
        break;
      }
      case "EDIT_TASK": {
        const task = st.tasks.find((t) => t.id === msg.task.id);
        if (task) {
          Object.assign(task, {
            title: msg.task.title ?? task.title,
            size: msg.task.size ?? task.size,
            points: pointsForSize(msg.task.size ?? task.size),
            dueAt: msg.task.dueAt !== undefined ? msg.task.dueAt : task.dueAt
          });
          task.overdueSinApplied = 0;
          task.lastOverdueAt = null;
          await scheduleDueAlarm(task, st.settings);
        }
        break;
      }
      case "DELETE_TASK": {
        const task = st.tasks.find((t) => t.id === msg.taskId);
        if (task && task.alarmName) await chrome.alarms.clear(task.alarmName);
        st.tasks = st.tasks.filter((t) => t.id !== msg.taskId);
        break;
      }
      case "SAVE_SETTINGS": {
        st.settings = { ...st.settings, ...msg.settings };
        break;
      }
      case "GET_STATE": {
        sendResponse({ tasks: st.tasks, score: st.score, settings: st.settings });
        return;
      }
      default:
        handled = false;
    }

    if (handled) {
      await setState({ tasks: st.tasks, score: st.score, settings: st.settings });
      sendResponse({ ok: true, score: st.score, tasks: st.tasks });
    } else {
      sendResponse({ ok: false });
    }
  })();
  return true; // async response
});

function pointsForSize(size) {
  return size === "L" ? 50 : size === "M" ? 25 : 10;
}
function normalizeNewTask(t) {
  const size = t.size || "S";
  return {
    id: t.id || crypto.randomUUID(),
    title: (t.title || "Untitled task").trim(),
    size,
    points: pointsForSize(size),
    dueAt: t.dueAt || null,
    status: "open",
    createdAt: Date.now(),
    completedAt: null,
    alarmName: null,
    overdueSinApplied: 0,
    lastOverdueAt: null
  };
}
async function scheduleDueAlarm(task, settings) {
  if (task.alarmName) await chrome.alarms.clear(task.alarmName);
  if (!task.dueAt) { task.alarmName = null; return; }
  const when = task.dueAt - settings.dueLeadWindowMs;
  const name = `due:${task.id}`;
  task.alarmName = name;
  await chrome.alarms.create(name, { when: Math.max(Date.now() + 1000, when) });
}
