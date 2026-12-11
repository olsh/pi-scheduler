import assert from "node:assert/strict";
import { test } from "node:test";
import scheduler from "../extensions/scheduler.ts";

const MINUTE = 60_000;

function setup(t) {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const handlers = new Map();
  const tools = new Map();
  const commands = new Map();
  const sent = [];
  const notices = [];
  const statuses = [];
  let idle = true;
  const ctx = {
    hasUI: true,
    isIdle: () => idle,
    ui: {
      setStatus: (key, text) => statuses.push([key, text]),
      notify: (text) => notices.push(text),
    },
  };
  scheduler({
    on: (event, handler) => handlers.set(event, handler),
    registerTool: (tool) => tools.set(tool.name, tool),
    registerCommand: (name, command) => commands.set(name, command),
    sendUserMessage: (prompt, options) => sent.push([prompt, options]),
  });
  const emit = (event) => handlers.get(event)({}, ctx);
  const call = (name, params) => tools.get(name).execute("test", params, undefined, undefined, ctx);
  emit("session_start");
  return {
    sent, notices, statuses, emit,
    tick: (ms) => t.mock.timers.tick(ms),
    schedule: (prompt, params = {}) => call("schedule_wakeup", { prompt, delaySeconds: 60, ...params }),
    cancel: (key) => call("cancel_wakeup", { key }),
    command: (args = "") => commands.get("wakeups").handler(args, ctx),
    busy: () => { idle = false; },
    idle: () => { idle = true; },
    settle: () => { idle = true; return emit("agent_settled"); },
  };
}

test("runs a scheduled slash command once, with expansion enabled", async (t) => {
  const s = setup(t);
  const result = await s.schedule(" /skill:review changes ");
  assert.equal(result.details.key, "review");
  await s.command();
  assert.match(s.notices.at(-1), /\/skill:review changes/);
  assert.match(s.statuses.at(-1)[1], /review/);
  s.tick(MINUTE - 1);
  assert.deepEqual(s.sent, []);
  s.tick(1);
  s.tick(MINUTE);
  assert.deepEqual(s.sent, [["/skill:review changes", { expandPromptTemplates: true, deliverAs: "followUp" }]]);
  assert.deepEqual(s.statuses.at(-1), ["wakeup", undefined]);
});

test("waits for Pi to settle and replaces a pending wakeup by key", async (t) => {
  const s = setup(t);
  await s.schedule("old prompt", { key: "check" });
  await s.schedule("new prompt", { key: "check", delaySeconds: 120 });
  s.tick(MINUTE);
  assert.deepEqual(s.sent, []);
  s.busy();
  s.tick(MINUTE);
  assert.deepEqual(s.sent, []);
  await s.settle();
  assert.deepEqual(s.sent, [["new prompt", { expandPromptTemplates: true, deliverAs: "followUp" }]]);
});

test("drains the next wakeup when the first command starts no run", async (t) => {
  const s = setup(t);
  s.busy();
  await s.schedule("/wakeups");
  await s.schedule("remind me");
  s.tick(MINUTE);
  await s.settle();
  assert.deepEqual(s.sent.map(([prompt]) => prompt), ["/wakeups"]);
  s.tick(250);
  assert.deepEqual(s.sent.map(([prompt]) => prompt), ["/wakeups", "remind me"]);
});

test("resumes after Pi becomes idle without a settlement event", async (t) => {
  const s = setup(t);
  s.busy();
  await s.schedule("remind me");
  s.tick(MINUTE + 250);
  assert.deepEqual(s.sent, []);
  s.idle();
  s.tick(250);
  assert.deepEqual(s.sent.map(([prompt]) => prompt), ["remind me"]);
});

test("cancels a due wakeup and a future timer", async (t) => {
  const s = setup(t);
  s.busy();
  await s.schedule("due prompt");
  await s.schedule("later prompt", { delaySeconds: 120 });
  s.tick(MINUTE);
  await s.command();
  assert.match(s.notices.at(-1), /due waiting for Pi: due prompt/);
  assert.match(s.notices.at(-1), /later at .*: later prompt/);
  assert.deepEqual((await s.cancel("due")).details.cancelled, ["due"]);
  await s.command("cancel later");
  assert.equal(s.notices.at(-1), "Cancelled: later");
  await s.settle();
  s.tick(MINUTE);
  assert.deepEqual(s.sent, []);
});

test("discards timers and queued wakeups on session shutdown", async (t) => {
  const s = setup(t);
  s.busy();
  await s.schedule("due prompt");
  await s.schedule("later prompt", { delaySeconds: 120 });
  s.tick(MINUTE);
  await s.emit("session_shutdown");
  await s.emit("session_start");
  await s.settle();
  s.tick(MINUTE);
  assert.deepEqual(s.sent, []);
});

test("keeps unrelated reminders when a prompt would yield an empty key", async (t) => {
  const s = setup(t);
  await s.schedule("existing reminder");
  assert.equal((await s.schedule("/")).details.key, "/");
  s.tick(MINUTE);
  assert.deepEqual(s.sent.map(([prompt]) => prompt), ["existing reminder", "/"]);
});

test("cancels the full key even when it contains spaces", async (t) => {
  const s = setup(t);
  await s.schedule("keep this", { key: "check" });
  await s.schedule("cancel this", { key: "check build" });
  await s.command("cancel check build");
  assert.equal(s.notices.at(-1), "Cancelled: check build");
  s.tick(MINUTE);
  assert.deepEqual(s.sent.map(([prompt]) => prompt), ["keep this"]);
});

test("rejects blank prompts and out-of-range delays before rounding", async (t) => {
  const s = setup(t);
  await assert.rejects(s.schedule("  "), /prompt is empty/);
  for (const delaySeconds of [59, 59.5, 86_400.4, 86_401]) {
    await assert.rejects(s.schedule("prompt", { delaySeconds }), /60 and 86400/);
  }
});
