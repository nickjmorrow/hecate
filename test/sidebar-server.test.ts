// The sidebar's routes through the real hub server (who may call them), and the context a real turn leaves on its chat:
// the runner reports it from the SDK's messages (the stand-in model's usage), the hub stores it on the task's chat.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startFakeModel } from "../src/stub/fake-model.ts";
import { sessionEnv, startRunner } from "../src/runner/main.ts";
import { RULES } from "../src/shared/models.ts";
import { ORCH, RUNNER, startHub, until } from "./helpers.ts";

let fake: Awaited<ReturnType<typeof startFakeModel>>;
const scratch = mkdtempSync(join(tmpdir(), "hecate-sidebar-server-"));
process.env.HECATE_HOME = join(scratch, "home");

before(async () => {
  fake = await startFakeModel();
});
after(() => {
  fake.server.close();
  rmSync(scratch, { recursive: true, force: true });
});

test("the sidebar routes are served by the real hub: his devices only, 401 without a token, 403 for the runner and the orchestrator", async () => {
  const projectsDir = join(scratch, "projects");
  const h = await startHub({ projectsDir });
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: join(scratch, "kiln") });
    const calls: [string, string, unknown?][] = [
      ["GET", "/v1/projects/kiln/agents"],
      ["GET", "/v1/chats"],
      ["POST", "/v1/chats", { kind: "ask", title: "Research" }],
      ["PUT", "/v1/projects/kiln/icon", { icon: "hammer.fill" }],
    ];
    for (const [method, path, body] of calls) {
      assert.equal((await h.anon(method, path, body)).status, 401, `${method} ${path} without a token`);
      assert.equal((await h.runner(method, path, body)).status, 403, `${method} ${path} as the runner`);
      assert.equal((await h.orch(method, path, body)).status, 403, `${method} ${path} as the orchestrator`);
    }
    // Nothing above changed anything.
    assert.equal(h.store.homeProject(), null);
    assert.equal(h.store.project("kiln")?.icon, null);

    assert.equal((await h.app("GET", "/v1/chats")).body.chats.length, 0);
    const made = await h.app("POST", "/v1/chats", { kind: "ask", title: "New chat" });
    assert.equal(made.status, 200);
    const chatId = made.body.chat.chatId;
    assert.equal((await h.app("GET", "/v1/chats")).body.chats.length, 1);

    const sent = await h.app("POST", `/v1/chats/${chatId}/messages`, { text: "Compare two kilns" });
    assert.equal(sent.status, 200);
    assert.equal(sent.body.started, true);
    assert.equal((await h.app("GET", `/v1/chats/${chatId}/events`)).status, 200);
    for (const path of [`/v1/chats/${chatId}/messages`, `/v1/chats/${chatId}/events`]) {
      const method = path.endsWith("messages") ? "POST" : "GET";
      const body = method === "POST" ? { text: "x" } : undefined;
      assert.equal((await h.runner(method, path, body)).status, 403);
      assert.equal((await h.anon(method, path, body)).status, 401);
    }

    assert.equal((await h.app("PUT", "/v1/projects/kiln/icon", { icon: "hammer.fill" })).status, 200);
    assert.equal((await h.app("PUT", "/v1/projects/kiln/icon", { icon: "Not A Symbol" })).status, 400);
    assert.equal((await h.app("GET", "/v1/projects/kiln/agents")).body.projectId, "kiln");
    assert.equal((await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === "kiln").icon, "hammer.fill");
  } finally {
    await h.stop();
  }
});

test("a cost post carries the context and its window onto the task's chat, the verifier's does not, and a bad figure is ignored", async () => {
  const h = await startHub();
  try {
    await h.app("PUT", "/v1/projects/kiln", { name: "Kiln", path: join(scratch, "kiln2") });
    const task = (await h.app("POST", "/v1/projects/kiln/tasks", { brief: "Make a mug" })).body;
    const base = { projectId: "kiln", taskId: task.id, sessionId: null, usd: 0.01 };
    assert.equal((await h.runner("POST", "/v1/costs", { ...base, role: "worker", contextTokens: 124_000, contextWindow: 200_000 })).status, 200);
    const chat = () => h.store.chat(h.store.task(task.id)!.chatId!)!;
    assert.deepEqual([chat().context?.usedTokens, chat().context?.windowTokens], [124_000, 200_000]);
    await h.runner("POST", "/v1/costs", { ...base, role: "verifier", contextTokens: 5, contextWindow: 9 });
    await h.runner("POST", "/v1/costs", { ...base, role: "worker", contextTokens: -4, contextWindow: "big" });
    assert.deepEqual([chat().context?.usedTokens, chat().context?.windowTokens], [124_000, 200_000]);
  } finally {
    await h.stop();
  }
});

test("a real turn on the stand-in model leaves its context on the chat: the runner reports the last call's tokens", { timeout: 180_000 }, async () => {
  const h = await startHub();
  const dir = join(scratch, "project mug");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "DRAFT.md"), "old draft\n");
  const configDir = join(scratch, "claude-mug");
  mkdirSync(configDir, { recursive: true });
  const runner = startRunner({
    hubUrl: h.url,
    token: RUNNER,
    env: sessionEnv({ apiKey: "stub-no-key", baseUrl: fake.url, configDir }),
    verifierModel: "claude-sonnet-5-5",
    hubPort: Number(new URL(h.url).port),
    pollMs: 200,
    orchestrator: { token: ORCH },
    classifiers: [RULES],
    log: () => {},
  });
  try {
    await h.app("PUT", "/v1/projects/mug", { name: "Mug", path: dir });
    const task = (await h.app("POST", "/v1/projects/mug/tasks", { brief: `Write a greeting file. Target: ${dir}` })).body;
    const q = await until(async () => (await h.app("GET", "/v1/inbox")).body.find((i: any) => i.projectId === "mug" && i.kind === "question"), 60_000);
    await h.app("POST", `/v1/inbox/${q.id}/answer`, { useDefault: true });
    const a = await until(async () => (await h.app("GET", "/v1/inbox")).body.find((i: any) => i.projectId === "mug" && i.kind === "approval"), 60_000);
    await h.app("POST", `/v1/inbox/${a.id}/answer`, { answer: "Allow" });
    await until(async () => (await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === "mug")?.state === "done", 120_000);
    const chat = h.store.chat(h.store.task(task.id)!.chatId!)!;
    // The stand-in model's usage is 1200 input tokens on every call.
    assert.ok(chat.context, "the chat has a context figure");
    assert.equal(chat.context!.usedTokens, 1200);
    assert.ok(chat.context!.windowTokens === null || chat.context!.windowTokens > 0);
    const row = (await h.app("GET", "/v1/board")).body.projects.find((p: any) => p.id === "mug");
    assert.equal(row.context.usedTokens, 1200);
  } finally {
    await runner.stop();
    await h.stop();
  }
});
