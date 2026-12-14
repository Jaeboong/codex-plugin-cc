import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";

const sessions = new Map();
const storage = join(homedir(), ".codex-claude", "sessions");

export const effortLevels = ["low", "medium", "high", "xhigh", "max"];

function validateSettings(model, effort) {
  if (model !== undefined && (typeof model !== "string" || !model || /^-|[\s\0]/.test(model))) {
    throw new Error("Use a Claude model alias or full model ID without spaces");
  }
  if (effort !== undefined && !effortLevels.includes(effort)) {
    throw new Error("effort must be one of " + effortLevels.join(", "));
  }
}

function launch(id, { cwd, mode, model, effort }, resume) {
  const tools = mode === "review" ? "Read,Glob,Grep" : "Read,Glob,Grep,Edit,Write";
  const child = spawn("claude", [
    "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
    "--safe-mode", "--restricted", "--strict-mcp-config", "--disallowedTools", "mcp__*",
    "--tools", tools, "--allowedTools", tools, "--permission-mode", "dontAsk",
    ...(model ? ["--model", model] : []),
    ...(effort ? ["--effort", effort] : []),
    resume ? "--resume" : "--session-id", id
  ], { cwd, windowsHide: true });
  const events = new EventEmitter();
  const state = { id, cwd, mode, model, effort, status: "idle" };
  let stderr = "";
  let idleTimer;

  function stop(status, error) {
    clearTimeout(idleTimer);
    state.status = status;
    if (error) state.error = error;
    if (child.exitCode === null && !child.killed) child.kill("SIGKILL");
    events.emit("done");
  }

  function fail(error) {
    if (state.status === "running" || state.status === "idle") {
      stop("failed", error.message);
    }
  }

  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stderr.setEncoding("utf8").on("data", chunk => {
    stderr = (stderr + chunk).slice(-1500);
  });
  child.on("close", code => {
    if (state.status === "running") fail(new Error(stderr.trim() || `Claude exited (${code})`));
    clearTimeout(idleTimer);
    state.closed = true;
    events.emit("done");
  });

  createInterface({ input: child.stdout }).on("line", line => {
    if (state.status !== "running") return;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      fail(new Error("Invalid Claude stream output"));
      return;
    }
    if (event.type === "assistant") {
      if (event.message?.model) state.responseModel = event.message.model;
      const tool = event.message?.content?.find(block => block.type === "tool_use");
      if (tool) state.lastTool = tool.name;
    }
    if (event.type !== "result") return;
    if (event.is_error || event.subtype !== "success") {
      fail(new Error(event.result || event.errors?.join("\n") || event.subtype));
      return;
    }
    state.result = event.result;
    state.denials = event.permission_denials?.map(item => item.tool_name) ?? [];
    state.status = "completed";
    idleTimer = setTimeout(() => child.stdin.end(), 30 * 60_000);
    events.emit("done");
  });

  function send(prompt) {
    if (state.status === "running") throw new Error("Claude is busy. Wait for its result first.");
    if (state.closed || child.stdin.writableEnded || child.killed) {
      throw new Error("Session stopped. Use claude_resume.");
    }
    clearTimeout(idleTimer);
    delete state.result;
    delete state.denials;
    delete state.lastTool;
    delete state.responseModel;
    state.status = "running";
    const message = { type: "user", message: { role: "user", content: prompt }, session_id: "", parent_tool_use_id: null };
    child.stdin.write(JSON.stringify(message) + "\n");
  }

  async function wait(seconds) {
    if (state.status !== "running" || !seconds) return;
    const signal = AbortSignal.timeout(seconds * 1000);
    try {
      await once(events, "done", { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  async function cancel() {
    if (state.closed) return;
    const closed = new Promise(resolve => child.once("close", resolve));
    stop("cancelled");
    await closed;
  }

  return { state, send, wait, cancel };
}

export async function execute(action, { id, cwd, prompt, model, effort, waitSeconds = 0 }) {
  if (id !== undefined && !/^[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid session ID");
  if (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > 30) {
    throw new Error("waitSeconds must be an integer from 0 to 30");
  }
  if (["review", "rescue", "resume", "send"].includes(action) && !prompt?.trim()) {
    throw new Error("A prompt is required");
  }
  let session = sessions.get(id);
  if (["review", "rescue", "resume"].includes(action)) {
    if (!isAbsolute(cwd)) throw new Error("Use an absolute project directory");
    cwd = realpathSync(cwd);
    const resume = action === "resume";
    let settings = { cwd, mode: action, model, effort };
    if (resume) {
      if (session && !session.state.closed) throw new Error("Session still open. Use claude_send.");
      const saved = JSON.parse(readFileSync(join(storage, id + ".json"), "utf8"));
      if (saved.cwd !== cwd) throw new Error("Resume in the original directory");
      if (!["review", "rescue"].includes(saved.mode)) throw new Error("Invalid session mode");
      settings = saved;
    }
    validateSettings(settings.model, settings.effort);
    if (!resume) {
      id = randomUUID();
      mkdirSync(storage, { recursive: true, mode: 0o700 });
      writeFileSync(join(storage, id + ".json"), JSON.stringify(settings), { flag: "wx", mode: 0o600 });
    }
    session = launch(id, settings, resume);
    sessions.set(id, session);
    session.send(prompt);
  } else {
    if (!session) throw new Error("Unknown session in this host. Use claude_resume with the original directory.");
    if (action === "send") session.send(prompt);
    if (action === "cancel") await session.cancel();
    if (action === "result") await session.wait(waitSeconds);
  }
  const snapshot = { ...session.state };
  if (action === "status") delete snapshot.result;
  return snapshot;
}

export async function shutdown() {
  await Promise.all([...sessions.values()].map(session => session.cancel()));
}
