/* Devil & Angel — popup. The angel's task console + the soul dashboard.
 * The popup only reads state and sends intents; the service worker is the
 * single writer, so nothing here mutates score directly. */

const $ = (s) => document.querySelector(s);
let view = "day";           // "day" | "week"
let selectedSize = "S";
let state = { tasks: [], score: {}, settings: {} };

function send(type, extra) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type, ...extra }, (res) => { void chrome.runtime.lastError; resolve(res); });
  });
}
async function load() {
  const res = await send("GET_STATE");
  if (res) state = res;
  render();
}

function halo() { return view === "day" ? (state.score.haloToday || 0) : (state.score.haloWeek || 0); }
function sin() { return view === "day" ? (state.score.sinToday || 0) : (state.score.sinWeek || 0); }
function balance() { return Math.round((halo() - sin()) * 10) / 10; }
function openTasks() { return state.tasks.filter((t) => t.status === "open"); }

function verdictText() {
  const b = balance();
  const left = openTasks().length;
  const scope = view === "day" ? "today" : "this week";
  if (b >= 40) return `Destination: Heaven 😇 — smug looks good on you (${scope}).`;
  if (b >= 10) return `Purgatory, leaning Heaven 😇 ${scope}.`;
  if (b > -10) return `Dead even in Purgatory. ${left ? left + " open task" + (left === 1 ? "" : "s") + " could tip it." : "Pick a side."}`;
  if (b > -40) return `Sliding toward Hell 😈 ${left ? "— " + left + " task" + (left === 1 ? "" : "s") + " left, get moving." : ""}`;
  return `You're going to Hell ${scope} 😈 ${left ? "— " + left + " undone." : "— on vibes alone."}`;
}

function fmtDue(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const t = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return sameDay ? `due ${t}` : `due ${d.toLocaleDateString([], { month: "short", day: "numeric" })} ${t}`;
}

function render() {
  // meter needle: balance clamped [-100,100] -> 0..100% left
  const b = balance();
  const pct = ((Math.max(-100, Math.min(100, b)) + 100) / 200) * 100;
  $(".needle").style.left = pct + "%";
  $("#halo").textContent = Math.round(halo());
  $("#sin").textContent = Math.round(sin());
  $("#bal").textContent = (b > 0 ? "+" : "") + b;
  $("#verdict").textContent = verdictText();

  const open = openTasks().sort((a, c) => {
    const ad = a.dueAt || Infinity, cd = c.dueAt || Infinity;
    if (ad !== cd) return ad - cd;
    return c.points - a.points;
  });
  $("#openCount").textContent = open.length;
  $("#empty").hidden = open.length !== 0;
  const list = $("#taskList"); list.innerHTML = "";
  const now = Date.now();
  for (const t of open) {
    const li = document.createElement("li");
    li.className = "task" + (t.dueAt && t.dueAt < now ? " overdue" : "");
    li.innerHTML = `
      <button class="iconbtn done-btn" title="Complete">☐</button>
      <div class="grow">
        <div class="t-title"></div>
        <div class="t-meta"><span class="badge ${t.size}">${t.size} +${t.points}</span> <span class="due"></span></div>
      </div>
      <button class="iconbtn del-btn" title="Delete">🗑</button>`;
    li.querySelector(".t-title").textContent = t.title;
    li.querySelector(".due").textContent = t.dueAt ? (t.dueAt < now ? "⏰ overdue" : fmtDue(t.dueAt)) : "";
    li.querySelector(".done-btn").addEventListener("click", async () => { await send("TASK_COMPLETED", { taskId: t.id }); await load(); });
    li.querySelector(".del-btn").addEventListener("click", async () => { await send("DELETE_TASK", { taskId: t.id }); await load(); });
    list.appendChild(li);
  }

  const doneToday = state.tasks.filter((t) => t.status === "done" &&
    t.completedAt && new Date(t.completedAt).toDateString() === new Date().toDateString());
  $("#doneCount").textContent = doneToday.length;
  const dl = $("#doneList"); dl.innerHTML = "";
  for (const t of doneToday) {
    const li = document.createElement("li");
    li.className = "task done";
    li.innerHTML = `<span class="grow"><span class="t-title"></span></span><span class="badge ${t.size}">+${t.points}</span>`;
    li.querySelector(".t-title").textContent = t.title;
    dl.appendChild(li);
  }

  const sr = state.settings.siteRules || { distraction: [], productive: [] };
  if (document.activeElement !== $("#distSites")) $("#distSites").value = (sr.distraction || []).join(", ");
  if (document.activeElement !== $("#prodSites")) $("#prodSites").value = (sr.productive || []).join(", ");
}

// ---- interactions ----
document.querySelectorAll(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active"); view = btn.dataset.view; render();
  }));

$("#sizes").addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  document.querySelectorAll("#sizes button").forEach((x) => x.classList.remove("active"));
  b.classList.add("active"); selectedSize = b.dataset.size;
});

async function addTask() {
  const title = $("#title").value.trim();
  if (!title) { $("#title").focus(); return; }
  const dueRaw = $("#due").value;
  const dueAt = dueRaw ? new Date(dueRaw).getTime() : null;
  await send("ADD_TASK", { task: { title, size: selectedSize, dueAt } });
  $("#title").value = ""; $("#due").value = "";
  await load(); $("#title").focus();
}
$("#addBtn").addEventListener("click", addTask);
$("#title").addEventListener("keydown", (e) => { if (e.key === "Enter") addTask(); });

$("#saveRules").addEventListener("click", async () => {
  const parse = (v) => v.split(",").map((s) => s.trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")).filter(Boolean);
  const siteRules = { distraction: parse($("#distSites").value), productive: parse($("#prodSites").value) };
  await send("SAVE_SETTINGS", { settings: { siteRules } });
  await load();
});

chrome.storage.onChanged.addListener((changes, area) => { if (area === "local") load(); });
load();
