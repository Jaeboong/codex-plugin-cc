import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import test from "node:test";

test("Claude keeps one process per session, rejects overlap and resumes in the original mode", async t => {
  const directory = mkdtempSync(join(os.tmpdir(), "claude-session-"));
  const spawn = childProcess.spawn;
  const launches = [];
  t.mock.method(os, "homedir", () => directory);
  t.mock.method(childProcess, "spawn", (command, args, options) => {
    assert.equal(command, "claude");
    launches.push(args);
    return spawn(process.execPath, ["-e", `
      const lines = require("node:readline").createInterface({ input: process.stdin });
      let turn = 0;
      lines.on("line", line => {
        const prompt = JSON.parse(line).message.content;
        if (prompt === "wait") return;
        console.log(JSON.stringify({ type: "result", subtype: "success", result: prompt + ++turn }));
      });
    `], options);
  });
  syncBuiltinESMExports();
  const { execute, shutdown } = await import("../plugins/claude/session.mjs");
  t.after(async () => {
    await shutdown();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    rmSync(directory, { recursive: true, force: true });
  });

  const { id } = await execute("review", { cwd: directory, prompt: "start" });
  const result = () => execute("result", { id, waitSeconds: 5 });
  assert.equal((await result()).result, "start1");
  await execute("send", { id, prompt: "next" });
  assert.equal((await result()).result, "next2");
  assert.equal(launches.length, 1);
  await execute("send", { id, prompt: "wait" });
  await assert.rejects(execute("send", { id, prompt: "extra" }), /busy/);
  assert.equal((await execute("cancel", { id })).closed, true);
  await assert.rejects(execute("resume", { id, cwd: os.tmpdir(), prompt: "resume" }), /original directory/);
  await execute("resume", { id, cwd: directory, prompt: "resume" });
  assert.equal((await result()).result, "resume1");
  assert.deepEqual(launches[1].slice(-2), ["--resume", id]);
  assert.equal(launches[1][launches[1].indexOf("--tools") + 1], "Read,Glob,Grep");
});
