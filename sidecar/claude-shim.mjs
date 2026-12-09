// OpenAI-compatible /v1/chat/completions on 127.0.0.1 that answers via the claude CLI
// (plan login through CLAUDE_CODE_OAUTH_TOKEN). Lets the OpenAI-SDK code in dist/ run on Claude unchanged.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const MODEL = process.env.CLAUDE_MODEL ?? "sonnet";
const EFFORT = process.env.CLAUDE_EFFORT ?? "medium";
const TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS ?? 240000);
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

function claudeEnv() {
  const env = { ...process.env, HOME: tmpdir() };
  delete env.ANTHROPIC_API_KEY;
  delete env.ANTHROPIC_AUTH_TOKEN;
  return env;
}

async function render(messages, dir) {
  let system = "";
  const parts = [];
  let n = 0;
  for (const m of messages) {
    const content = typeof m.content === "string" ? [{ type: "text", text: m.content }] : (m.content ?? []);
    for (const c of content) {
      if (c.type === "text") {
        if (m.role === "system") system += c.text + "\n";
        else parts.push(c.text);
      } else if (c.type === "image_url") {
        const match = /^data:([^;]+);base64,(.*)$/s.exec(c.image_url?.url ?? "");
        if (!match) throw new Error("only data: image URLs are supported");
        const file = join(dir, `image-${++n}.${EXT[match[1]] ?? "bin"}`);
        await writeFile(file, Buffer.from(match[2], "base64"));
        parts.push(`[Bild ${n}: ${file} — mit dem Read-Tool ansehen]`);
      }
    }
  }
  return { system: system.trim(), prompt: parts.join("\n\n"), images: n };
}

async function complete(body) {
  const dir = await mkdtemp(join(tmpdir(), "shim-"));
  try {
    const { system, prompt, images } = await render(body.messages ?? [], dir);
    const schema = body.response_format?.type === "json_schema" ? body.response_format.json_schema?.schema : undefined;
    const effort = ["low", "medium", "high", "xhigh", "max"].includes(body.reasoning_effort) ? body.reasoning_effort : EFFORT;
    const tools = images ? "Read" : "";
    const args = ["-p", "--safe-mode", "--strict-mcp-config", "--tools", tools, "--no-session-persistence",
      "--output-format", "json", "--model", MODEL, "--effort", effort];
    if (images) args.push("--allowedTools", "Read", "--restricted");
    if (schema) args.push("--json-schema", JSON.stringify(schema));
    if (system) {
      const f = join(dir, "system.txt");
      await writeFile(f, system);
      args.push("--system-prompt-file", f);
    }
    const out = await new Promise((resolve, reject) => {
      const child = spawn("claude", args, { cwd: dir, env: claudeEnv() });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`claude timed out after ${TIMEOUT_MS} ms`)); }, TIMEOUT_MS);
      child.stdout.on("data", (d) => (stdout += d));
      child.stderr.on("data", (d) => (stderr += d));
      child.on("error", reject);
      child.on("close", (code) => {
        clearTimeout(timer);
        try { resolve(JSON.parse(stdout)); } catch { reject(new Error(`claude exit ${code}: ${stderr.slice(0, 300)}`)); }
      });
      child.stdin.end(prompt);
    });
    if (out.is_error) throw new Error(`claude: ${String(out.result).slice(0, 300)}`);
    const text = out.structured_output !== undefined ? JSON.stringify(out.structured_output) : String(out.result ?? "");
    return text;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function startClaudeShim(port) {
  const server = createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", async () => {
      const reply = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
      try {
        const content = await complete(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        reply(200, { id: "claude-shim", object: "chat.completion", model: MODEL,
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }] });
      } catch (e) {
        console.log(`[claude-shim] ${e.message}`);
        reply(500, { error: { message: String(e.message), type: "claude_shim_error" } });
      }
    });
  });
  server.listen(port, "127.0.0.1", () => console.log(`[claude-shim] listening on 127.0.0.1:${port} model=${MODEL} effort=${EFFORT}`));
  return server;
}
