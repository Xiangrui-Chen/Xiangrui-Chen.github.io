"use strict";
// Replays exported AI Cooperation runs (runs/*.json). Everything the models wrote is shown as plain
// text: it is only ever inserted with textContent / text nodes, never as HTML.

const $ = (id) => document.getElementById(id);

function el(tag, props, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return e;
}

const STATUS = {
  awaiting_user_acceptance: ["等待验收", "ok", "Codex 认为每条验收条件都满足了，测试也通过。改动没有提交，留给人来检查。"],
  stopped_question_for_user: ["停下来问人", "warn", "遇到只有人能拍板的选择，两边都没有替你猜。"],
  stopped_disagreement: ["双方有分歧", "warn", "到了轮数上限，Codex 仍有没关闭的必改项，交给人判断。"],
  stopped_tests_failing: ["测试仍失败", "bad", "到了轮数上限，测试还是没过。"],
  stopped_no_actionable_findings: ["没有可返修的意见", "warn", "Codex 说要改，却没列出具体的必改项，程序不当它是通过。"],
  failed: ["没有通过", "bad", "某一方出错，或者格式对不上，程序选择停下来而不是误报通过。"],
};
const SOURCE = { sent: "原样记录", "agent-claimed": "Agent 自述", "tool-returned": "Codex 原文", measured: "程序实测", system: "程序判定" };
const WHO = {
  "Claude Code": { cls: "claude", av: "Cl", name: "Claude" },
  Codex: { cls: "codex", av: "Cx", name: "Codex" },
  harness: { cls: "harness", av: "程", name: "程序" },
};
const THINKING = {
  "Claude Code": "Claude 正在改代码……",
  Codex: "Codex 正在审查……",
  tests: "程序正在跑测试……",
};

function foldable(text, open, preview = 4) {
  text = text || "（空）";
  const lines = text.split("\n");
  if (lines.length <= preview + 1 && text.length <= 600) return el("div", { class: "body" }, text);
  return el("details", { class: "fold", open },
    el("summary", {},
      el("div", { class: "body preview" }, lines.slice(0, preview).join("\n")),
      el("span", { class: "more closed", text: `展开全文（${lines.length} 行）` }),
      el("span", { class: "more opened", text: "收起" })),
    el("div", { class: "body" }, text));
}

function msg(ev, { to, what, body, tone }) {
  const w = WHO[ev.actor] || WHO.harness;
  return el("div", { class: `msg ${w.cls}${tone ? " " + tone : ""}` },
    el("div", { class: "avatar", text: w.av }),
    el("div", { class: "card" },
      el("div", { class: "head" },
        el("span", { class: "who", text: w.name }),
        to ? el("span", { class: "to", text: `→ ${to}` }) : null,
        what ? el("span", { class: "what", text: what }) : null,
        ev.source ? el("span", { class: "tag", text: SOURCE[ev.source] || ev.source }) : null,
        el("time", { text: ev.t || "" })),
      body));
}

function sys(label, text, chipTone) {
  return el("div", { class: "sys" }, el("b", { text: label }),
    chipTone ? el("span", { class: `chip ${chipTone}`, text }) : el("span", { class: "pre", text }));
}

// One replay item per event (plus round markers). `wait` says what is "being worked on" before it.
function itemsOf(run) {
  const out = [];
  let round = -1;
  for (const ev of run.events) {
    if ((ev.round || 0) !== round) {
      round = ev.round || 0;
      out.push({ node: el("div", { class: "round" }, el("span", { text: round ? `第 ${round} 轮` : "准备" })), pause: 400 });
    }
    const a = ev.actor, k = ev.kind, t = ev.text || "";
    let node, wait = null;
    if (k === "prompt") {
      node = msg(ev, { to: (WHO[ev.to] || {}).name || ev.to, what: "发出完整提示", body: foldable(t, false) });
    } else if (a === "Claude Code" && k === "delivery") {
      wait = THINKING["Claude Code"];
      node = msg(ev, { to: "程序", what: "交付说明", body: foldable(t, true, 14) });
    } else if (k === "question") {
      node = msg(ev, { to: "你", what: a === "Codex" ? "需要你决定" : "提问", body: foldable(t, true, 24), tone: "ask" });
    } else if (a === "Codex" && k === "review") {
      wait = THINKING.Codex;
      node = msg(ev, { to: "程序", what: "审查", body: foldable(t, true, 18) });
    } else if (k === "tests") {
      wait = THINKING.tests;
      const ok = /^exit=0\b/.test(t);
      node = msg(ev, { what: ok ? "运行测试：通过" : "运行测试：失败", body: foldable(t, !ok), tone: ok ? "ok" : "bad" });
    } else if (k === "changes") {
      node = sys("实测改动", t.split("\n").filter(Boolean).join("  ·  "));
    } else if (k === "verdict") {
      node = sys("裁决", t, t === "PASS" ? "ok" : t === "CHANGES" || t === "ASK" ? "warn" : "bad");
    } else if (k === "recheck") {
      node = sys("复核", t);
    } else if (k === "acceptance") {
      node = sys("验收", t);
    } else if (k === "no-change") {
      node = sys("注意", "Claude 这一轮没有改动任何文件。");
    } else if (k === "undelivered") {
      node = sys("注意", "还没有 Claude 的交付，Codex 的回答交回 Claude 继续实现。");
    } else if (k === "model-mismatch") {
      node = sys("模型不一致", t);
    } else if (k === "failure" || k === "stop" || k === "crash") {
      node = msg({ ...ev, actor: "harness" }, { what: `停止（${a}）`, body: foldable(t, true), tone: "bad" });
    } else {
      node = msg(ev, { what: k, body: foldable(t, false) });
    }
    const size = t.length;
    out.push({ node, wait, pause: wait ? Math.min(2600, 900 + size / 3) : k === "prompt" ? 900 : 500 });
  }
  out.push({ node: ending(run), pause: 600 });
  return out;
}

