// AI 圆桌 replay: plays back exported meetings (meetings/*.json) one message at a time.
// Everything the models wrote is untrusted text: Markdown goes through marked, then DOMPurify,
// before it reaches the page; without the two libraries it is shown as plain text.
"use strict";

const NAMES = { user: "提问者", claude: "Claude", codex: "Codex" };
const COLORS = { claude: "var(--claude)", codex: "var(--codex)", user: "var(--you)" };
const OPENING = { independent: "独立初答", sequential: "顺序发言" };
const INTENTS = { converge: "建议收束", ask_user: "想问提问者" };
const DOING = {
  opening: "写初答", sequential_opening: "开场", first_reply: "读对方的初答", reply: "想怎么回应",
  user_reply: "回应提问者", mention: "回答点名", topic_reply: "开场", confirm_converge: "核对对方的收束",
  confirm_ask: "核对对方的问题",
};

const $ = (s) => document.querySelector(s);
const feed = $("#feed");
const ui = {
  chips: $("#chips"), date: $("#m-date"), topic: $("#m-topic"), roles: $("#m-roles"), play: $("#play"),
  step: $("#step"), all: $("#all"), bar: $("#bar"), count: $("#count"), thinking: $("#thinking"),
  thinkingText: $("#thinking-text"),
};
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

let meeting = null; // current exported meeting
let units = []; // what gets revealed, in order: {msg} or {minutes: true}
let shown = 0; // how many units are on screen
let playing = false;
let speed = 1;
let gen = 0; // bumps on every pause / switch, so a stale playback loop stops by itself
let following = true; // keep the newest card in view unless the reader scrolled away
let pairEl = null; // container for side-by-side independent openings

$("#year").textContent = new Date().getFullYear();

