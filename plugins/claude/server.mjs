import { createInterface } from "node:readline";
import { effortLevels, execute, shutdown } from "./session.mjs";

const fields = {
  cwd: { type: "string", description: "Absolute project directory" },
  prompt: { type: "string", description: "Instructions for Claude Code" },
  model: { type: "string", description: "Claude CLI alias (opus, sonnet, etc.) or full model ID for this session" },
  effort: { type: "string", enum: effortLevels, description: "Requested reasoning effort for this session, subject to model support" },
  id: { type: "string", description: "Claude session ID returned by this bridge" },
  waitSeconds: { type: "integer", minimum: 0, maximum: 30, default: 0 }
};

function tool(action, description, required, optional = []) {
  const properties = Object.fromEntries([...required, ...optional].map(key => [key, fields[key]]));
  return {
    name: "claude_" + action,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false }
  };
}

const tools = [
  tool("review", "Start read-only Claude Code analysis. Supply diff text for change reviews.", ["cwd", "prompt"], ["model", "effort"]),
  tool("rescue", "Delegate authorized file edits to Claude Code without shell access.", ["cwd", "prompt"], ["model", "effort"]),
  tool("send", "Send the next prompt to a completed live session.", ["id", "prompt"]),
  tool("status", "Check session state and most recent tool.", ["id"]),
  tool("result", "Get the latest response, optionally waiting for completion.", ["id"], ["waitSeconds"]),
  tool("cancel", "Terminate a Claude session. Any edits already made remain on disk.", ["id"]),
  tool("resume", "Restart a closed bridge session with its original permissions and a new prompt.", ["id", "cwd", "prompt"])
];

async function call({ name, arguments: args = {} }) {
  try {
    const schema = tools.find(item => item.name === name)?.inputSchema;
    if (!schema) throw new Error("Unknown tool");
    for (const key of schema.required) {
      if (typeof args[key] !== "string" || !args[key].trim()) throw new Error("Missing " + key);
    }
    if (Object.keys(args).some(key => !Object.hasOwn(schema.properties, key))) {
      throw new Error("Unexpected argument");
    }
    const state = await execute(name.slice("claude_".length), args);
    return { content: [{ type: "text", text: JSON.stringify(state) }], isError: state.status === "failed" };
  } catch (error) {
    return { content: [{ type: "text", text: error.message }], isError: true };
  }
}

function reply(id, payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\n");
}

async function handle(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    return reply(null, { error: { code: -32700, message: "Parse error" } });
  }
  const { id, method, params } = message ?? {};
  if (id === undefined) return;
  switch (method) {
    case "initialize":
      return reply(id, { result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "claude-bridge", version: "0.2.0" }
      } });
    case "ping":
      return reply(id, { result: {} });
    case "tools/list":
      return reply(id, { result: { tools } });
    case "tools/call":
      return reply(id, { result: await call(params ?? {}) });
    default:
      return reply(id, { error: { code: -32601, message: "Method not found" } });
  }
}

const input = createInterface({ input: process.stdin });
input.on("line", handle).on("close", shutdown);
process.once("SIGTERM", () => input.close());
process.once("SIGINT", () => input.close());