function ending(run) {
  const [label, tone, line] = STATUS[run.status] || [run.status, "warn", ""];
  return el("section", { class: "ending" },
    el("span", { class: "mono", text: "The ending" }),
    el("h3", {}, el("span", { class: `chip ${tone}`, text: label }), " ", line),
    run.question ? el("div", { class: "body", text: run.question }) : null,
    el("p", { class: "muted", text: `程序给出的原因：${run.detail || "—"}` }));
}

// ------------------------------------------------------------------------------------------------
let runs = [], run = null, items = [], shown = 0, timer = null, speed = 1;

function resultTone(line) {
  return !line ? "" : /未通过|not met/i.test(line) ? "bad" : /无法验证|unverified/i.test(line) ? "warn" : "ok";
}

function renderPanel() {
  $("r-date").textContent = `${run.date} · ${run.rounds} 轮`;
  $("r-task").textContent = run.task;
  $("r-criteria").replaceChildren(...Object.entries(run.criteria || {}).map(([id, text]) =>
    el("li", {}, el("span", { class: `aid ${resultTone((run.acceptance || {})[id])}`, text: id }), el("span", { text }))));
  const [label, tone] = STATUS[run.status] || [run.status, "warn"];
  $("r-result").replaceChildren(el("div", { class: "result" }, el("span", { class: "mono muted", text: "结果 " }),
    el("span", { class: `chip ${tone}`, text: label })));
  const m = run.models || {};
  const facts = $("r-facts");
  facts.replaceChildren();
  const add = (k, v) => { if (v) facts.append(el("dt", { text: k }), el("dd", { text: v })); };
  add("Claude", m.claude_model && `${m.claude_model} · ${m.claude_effort}`);
  add("Codex", run.codex_actual ? `${run.codex_actual.model} · ${run.codex_actual.effort}` : m.codex_model && `${m.codex_model} · ${m.codex_effort}`);
  add("测试", run.test_cmd || "（无）");
}

function update() {
  $("count").textContent = `${shown} / ${items.length}`;
  $("bar").style.width = items.length ? `${(shown / items.length) * 100}%` : "0";
}

function showNext() {
  if (shown >= items.length) return false;
  const feed = $("feed");
  feed.append(items[shown].node);
  shown++;
  feed.scrollTop = feed.scrollHeight;
  update();
  return true;
}

function stop() {
  clearTimeout(timer);
  timer = null;
  $("thinking").hidden = true;
  $("play").textContent = shown >= items.length ? "↺ 重播" : "▶ 播放";
}

function tick() {
  if (shown >= items.length) return stop();
  const next = items[shown];
  if (next.wait && $("thinking").hidden) {
    $("thinking-text").textContent = next.wait;
    $("thinking").hidden = false;
    timer = setTimeout(tick, next.pause / speed);
    return;
  }
  $("thinking").hidden = true;
  showNext();
  const after = shown < items.length ? items[shown] : null;
  timer = setTimeout(tick, (after && !after.wait ? after.pause : 250) / speed);
}

function play() {
  if (timer) return stop();
  if (shown >= items.length) reset();
  $("play").textContent = "❚❚ 暂停";
  tick();
}

function reset() {
  stop();
  shown = 0;
  $("feed").replaceChildren();
  items = itemsOf(run);
  update();
}

async function load(id) {
  stop();
  for (const b of $("chips").children) b.setAttribute("aria-selected", String(b.dataset.id === id));
  run = await (await fetch(`runs/${id}.json`)).json();
  renderPanel();
  reset();
  $("play").textContent = "▶ 播放";
}

async function init() {
  $("year").textContent = new Date().getFullYear();
  runs = await (await fetch("runs/index.json")).json();
  $("chips").replaceChildren(...runs.map((r) => {
    const b = el("button", { type: "button", role: "tab", "data-id": r.id, title: r.task, text: r.short || r.task.slice(0, 18) });
    b.addEventListener("click", () => load(r.id));
    return b;
  }));
  $("play").addEventListener("click", play);
  $("step").addEventListener("click", () => { stop(); showNext(); stop(); });
  $("all").addEventListener("click", () => { stop(); while (showNext()); stop(); });
  for (const b of document.querySelectorAll("[data-speed]")) {
    b.addEventListener("click", () => {
      speed = Number(b.dataset.speed);
      for (const x of document.querySelectorAll("[data-speed]")) x.classList.toggle("on", x === b);
    });
  }
  if (runs.length) load(runs[0].id);
}

init();