// ---------- helpers ----------

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k === "style") el.style.cssText = v;
    else el.setAttribute(k, v);
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false));
  return el;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const firstLine = (t, n = 70) => {
  const line = (t.split("\n").find((s) => s.trim()) || "").trim()
    .replace(/^(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/, "").replace(/\*\*|__|`/g, "");
  return line.length > n ? line.slice(0, n) + "…" : line;
};

let purifyHooked = false;
function renderMarkdown(container, text) {
  if (window.marked && window.DOMPurify) {
    if (!purifyHooked) {
      window.DOMPurify.addHook("afterSanitizeAttributes", (node) => {
        if (node.tagName === "A") { node.setAttribute("target", "_blank"); node.setAttribute("rel", "noopener noreferrer"); }
      });
      purifyHooked = true;
    }
    const html = window.marked.parse(text, { gfm: true, breaks: true });
    container.innerHTML = window.DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "form", "input", "button", "img", "video", "audio", "iframe"] });
  } else {
    container.textContent = text;
    container.classList.add("plain");
  }
  linkify(container);
}

// #N in text nodes (outside code and links) becomes a link to message N, when N exists.
function linkify(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest("a, code, pre") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  const nodes = [];
  while (walker.nextNode()) if (/#\d+/.test(walker.currentNode.nodeValue)) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const frag = document.createDocumentFragment();
    for (const part of node.nodeValue.split(/(#\d+)/)) {
      const m = /^#(\d+)$/.exec(part);
      frag.append(m && msgBySeq(+m[1]) ? refLink(+m[1]) : document.createTextNode(part));
    }
    node.replaceWith(frag);
  }
}
const msgBySeq = (seq) => meeting.messages.find((m) => m.seq === seq);
function refLink(seq) {
  const m = msgBySeq(seq);
  return h("a", { href: `#m-${seq}`, class: "ref", dataset: { seq }, title: m ? `${NAMES[m.author]}：${firstLine(m.body)}` : null }, `#${seq}`);
}

// ---------- rendering ----------

function label(m) {
  if (m.author === "user") {
    if (m.kind === "topic") return "议题";
    if (m.kind === "background") return "背景";
    if (m.kind === "decision") return "记下一项决定";
    if (m.mention) return `点名 ${NAMES[m.mention]}`;
    return "插话";
  }
  if (m.task === "opening") return "独立初答";
  if (m.task === "sequential_opening" || m.task === "topic_reply") return "开场";
  if (m.task === "confirm_converge") return h("span", {}, "核对 ", refLink(m.reply_to), " 的收束");
  if (m.task === "confirm_ask") return h("span", {}, "核对 ", refLink(m.reply_to), " 的问题");
  if (m.task === "mention") return h("span", {}, "回答 ", refLink(m.reply_to));
  return m.reply_to ? h("span", {}, "回应 ", refLink(m.reply_to)) : null;
}

function card(m) {
  const head = h("div", { class: "head" },
    h("span", { class: "num" }, `#${m.seq}`),
    h("span", { class: "who" }, NAMES[m.author]),
    label(m),
    m.oneshot && h("span", { class: "tag oneshot" }, "单次回答"),
    INTENTS[m.intent] && h("span", { class: `tag ${m.intent}` }, INTENTS[m.intent]),
    m.secs != null && h("span", { class: "secs", title: "这一条实际花的时间" }, `${m.secs.toFixed(1)} 秒`),
  );
  const body = h("div", { class: "body" });
  const el = h("article", { id: `m-${m.seq}`, class: `msg ${m.author}${m.kind === "topic" ? " topic-card" : ""}` }, head, body);
  if (m.kind === "background") {
    const inner = h("div", { class: "body" });
    renderMarkdown(inner, m.body);
    body.append(h("details", { class: "bg" }, h("summary", {}, firstLine(m.body, 50)), inner));
  } else if (m.author === "user") {
    body.textContent = m.body;
    body.classList.add("plain");
    linkify(body);
  } else {
    renderMarkdown(body, m.body);
  }
  return el;
}

function minutesCard() {
  const body = h("div", { class: "body" });
  renderMarkdown(body, meeting.minutes);
  return h("section", { class: "minutes", id: "minutes" },
    h("span", { class: "mono" }, `Minutes · 由 ${meeting.minutes_by || "模型"} 整理`),
    h("p", { class: "muted", style: "font-size:12.5px;margin:6px 0 4px" }, "散会后自动生成。每条后面的编号是它的出处；只有提问者亲口确认的才算决定，其余都是建议。"),
    body);
}

function reveal(unit) {
  let el;
  if (unit.minutes) {
    el = minutesCard();
    feed.append(el);
    pairEl = null;
  } else {
    const m = unit.msg;
    el = card(m);
    if (m.task === "opening" && meeting.opening === "independent") {
      if (!pairEl || pairEl.children.length >= 2) feed.append((pairEl = h("div", { class: "pair" })));
      pairEl.append(el);
    } else {
      pairEl = null;
      feed.append(el);
    }
  }
  if (following) scrollFeedTo(el);
  updateProgress();
}

function scrollFeedTo(el) {
  const top = el.getBoundingClientRect().top - feed.getBoundingClientRect().top + feed.scrollTop - 14;
  programmaticScroll = true;
  feed.scrollTo({ top, behavior: reduceMotion ? "auto" : "smooth" });
  setTimeout(() => (programmaticScroll = false), 600);
}
let programmaticScroll = false;
feed.addEventListener("scroll", () => {
  if (programmaticScroll) return;
  following = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 160;
});

function updateProgress() {
  ui.count.textContent = `${shown} / ${units.length}`;
  ui.bar.style.width = `${units.length ? (shown / units.length) * 100 : 0}%`;
  const done = shown >= units.length;
  ui.step.disabled = ui.all.disabled = done;
  ui.play.textContent = playing ? "❚❚ 暂停" : done ? "↺ 重播" : shown ? "▶ 继续" : "▶ 播放";
}

// ---------- playback ----------

function thinkingFor(unit) {
  if (unit.minutes) return `${meeting.minutes_by || "模型"} 正在整理纪要…`;
  const m = unit.msg;
  const doing = DOING[m.task] || "想";
  const ref = m.task === "reply" && m.reply_to ? ` #${m.reply_to}` : "";
  return `${NAMES[m.author]} 正在${doing}${ref}…` + (m.secs != null ? `（实际用了 ${m.secs.toFixed(0)} 秒）` : "");
}

async function playLoop() {
  const run = ++gen;
  following = true;
  while (playing && run === gen && shown < units.length) {
    const unit = units[shown];
    const agent = unit.minutes || unit.msg.author !== "user";
    if (agent) {
      ui.thinkingText.textContent = thinkingFor(unit);
      ui.thinking.hidden = false;
      await sleep(clamp((unit.msg?.secs ?? 30) * 70, 900, 2600) / speed);
      if (run !== gen) return;
      ui.thinking.hidden = true;
    } else {
      await sleep(500 / speed);
      if (run !== gen) return;
    }
    shown++;
    reveal(unit);
    const len = unit.minutes ? 0 : unit.msg.body.length;
    await sleep(clamp(len * 26, 1400, 8000) / speed);
  }
  if (run === gen) { playing = false; ui.thinking.hidden = true; updateProgress(); }
}

function play() {
  if (shown >= units.length) load(meeting.id); // replay from the start
  playing = true;
  updateProgress();
  playLoop();
}
function pause() {
  playing = false;
  gen++;
  ui.thinking.hidden = true;
  updateProgress();
}

ui.play.addEventListener("click", () => (playing ? pause() : play()));
ui.step.addEventListener("click", () => {
  pause();
  following = true;
  if (shown < units.length) reveal(units[shown++]);
  updateProgress();
});
ui.all.addEventListener("click", () => {
  pause();
  following = false;
  while (shown < units.length) reveal(units[shown++]);
  updateProgress();
});
for (const b of document.querySelectorAll("[data-speed]")) {
  b.addEventListener("click", () => {
    speed = Number(b.dataset.speed);
    document.querySelectorAll("[data-speed]").forEach((x) => x.classList.toggle("on", x === b));
  });
}

feed.addEventListener("click", (e) => {
  const a = e.target.closest("a.ref");
  if (!a) return;
  e.preventDefault();
  const el = document.getElementById(`m-${a.dataset.seq}`);
  if (!el) return;
  following = false;
  scrollFeedTo(el);
  el.classList.remove("flash");
  void el.offsetWidth;
  el.classList.add("flash");
});

// ---------- loading ----------

let list = [];
const cache = new Map();

async function fetchMeeting(id) {
  if (!cache.has(id)) cache.set(id, fetch(`meetings/${id}.json`).then((r) => r.json()));
  return cache.get(id);
}

async function load(id) {
  pause();
  meeting = await fetchMeeting(id);
  feed.replaceChildren();
  pairEl = null;
  for (const b of ui.chips.children) b.setAttribute("aria-selected", String(b.dataset.id === id));

  const n = meeting.messages.filter((m) => m.author !== "user").length;
  ui.date.textContent = `${meeting.date} · ${OPENING[meeting.opening] || ""} · ${n} 条发言`;
  ui.topic.textContent = meeting.topic;
  ui.roles.replaceChildren(...["claude", "codex"].flatMap((s) => [
    h("dt", { style: `--c:${COLORS[s]}` }, NAMES[s] + (meeting.first_speaker === s ? " · 先发言" : "")),
    h("dd", {}, meeting.roles[s] || "默认讨论者"),
  ]));

  // The topic and background are on the table before anyone speaks.
  const pre = meeting.messages.filter((m) => m.kind === "topic" || m.kind === "background");
  const rest = meeting.messages.filter((m) => !pre.includes(m));
  units = [...pre, ...rest].map((msg) => ({ msg }));
  if (meeting.minutes) units.push({ minutes: true });
  shown = 0;
  following = true;
  while (shown < pre.length) reveal(units[shown++]);
  feed.scrollTop = 0;
  updateProgress();
}

async function init() {
  try {
    list = await fetch("meetings/index.json").then((r) => r.json());
  } catch {
    ui.topic.textContent = "回放数据没加载出来，刷新试试。";
    return;
  }
  ui.chips.replaceChildren(...list.map((x) =>
    h("button", { type: "button", role: "tab", dataset: { id: x.id }, title: x.topic }, x.short || firstLine(x.topic, 16))));
  for (const b of ui.chips.children) b.addEventListener("click", () => load(b.dataset.id));
  await load(list[0].id);

  // Start playing the first time the player scrolls into view (not for reduced-motion readers).
  if (!reduceMotion && "IntersectionObserver" in window) {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        io.disconnect();
        if (!playing && shown < units.length) play();
      }
    }, { threshold: 0.45 });
    io.observe(document.querySelector(".player"));
  }
}

window.addEventListener("DOMContentLoaded", init);
