#!/usr/bin/env node
// Platform-protocol conformance probe for the three Roberto packages.
//
// It reads the packaged config (chatgpt/plugin/mcp.json, cursor-grok-bot/plugin/mcp.json),
// then talks to the server the way each platform does: OAuth discovery from a
// 401, metadata checks, dynamic client registration with the platform's real
// redirect URIs, PKCE + RFC 9207 iss, both MCP handshakes, the review test-case
// tool calls, MCP Events (ChatGPT dots), routine webhooks (Grok Bot), the
// CLI + polling flow (Muse), and the owner's messages to the agent on each of
// those paths. No dependencies; Node 20+.
//
//   node test-mode/conformance/conformance.mjs <command> [options]
//
// Commands
//   metadata   Unauthenticated discovery checks (no writes)
//   edge       The API edge lets typical connector user agents reach /mcp (no writes)
//   register   DCR with ChatGPT and Cursor redirect URIs, plus authorize-error iss checks (writes: registers clients)
//   session    With a credential: MCP handshakes, tools/events vs catalog, the review test-case calls, the message loop
//   oauth      Full OAuth code flow on a loopback redirect, then `session` with the issued access token
//   events     ChatGPT dots: events/subscribe with a whsec_ secret, verification challenge, signed delivery (answers, messages)
//   routine    Grok Bot: set_callback_webhook to a receiver, answer and message, check the Bearer key and envelope
//   cli        Meta Muse fallback: the CLI flow (setup code, doctor, item, ask, inbox --exec, ack, poller, messages/working/reply)
//   catalog    Compare the live tools/list and events/list with shared/tool-catalog.json (--write to refresh both)
//   all        metadata, edge, then session/events/routine/cli as credentials and hooks allow
//
// Options
//   --base URL            API origin (default https://api.robertoagent.com). The MCP path comes from mcp.json.
//   --rest-base URL       Agent REST base for the CLI (default <base>/api/agent-hub)
//   --token-env NAME      Env var with an agent credential for `session` (default ROBERTO_HUB_TOKEN)
//   --owner-hook CMD      Shell command that performs owner-side steps. It receives one JSON request on stdin
//                         and prints a JSON reply. Actions: issue_credential, issue_setup_code, approve_oauth,
//                         answer_question, and the optional send_owner_message (a hook that can't send messages
//                         replies {"unsupported": true} and the message checks are skipped). Without a hook,
//                         the probe prints what to do and waits for you.
//   --listen HOST:PORT    Local receiver for `events` / `routine` (default 127.0.0.1:0)
//   --public-url URL      Public https URL that forwards to the receiver (needed against production)
//   --cli CMD             CLI command for `cli` (default "roberto hub")
//   --wait SECONDS        How long to wait for a human or a delivery (default 300)
//   --user-agent UA       Default 'RobertoAgentHub/1.0 (+https://robertoagent.com/connect)'
//   --scope SCOPES        Scopes for `oauth` (default all five; "hub:read" runs the Read Only checks)
//   --json                Print the results as JSON lines
import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const CATALOG = JSON.parse(readFileSync(join(ROOT, "shared/tool-catalog.json"), "utf8"));
const PACKAGES = {
  chatgpt: JSON.parse(readFileSync(join(ROOT, "chatgpt/plugin/mcp.json"), "utf8")).mcpServers.roberto.url,
  cursor: JSON.parse(readFileSync(join(ROOT, "cursor-grok-bot/plugin/mcp.json"), "utf8")).mcpServers.roberto.url,
};
const REDIRECTS = {
  chatgpt: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  cursor: ["https://www.cursor.com/agents/mcp/oauth/callback", "http://localhost:8787/callback"],
};
const SCOPES = CATALOG.scopes.map((entry) => entry.scope);

// ------------------------------------------------------------------ options
const argv = process.argv.slice(2);
const command = argv[0] && !argv[0].startsWith("--") ? argv[0] : "help";
const opt = (name, fallback = null) => {
  const index = argv.indexOf(`--${name}`);
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback;
};
const flag = (name) => argv.includes(`--${name}`);
const BASE = (opt("base") ?? "https://api.robertoagent.com").replace(/\/+$/, "");
const REST = (opt("rest-base") ?? `${BASE}/api/agent-hub`).replace(/\/+$/, "");
const UA = opt("user-agent") ?? "RobertoAgentHub/1.0 (+https://robertoagent.com/connect)";
const WAIT = Number(opt("wait") ?? 300) * 1000;
const HOOK = opt("owner-hook");
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(BASE);
const RUN = `cf-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

/** The packaged MCP URL, re-rooted on --base when probing a stand-in. */
function mcpUrl(platform = "chatgpt") {
  const packaged = new URL(PACKAGES[platform]);
  return `${BASE}${packaged.pathname}`;
}

// ------------------------------------------------------------------ results
const results = [];
let failures = 0;
function record(level, id, message) {
  results.push({ level, id, message });
  if (level === "FAIL") failures += 1;
  if (!flag("json")) process.stdout.write(`${level.padEnd(4)}  ${id.padEnd(44)}  ${message}\n`);
}
const pass = (id, message) => record("PASS", id, message);
const fail = (id, message) => record("FAIL", id, message);
const warn = (id, message) => record("WARN", id, message);
const skip = (id, message) => record("SKIP", id, message);
function check(condition, id, message, failMessage = message) {
  if (condition) pass(id, message);
  else fail(id, failMessage);
  return Boolean(condition);
}
class Stop extends Error {}
/** Runs an optional group of checks: an exception is recorded as one FAIL and the command carries on. */
async function guarded(id, fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof Stop) throw error;
    fail(`${id}.error`, error instanceof Error ? error.message : String(error));
    return null;
  }
}
async function step(id, fn) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof Stop) throw error;
    fail(id, error instanceof Error ? error.message : String(error));
    throw new Stop(id);
  }
}

// --------------------------------------------------------------------- http
async function http(url, { method = "GET", headers = {}, body, form, json, redirect = "manual", userAgent = UA } = {}) {
  const init = { method, headers: { "user-agent": userAgent, ...headers }, redirect };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers["content-type"] = "application/json";
  } else if (form !== undefined) {
    init.body = new URLSearchParams(form).toString();
    init.headers["content-type"] = "application/x-www-form-urlencoded";
  } else if (body !== undefined) {
    init.body = body;
  }
  const response = await fetch(url, init);
  const text = await response.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: response.status, headers: response.headers, text, json: parsed };
}

let rpcId = 1;
/** One MCP JSON-RPC call. modern = 2026-07-28 (headers + _meta); otherwise the 2025 era. */
async function mcp(token, method, params = {}, { modern = false, platform = "chatgpt" } = {}) {
  const headers = { accept: "application/json, text/event-stream" };
  if (token) headers.authorization = `Bearer ${token}`;
  let payloadParams = params;
  if (modern) {
    headers["mcp-protocol-version"] = "2026-07-28";
    headers["mcp-method"] = method;
    if (typeof params.name === "string") headers["mcp-name"] = params.name;
    payloadParams = { ...params, _meta: { ...(params._meta ?? {}), "io.modelcontextprotocol/protocolVersion": "2026-07-28" } };
  } else if (method !== "initialize") {
    headers["mcp-protocol-version"] = "2025-06-18";
  }
  return await http(mcpUrl(platform), { method: "POST", headers, json: { jsonrpc: "2.0", id: rpcId++, method, params: payloadParams } });
}

async function tool(token, name, args = {}, opts = {}) {
  const res = await mcp(token, "tools/call", { name, arguments: args }, opts);
  if (res.status !== 200 || !res.json?.result) throw new Error(`${name}: HTTP ${res.status} ${res.text.slice(0, 200)}`);
  return { isError: res.json.result.isError === true, value: res.json.result.structuredContent ?? JSON.parse(res.json.result.content?.[0]?.text ?? "null") };
}

async function okTool(token, name, args = {}, opts = {}) {
  const result = await tool(token, name, args, opts);
  if (result.isError) throw new Error(`${name} returned an error: ${JSON.stringify(result.value).slice(0, 300)}`);
  scanOutput(name, result.value);
  return result.value;
}

const SECRETISH = /\b(rbh[or]?_[A-Za-z0-9_-]{16,}|whsec_[A-Za-z0-9+/=]{16,}|sk-[A-Za-z0-9]{20,})/;
const DEBUG_KEYS = /^(trace_?id|request_?id|session_?id|debug|stack|log)$/i;
const outputProblems = [];
function scanOutput(name, value) {
  const walk = (node, path) => {
    if (node && typeof node === "object") {
      for (const [key, child] of Object.entries(node)) {
        if (DEBUG_KEYS.test(key)) outputProblems.push(`${name}: field ${path}${key}`);
        walk(child, `${path}${key}.`);
      }
    } else if (typeof node === "string" && SECRETISH.test(node) && name !== "set_callback_webhook") {
      outputProblems.push(`${name}: secret-shaped value at ${path}`);
    }
  };
  walk(value, "");
}

// ---------------------------------------------------------------- owner hook
async function owner(action, payload, humanText) {
  if (HOOK) {
    const reply = await new Promise((resolve, reject) => {
      const child = spawn("sh", ["-c", HOOK], { stdio: ["pipe", "pipe", "inherit"] });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.on("error", reject);
      child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(`owner hook exited ${code} for ${action}`))));
      child.stdin.end(JSON.stringify({ action, ...payload }));
    });
    return reply ? JSON.parse(reply) : {};
  }
  process.stderr.write(`\n>>> ACTION NEEDED (${action}): ${humanText}\n`);
  return null;
}

async function waitFor(fn, { timeout = WAIT, interval = 2000 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

/**
 * The owner sends the agent a message, as from a Roberto room (the optional send_owner_message hook action).
 * Returns {message_id} from a hook, {human: true} after prompting a person (no hook), or null when the
 * hook can't send messages (the caller skips the message checks).
 */
async function ownerSendsMessage(connectionId, text) {
  if (!HOOK) {
    await owner("send_owner_message", {}, `in Roberto, open a room that only you are in, pick this agent in the room's model picker (or @mention it) and send exactly:\n${text}\n`);
    return { human: true };
  }
  try {
    const reply = await owner("send_owner_message", { connection_id: connectionId, text }, "");
    return typeof reply?.message_id === "string" ? reply : null;
  } catch {
    return null;
  }
}
const NO_MESSAGE_HOOK = "the owner hook can't send messages (optional action send_owner_message)";

/** Pages through check_inbox from the start, up to 1000 events. */
async function allInboxEvents(token) {
  const events = [];
  let cursor;
  for (let page = 0; page < 10; page += 1) {
    const result = await okTool(token, "check_inbox", cursor ? { cursor, limit: 100 } : { limit: 100 });
    events.push(...result.events);
    cursor = result.cursor;
    if (!result.has_more) break;
  }
  return events;
}

/** Waits until check_messages lists an open message with this text; returns it, or null. */
async function waitForMessage(token, text, timeout = WAIT) {
  return await waitFor(async () => (await okTool(token, "check_messages", { limit: 100 })).messages.find((entry) => entry.text === text) ?? null, { timeout });
}

/** The agent side of the conversation bridge: check_messages → acknowledge_message → post_message (reply_to). */
async function agentAnswers(token, message, prefix, { progress = false } = {}) {
  const acked = await okTool(token, "acknowledge_message", { message_id: message.id });
  check(acked.message?.id === message.id && acked.message?.status === "working", `${prefix}.acknowledge_message`, `acknowledge_message -> status ${acked.message?.status} (the owner sees "working")`);
  if (progress) {
    const update = await okTool(token, "post_message", { reply_to: message.id, kind: "progress", id: `${RUN}-${prefix}-progress`, text: "Looking into it (conformance)" });
    const still = (await okTool(token, "check_messages", { limit: 100 })).messages.find((entry) => entry.id === message.id);
    check(update.created === true && update.message?.kind === "progress" && still?.status === "working", `${prefix}.progress`, `post_message kind progress -> posted; the owner's message stays ${still?.status}`);
  }
  const reply = await okTool(token, "post_message", { reply_to: message.id, id: `${RUN}-${prefix}-reply`, text: `Conformance reply to ${message.id}` });
  check(reply.created === true && reply.message?.kind === "reply" && reply.message?.reply_to === message.id && reply.thread?.id === message.thread_id, `${prefix}.post_message`, `post_message reply_to -> created, kind ${reply.message?.kind}, same thread`);
  const history = await okTool(token, "check_messages", { include_replied: true, limit: 100 });
  const after = history.messages.find((entry) => entry.id === message.id);
  check(after?.status === "replied" && Boolean(after.replied_at), `${prefix}.replied`, `the owner's message -> ${after?.status} (check_messages include_replied)`);
  return reply;
}

async function credential(mode = "mcp_webhook") {
  const name = opt("token-env") ?? "ROBERTO_HUB_TOKEN";
  if (process.env[name]) return process.env[name];
  const reply = await owner("issue_credential", { mode }, `set ${name} to an agent credential (Roberto → Account → Integrations → Connect → Other MCP agent).`);
  return reply?.token ?? null;
}

// ---------------------------------------------------------------- receivers
async function startReceiver({ requireBearer = null, secret = null } = {}) {
  const [host, port] = (opt("listen") ?? "127.0.0.1:0").split(":");
  const received = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const entry = { method: req.method, path: req.url ?? "/", headers: req.headers, body, json: null, at: Date.now() };
      if (req.method === "GET" && entry.path.startsWith("/callback")) {
        received.push(entry);
        res.writeHead(200, { "content-type": "text/plain" }).end("Roberto conformance: authorization received. You can close this tab.");
        return;
      }
      try {
        entry.json = JSON.parse(body);
      } catch {
        entry.json = null;
      }
      received.push(entry);
      if (requireBearer && req.headers.authorization !== `Bearer ${requireBearer}`) {
        res.writeHead(401).end();
        return;
      }
      if (entry.json?.type === "verification" && secret) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ challenge: entry.json.challenge }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise((resolve) => server.listen(Number(port), host, resolve));
  const address = server.address();
  const local = `http://${address.address}:${address.port}`;
  const url = opt("public-url") ?? local;
  return { url, local, received, close: () => new Promise((resolve) => server.close(resolve)) };
}

/** Standard Webhooks verification: v1,base64(HMAC-SHA256(base64(secret), "{id}.{ts}.{body}")). */
function verifyStandardWebhook(secret, headers, body) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const id = headers["webhook-id"];
  const ts = headers["webhook-timestamp"];
  const signatures = String(headers["webhook-signature"] ?? "").split(" ");
  if (!id || !ts) return false;
  const expected = createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest();
  return signatures.some((candidate) => {
    const [version, value] = candidate.split(",");
    if (version !== "v1" || !value) return false;
    const given = Buffer.from(value, "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

// ------------------------------------------------------------------ commands
async function cmdMetadata() {
  const platform = "chatgpt";
  check(PACKAGES.chatgpt === PACKAGES.cursor, "package.same-server", `ChatGPT and Cursor packages use the same MCP URL (${PACKAGES.chatgpt})`);
  const url = mcpUrl(platform);
  const unauth = await http(url, { method: "POST", headers: { accept: "application/json, text/event-stream" }, json: { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "conformance", version: "1" } } } });
  const challenge = unauth.headers.get("www-authenticate") ?? "";
  check(unauth.status === 401, "mcp.401", `unauthenticated initialize -> HTTP ${unauth.status} (expect 401)`);
  const prmUrl = /resource_metadata="([^"]+)"/.exec(challenge)?.[1];
  check(/^Bearer /.test(challenge) && prmUrl, "mcp.www-authenticate", `WWW-Authenticate: ${challenge.slice(0, 160) || "(missing)"}`);
  const prm = await http(prmUrl ?? `${BASE}/.well-known/oauth-protected-resource/mcp`);
  check(prm.status === 200 && prm.json, "prm.fetch", `protected resource metadata -> HTTP ${prm.status}`);
  check(prm.json?.resource === url, "prm.resource", `resource = ${prm.json?.resource} (expect ${url})`);
  const issuer = prm.json?.authorization_servers?.[0];
  check(Boolean(issuer), "prm.authorization_servers", `authorization_servers = ${JSON.stringify(prm.json?.authorization_servers)}`);
  const missingScopes = SCOPES.filter((scope) => !prm.json?.scopes_supported?.includes(scope));
  check(missingScopes.length === 0, "prm.scopes", `scopes_supported includes ${SCOPES.join(" ")}`, `scopes_supported = ${JSON.stringify(prm.json?.scopes_supported)}; missing ${missingScopes.join(" ")}`);
  const prmRoot = await http(`${BASE}/.well-known/oauth-protected-resource`);
  check(prmRoot.status === 200 && prmRoot.json?.resource === url, "prm.root", `/.well-known/oauth-protected-resource -> HTTP ${prmRoot.status} (ChatGPT looks here too)`);
  const as = await http(`${issuer ?? BASE}/.well-known/oauth-authorization-server`);
  const m = as.json ?? {};
  check(as.status === 200, "as.fetch", `authorization server metadata -> HTTP ${as.status}`);
  check(Boolean(issuer) && m.issuer === issuer, "as.issuer", `issuer ${m.issuer} matches authorization_servers[0] exactly`);
  check(m.code_challenge_methods_supported?.includes("S256"), "as.pkce", `code_challenge_methods_supported = ${JSON.stringify(m.code_challenge_methods_supported)} (ChatGPT, Cursor, Muse need S256)`);
  check(m.client_id_metadata_document_supported === true, "as.cimd", "client_id_metadata_document_supported = true (ChatGPT prefers CIMD)");
  check(m.authorization_response_iss_parameter_supported === true, "as.iss", "authorization_response_iss_parameter_supported = true (stable ChatGPT redirect)");
  check(typeof m.registration_endpoint === "string", "as.dcr", `registration_endpoint = ${m.registration_endpoint} (Cursor DCR)`);
  check(m.token_endpoint_auth_methods_supported?.some((method) => method === "none" || method === "private_key_jwt"), "as.token-auth", `token_endpoint_auth_methods_supported = ${JSON.stringify(m.token_endpoint_auth_methods_supported)} (ChatGPT: none or private_key_jwt)`);
  check(m.grant_types_supported?.includes("authorization_code") && m.grant_types_supported?.includes("refresh_token"), "as.grants", `grant_types_supported = ${JSON.stringify(m.grant_types_supported)}`);
  check(m.response_types_supported?.includes("code"), "as.response-types", "response_types_supported includes code");
  check(!m.grant_types_supported?.includes("client_credentials"), "as.no-m2m", "no client_credentials grant (ChatGPT doesn't support machine-to-machine grants)");
  check(m.scopes_supported?.includes("hub:read"), "as.read-only-scope", "hub:read offered (Muse Read Only option)");
  if (!LOOPBACK) {
    for (const endpoint of ["authorization_endpoint", "token_endpoint", "registration_endpoint"]) check(String(m[endpoint] ?? "").startsWith("https://"), `as.${endpoint}.https`, `${endpoint} ${m[endpoint]}`);
    const challengeToken = await http(`${BASE}/.well-known/openai-apps-challenge`);
    if (challengeToken.status === 200) check(/^[A-Za-z0-9._-]{8,256}$/.test(challengeToken.text.trim()) && !/[{[]/.test(challengeToken.text), "openai.domain-challenge", `serves a plain-text token (${challengeToken.text.trim().length} chars)`);
    else warn("openai.domain-challenge", `HTTP ${challengeToken.status}: set the token shown in the OpenAI portal before MCPs → Connect`);
    for (const slug of ["grok-bot", "openai-dots", "meta-muse"]) {
      const page = await http(`https://robertoagent.com/connect/${slug}.md`);
      check(page.status === 200 && /markdown/.test(page.headers.get("content-type") ?? "") && !SECRETISH.test(page.text), `playbook.${slug}`, `https://robertoagent.com/connect/${slug}.md -> HTTP ${page.status} ${page.headers.get("content-type") ?? ""}`);
    }
  }
}

async function cmdEdge() {
  if (LOOPBACK) return skip("edge", "stand-in: no edge in front of a loopback server");
  const agents = { "python-httpx/0.27.0": "Python connector backends", "Go-http-client/2.0": "Go connector backends", node: "Node fetch default", "curl/8.5.0": "curl", "openai-mcp/1.0.0": "ChatGPT MCP client (reported)", "Cursor/1.7.0": "Cursor" };
  for (const [agent, label] of Object.entries(agents)) {
    const res = await http(mcpUrl(), { method: "POST", userAgent: agent, json: { jsonrpc: "2.0", id: 1, method: "ping" } });
    check(res.status === 401, `edge.${agent.split("/")[0]}`, `${label} (${agent}) -> HTTP ${res.status} (expect 401 from the app, not an edge 403)`);
  }
  for (const path of ["/oauth/token", "/oauth/register"]) {
    const res = await http(`${BASE}${path}`, { method: "POST", userAgent: "python-httpx/0.27.0", form: {} });
    check(res.status !== 403, `edge${path.replace(/\//g, ".")}`, `python-httpx POST ${path} -> HTTP ${res.status} (expect 400/401, not 403)`);
  }
}

function pkce() {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

async function metadataFor() {
  const prm = await http(`${BASE}/.well-known/oauth-protected-resource/mcp`);
  const issuer = prm.json?.authorization_servers?.[0] ?? BASE;
  const as = await http(`${issuer}/.well-known/oauth-authorization-server`);
  if (as.status !== 200) throw new Error(`authorization server metadata -> HTTP ${as.status}`);
  return as.json;
}

async function cmdRegister() {
  const meta = await step("register.metadata", metadataFor);
  for (const [platform, redirects] of Object.entries(REDIRECTS)) {
    const res = await http(meta.registration_endpoint, { method: "POST", json: { client_name: `${platform} conformance ${RUN}`, redirect_uris: redirects, token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] } });
    if (!check(res.status === 201 && res.json?.client_id, `register.${platform}`, `DCR with ${redirects.join(", ")} -> HTTP ${res.status}`)) continue;
    const { challenge } = pkce();
    const authorize = new URL(meta.authorization_endpoint);
    Object.entries({ client_id: res.json.client_id, redirect_uri: redirects[0], response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state: "s1", resource: mcpUrl(platform), scope: SCOPES.join(" ") }).forEach(([key, value]) => authorize.searchParams.set(key, value));
    const ok = await http(authorize.toString());
    const location = ok.headers.get("location") ?? "";
    check(ok.status >= 300 && ok.status < 400 && !location.startsWith(redirects[0]), `authorize.${platform}`, `valid request -> HTTP ${ok.status} to the consent page (${location.split("?")[0]})`);
    authorize.searchParams.set("code_challenge_method", "plain");
    const bad = await http(authorize.toString());
    const errorLocation = new URL(bad.headers.get("location") ?? "about:blank");
    check(bad.status >= 300 && bad.status < 400 && errorLocation.searchParams.get("error") === "invalid_request" && errorLocation.searchParams.get("state") === "s1", `authorize.${platform}.pkce-plain`, `PKCE plain refused with error=invalid_request back to ${redirects[0]}`);
    check(errorLocation.searchParams.get("iss") === meta.issuer, `authorize.${platform}.iss`, `error response carries iss=${errorLocation.searchParams.get("iss")} (RFC 9207, exact match)`);
  }
  const confidential = await http(meta.registration_endpoint, { method: "POST", json: { client_name: `confidential conformance ${RUN}`, redirect_uris: REDIRECTS.cursor, token_endpoint_auth_method: "client_secret_basic" } });
  if (confidential.status === 201) pass("register.confidential", "server also accepts confidential clients");
  else warn("register.confidential", `confidential client registration -> HTTP ${confidential.status} ${confidential.json?.error ?? ""}: Cursor (and Muse, if it needs a client secret) must register as public clients (token_endpoint_auth_method none)`);
}

async function cmdOauth() {
  const meta = await step("oauth.metadata", metadataFor);
  const receiver = await startReceiver();
  const redirect = `${receiver.local}/callback`;
  try {
    const reg = await step("oauth.register", async () => {
      const res = await http(meta.registration_endpoint, { method: "POST", json: { client_name: `Conformance ${RUN}`, redirect_uris: [redirect, ...REDIRECTS.chatgpt], token_endpoint_auth_method: "none" } });
      if (res.status !== 201) throw new Error(`DCR -> HTTP ${res.status} ${res.text.slice(0, 200)}`);
      pass("oauth.register", `DCR client with loopback + ChatGPT redirect URIs (${res.json.token_endpoint_auth_method})`);
      return res.json;
    });
    const { verifier, challenge } = pkce();
    const state = randomBytes(8).toString("hex");
    const authorize = new URL(meta.authorization_endpoint);
    const scope = opt("scope") ?? SCOPES.join(" ");
    Object.entries({ client_id: reg.client_id, redirect_uri: redirect, response_type: "code", code_challenge: challenge, code_challenge_method: "S256", state, resource: mcpUrl(), scope }).forEach(([key, value]) => authorize.searchParams.set(key, value));
    const hookReply = await owner("approve_oauth", { authorize_url: authorize.toString(), redirect_uri: redirect }, `open this URL, sign in to Roberto and choose Approve:\n${authorize}\n`);
    let callback = hookReply?.callback_url ?? null;
    if (!callback) {
      const hit = await waitFor(() => receiver.received.find((entry) => entry.method === "GET" && entry.path.startsWith("/callback")) ?? null);
      callback = hit ? `${receiver.local}${hit.path}` : null;
    }
    if (!callback) throw new Error("no authorization callback received");
    const params = new URL(callback).searchParams;
    check(params.get("state") === state, "oauth.state", "state echoed");
    check(params.get("iss") === meta.issuer, "oauth.iss", `iss=${params.get("iss")} equals the issuer exactly (RFC 9207)`);
    const code = params.get("code");
    if (!check(Boolean(code), "oauth.code", code ? "authorization code received" : `error=${params.get("error")}`)) return;
    const token = await http(meta.token_endpoint, { method: "POST", form: { grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirect, resource: mcpUrl() } });
    check(token.status === 200 && token.json?.token_type === "Bearer" && token.json?.access_token && token.json?.refresh_token, "oauth.token", `token exchange -> HTTP ${token.status}, scope "${token.json?.scope}", expires_in ${token.json?.expires_in}`);
    const refreshed = await http(meta.token_endpoint, { method: "POST", form: { grant_type: "refresh_token", refresh_token: token.json.refresh_token, client_id: reg.client_id, resource: mcpUrl() } });
    check(refreshed.status === 200 && refreshed.json?.refresh_token && refreshed.json.refresh_token !== token.json.refresh_token, "oauth.refresh-rotation", `refresh -> HTTP ${refreshed.status}, refresh token rotated`);
    const wrongAudience = await http(meta.token_endpoint, { method: "POST", form: { grant_type: "refresh_token", refresh_token: refreshed.json?.refresh_token ?? "", client_id: reg.client_id, resource: `${BASE}/not-the-mcp` } });
    check(wrongAudience.status === 400, "oauth.audience", `refresh for a different resource -> HTTP ${wrongAudience.status} (expect 400 invalid_target)`);
    const access = refreshed.json?.access_token ?? token.json.access_token;
    if (scope === "hub:read") await cmdReadOnly(access);
    else await cmdSession(access, { oauth: true });
    // Last, because a replayed code must revoke every token issued from it.
    const replay = await http(meta.token_endpoint, { method: "POST", form: { grant_type: "authorization_code", code, code_verifier: verifier, client_id: reg.client_id, redirect_uri: redirect, resource: mcpUrl() } });
    check(replay.status === 400, "oauth.code-replay", `replaying the code -> HTTP ${replay.status} (expect 400 invalid_grant)`);
    const afterReplay = await mcp(access, "ping", {});
    check(afterReplay.status === 401, "oauth.code-replay.revokes", `after the replay, the issued access token -> HTTP ${afterReplay.status} (expect 401: the token family is revoked)`);
  } finally {
    await receiver.close();
  }
}

/** The conversation bridge in `session`: the agent's read-only calls, then (with an owner hook) one full message. */
async function sessionMessages(token, who) {
  // Agent side first. Reading needs hub:chat; it never creates anything.
  const open = await okTool(token, "check_messages", { limit: 100 });
  check(Array.isArray(open.messages) && open.messages.every((entry) => entry.direction === "to_agent" && ["queued", "delivered", "working"].includes(entry.status)), "tool.check_messages", `check_messages -> ${open.messages?.length} open messages from the owner`);
  const stray = await tool(token, "acknowledge_message", { message_id: randomUUID() });
  check(stray.isError && stray.value?.error?.code === "not_found", "errors.message-not-found", `acknowledge_message on an unknown message -> ${stray.value?.error?.code}`);
  // The owner's message (needs the owner): only when a hook is present and supports send_owner_message.
  if (HOOK) {
    const text = `Conformance ${RUN}: what's on my task list?`;
    const sent = await ownerSendsMessage(who.connection_id, text);
    if (!sent) skip("case.M.message", NO_MESSAGE_HOOK);
    else {
      const message = await waitForMessage(token, text, 30_000);
      check(Boolean(message) && message.status === "delivered" && Boolean(message.thread_id) && (!sent.message_id || sent.message_id === message.id), "case.M1.check_messages", message ? `check_messages lists the owner's message (status ${message.status}, read receipt)` : "the owner's message never appeared in check_messages");
      if (message) {
        const events = await allInboxEvents(token);
        const event = events.find((entry) => entry.name === "message.created" && entry.data?.message_id === message.id);
        check(Boolean(event) && event.data.text === text && event.data.thread_id === message.thread_id, "case.M1.inbox", "check_inbox carries message.created with message_id, thread_id and text");
        await agentAnswers(token, message, "case.M3", { progress: true });
        const retry = await okTool(token, "post_message", { reply_to: message.id, id: `${RUN}-case.M3-reply`, text: `Conformance reply to ${message.id}` });
        check(retry.created === false, "case.M3.idempotent", "post_message with the same id again -> created false (not posted twice)");
        const remaining = await okTool(token, "check_messages", { limit: 100 });
        check(!remaining.messages.some((entry) => entry.id === message.id), "case.M3.closed", "a replied message is no longer listed by check_messages");
        const asked = await okTool(token, "create_question", { id: `${RUN}-thread-q`, prompt: "Which list should I read first? (conformance)", options: [{ id: "work", label: "Work" }, { id: "home", label: "Home" }], thread_id: message.thread_id });
        check(asked.question?.thread_id === message.thread_id, "case.M4.create_question.thread_id", "create_question with thread_id -> the question carries that thread_id");
        await okTool(token, "cancel_question", { question_id: `${RUN}-thread-q` });
      }
    }
  } else {
    skip("case.M.message", "the owner's message needs the owner (pass --owner-hook with send_owner_message)");
  }
}

async function cmdSession(givenToken = null, { oauth = false } = {}) {
  const token = givenToken ?? (await credential());
  if (!token) return skip("session", "no credential (set ROBERTO_HUB_TOKEN or pass --owner-hook)");
  const init = await mcp(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "conformance", version: "1" } });
  check(init.status === 200 && init.json?.result?.protocolVersion === "2025-06-18", "mcp.initialize", `2025 initialize -> ${init.json?.result?.protocolVersion} (serverInfo ${init.json?.result?.serverInfo?.name})`);
  check(typeof init.json?.result?.instructions === "string" && init.json.result.instructions.length > 0, "mcp.instructions", "server instructions present");
  const note = await http(mcpUrl(), { method: "POST", headers: { authorization: `Bearer ${token}` }, json: { jsonrpc: "2.0", method: "notifications/initialized" } });
  check(note.status === 202, "mcp.notification", `notifications/initialized -> HTTP ${note.status} (expect 202)`);
  const discover = await mcp(token, "server/discover", {}, { modern: true });
  const caps = discover.json?.result?.capabilities ?? {};
  check(discover.json?.result?.resultType === "complete" && discover.json.result.supportedVersions?.includes("2026-07-28"), "mcp.discover", `server/discover (2026-07-28) -> versions ${JSON.stringify(discover.json?.result?.supportedVersions)}`);
  check(caps.tools && caps.events, "mcp.discover.events", "capabilities advertise tools and events (MCP Events for dots)");
  for (const modern of [false, true]) {
    const list = await mcp(token, "tools/list", {}, { modern });
    const tools = list.json?.result?.tools ?? [];
    const names = tools.map((entry) => entry.name).sort();
    const expected = CATALOG.tools.map((entry) => entry.name).sort();
    const era = modern ? "2026" : "2025";
    check(JSON.stringify(names) === JSON.stringify(expected), `tools.list.${era}`, `tools/list (${era}) serves the ${expected.length} catalog tools`, `served ${names.join(",")}`);
    const explicit = tools.length > 0 && tools.every((entry) => ["readOnlyHint", "destructiveHint", "openWorldHint"].every((hint) => typeof entry.annotations?.[hint] === "boolean"));
    check(explicit, `tools.annotations.${era}`, "every tool sets readOnlyHint, destructiveHint and openWorldHint explicitly");
    const drift = tools.length === 0 ? [{ name: "(no tools served)" }] : tools.filter((entry) => {
      const snapshot = CATALOG.tools.find((candidate) => candidate.name === entry.name);
      return !snapshot || ["readOnlyHint", "destructiveHint", "openWorldHint", "idempotentHint"].some((hint) => snapshot.annotations[hint] !== entry.annotations?.[hint]);
    });
    check(drift.length === 0, `tools.catalog-match.${era}`, "annotations equal shared/tool-catalog.json", `drift: ${drift.map((entry) => entry.name).join(", ")}`);
    check(tools.length > 0 && tools.every((entry) => entry.description && entry.title && entry.inputSchema?.type === "object"), `tools.metadata.${era}`, "every tool has a title, description and object input schema");
    check(tools.length > 0 && tools.every((entry) => Array.isArray(entry.securitySchemes)), `tools.securitySchemes.${era}`, "every tool declares securitySchemes (per-tool OAuth for ChatGPT)");
  }
  const events = await mcp(token, "events/list", {}, { modern: true });
  const eventNames = (events.json?.result?.events ?? []).map((entry) => entry.name).sort();
  check(JSON.stringify(eventNames) === JSON.stringify(CATALOG.events.map((entry) => entry.name).sort()), "events.list", `events/list -> ${eventNames.join(", ")}`);
  check((events.json?.result?.events ?? []).every((entry) => entry.delivery?.includes("webhook") && entry.payloadSchema && entry.inputSchema), "events.shape", "each event has delivery [webhook], inputSchema and payloadSchema");

  const who = await okTool(token, "whoami", {}, { modern: true });
  check(Array.isArray(who.scopes) && who.scopes.length > 0, "tool.whoami", `whoami -> provider ${who.provider}, scopes ${who.scopes.join(" ")}${oauth ? " (OAuth)" : ""}`);

  // The ChatGPT review test cases, as the tool calls a correct run makes.
  const item = await okTool(token, "upsert_work_item", { id: `${RUN}-task`, kind: "task", title: "Renew passport (conformance)", status: "todo", next_step: "Book a photo appointment", due_at: "2030-11-01T17:00:00Z" });
  const again = await okTool(token, "upsert_work_item", { id: `${RUN}-task`, kind: "task", title: "Renew passport (conformance)", status: "todo", next_step: "Book a photo appointment", due_at: "2030-11-01T17:00:00Z" });
  check(item.item?.id === `${RUN}-task` && again.item?.revision === item.item.revision && again.changed === false, "case.P2.upsert", `upsert_work_item creates once; repeating is unchanged (revision ${item.item?.revision})`);
  const question = await okTool(token, "create_question", { id: `${RUN}-q`, kind: "question", prompt: "Which restaurant should I book for Friday dinner? (conformance)", options: [{ id: "luigis", label: "Luigi's" }, { id: "sakura", label: "Sakura" }], urgency: "low" });
  check(question.question?.status === "pending" && question.created === true, "case.P3.create_question", `create_question -> pending, revision ${question.question?.revision}`);
  const pending = await okTool(token, "get_answer", { question_id: `${RUN}-q` });
  check(pending.status === "pending", "case.P4.get_answer.pending", "get_answer -> pending before the user answers (no acknowledge)");
  const job = await okTool(token, "handoff_goal", { idempotency_key: `${RUN}-job`, goal: "Draft a packing list for a 3-day trip to Lisbon in November (conformance; decline me)" });
  check(job.job?.status === "needs_user", "case.P5.handoff_goal", `handoff_goal -> ${job.job?.status} (${job.job?.status_reason})`);
  const fetched = await okTool(token, "get_job", { job_id: job.job.id });
  check(fetched.status === "needs_user", "case.P5.get_job", "get_job -> needs_user until the user approves");
  const checkpoint = await okTool(token, "post_checkpoint", { id: `${RUN}-cp`, work_item_id: `${RUN}-task`, summary: "Conformance checkpoint" });
  check(checkpoint.created === true, "tool.post_checkpoint", "post_checkpoint records once");
  const listed = await okTool(token, "list_work_items", { kind: "task", limit: 100 });
  check(listed.items?.some((entry) => entry.id === `${RUN}-task`), "tool.list_work_items", "list_work_items returns the saved task");
  const inbox = await okTool(token, "check_inbox", { limit: 5 });
  check(Array.isArray(inbox.events) && typeof inbox.cursor === "string", "tool.check_inbox", `check_inbox -> ${inbox.events.length} events and a cursor`);
  const unknown = await tool(token, "get_answer", { question_id: `${RUN}-missing` });
  check(unknown.isError && unknown.value?.error?.code === "not_found", "errors.shape", `unknown id -> isError with code ${unknown.value?.error?.code}`);
  await guarded("case.M", () => sessionMessages(token, who));
  // Answer flow (needs the owner): only when a hook is present.
  if (HOOK) {
    await owner("answer_question", { connection_id: who.connection_id, question_id: `${RUN}-q`, revision: question.question.revision, choice: "sakura" }, "");
    const answered = await okTool(token, "get_answer", { question_id: `${RUN}-q` });
    check(answered.status === "answered" && answered.answer?.choice === "sakura" && answered.answer?.author?.verified === true, "case.P4.get_answer.answered", `get_answer -> answered, choice ${answered.answer?.choice}, verified owner`);
    const acked = await okTool(token, "acknowledge_answer", { question_id: `${RUN}-q`, revision: answered.revision });
    check(Boolean(acked.answer?.acknowledged_at), "case.P4.acknowledge_answer", "acknowledge_answer sets acknowledged_at");
  } else {
    await okTool(token, "cancel_question", { question_id: `${RUN}-q` });
    skip("case.P4.answered", "answering needs the owner (pass --owner-hook); question withdrawn instead");
  }
  const cancelled = await okTool(token, "cancel_job", { job_id: job.job.id });
  check(cancelled.status === "cancelled", "cleanup.cancel_job", "cancel_job -> cancelled");
  check(outputProblems.length === 0, "outputs.minimal", "no secret-shaped values or debug/trace fields in any tool output", outputProblems.join("; "));
  const names = CATALOG.tools.map((entry) => entry.name);
  check(!names.some((name) => /^(delete|remove|send|execute|run|exec)_/.test(name) || /secret|password|credential/.test(name)), "negative.no-unreviewable-tools", "no delete/send/execute or secret-reading tools (negative cases N1, N2)");
}

/** Muse's Read Only option: a hub:read connection can read but not write, and says which scope it lacks. */
async function cmdReadOnly(token) {
  const who = await okTool(token, "whoami", {});
  check(JSON.stringify(who.scopes) === JSON.stringify(["hub:read"]), "readonly.scopes", `whoami -> scopes ${who.scopes.join(" ")}`);
  const read = await tool(token, "check_inbox", {});
  check(!read.isError, "readonly.read", "check_inbox (Read) works");
  const write = await mcp(token, "tools/call", { name: "upsert_work_item", arguments: { id: `${RUN}-ro`, kind: "task", title: "should fail" } });
  const result = write.json?.result ?? {};
  check(result.isError === true && result.structuredContent?.error?.code === "insufficient_scope", "readonly.write-refused", `upsert_work_item -> ${result.structuredContent?.error?.code}`);
  check(Array.isArray(result._meta?.["mcp/www_authenticate"]) && /insufficient_scope/.test(result._meta["mcp/www_authenticate"][0]), "readonly.www-authenticate", "error carries _meta[\"mcp/www_authenticate\"] (ChatGPT re-link UI)");
  const ask = await tool(token, "create_question", { id: `${RUN}-ro-q`, prompt: "should fail" });
  check(ask.isError && ask.value?.error?.code === "insufficient_scope", "readonly.ask-refused", "create_question -> insufficient_scope");
  const messages = await tool(token, "check_messages", {});
  check(messages.isError && messages.value?.error?.code === "insufficient_scope", "readonly.messages-refused", `check_messages -> ${messages.value?.error?.code} (the owner's messages need hub:chat)`);
}

async function cmdEvents() {
  const token = await credential("oauth_events");
  if (!token) return skip("events", "no credential");
  const secret = `whsec_${randomBytes(32).toString("base64")}`;
  const receiver = await startReceiver({ secret });
  try {
    if (!LOOPBACK && !opt("public-url")) return skip("events", "production needs --public-url (an https URL that forwards to --listen)");
    const question = await okTool(token, "create_question", { id: `${RUN}-evq`, prompt: "Events conformance: pick one", options: [{ id: "a", label: "A" }, { id: "b", label: "B" }] });
    const subscribe = await mcp(token, "events/subscribe", { name: "answer.created", arguments: { question_id: `${RUN}-evq` }, delivery: { mode: "webhook", url: `${receiver.url}/events`, secret }, cursor: null }, { modern: true });
    const sub = subscribe.json?.result;
    check(subscribe.status === 200 && sub?.id, "events.subscribe", `events/subscribe -> id ${sub?.id ? "issued" : "missing"}, refreshBefore ${sub?.refreshBefore}`);
    const verification = receiver.received.find((entry) => entry.json?.type === "verification");
    check(verification && verifyStandardWebhook(secret, verification.headers, verification.body), "events.verification", "verification challenge POSTed, Standard Webhooks signature valid");
    check(verification?.headers["x-mcp-subscription-id"] === sub?.id, "events.verification.subscription-id", "X-MCP-Subscription-Id on the challenge");
    const again = await mcp(token, "events/subscribe", { name: "answer.created", arguments: { question_id: `${RUN}-evq` }, delivery: { mode: "webhook", url: `${receiver.url}/events`, secret }, cursor: null }, { modern: true });
    check(again.json?.result?.id === sub?.id, "events.subscribe.idempotent", "subscribing again returns the same subscription");
    const before = receiver.received.length;
    const who = await okTool(token, "whoami", {});
    await owner("answer_question", { connection_id: who.connection_id, question_id: `${RUN}-evq`, revision: question.question.revision, choice: "b" }, `answer "Events conformance: pick one" with B in Roberto.`);
    const delivery = await waitFor(() => receiver.received.slice(before).find((entry) => entry.json?.name === "answer.created") ?? null);
    if (!check(Boolean(delivery), "events.delivery", delivery ? "answer.created delivered" : "no delivery within the wait")) return;
    check(verifyStandardWebhook(secret, delivery.headers, delivery.body), "events.delivery.signature", "webhook-signature verifies with the subscription secret");
    check(delivery.headers["webhook-id"] === delivery.json.eventId, "events.delivery.webhook-id", "webhook-id equals eventId");
    check(delivery.headers["x-mcp-subscription-id"] === sub.id, "events.delivery.subscription-id", "X-MCP-Subscription-Id equals the subscription id");
    check(Buffer.byteLength(delivery.body) <= 262_144 && ["eventId", "name", "timestamp", "data", "cursor"].every((key) => key in delivery.json), "events.delivery.envelope", "one event per POST: eventId, name, timestamp, data, cursor (<= 256 KiB)");
    check(delivery.json.data?.question_id === `${RUN}-evq` && delivery.json.data?.answer?.choice === "b", "events.delivery.data", "data matches payloadSchema (question_id, answer)");
    const answer = await okTool(token, "get_answer", { question_id: `${RUN}-evq` });
    await okTool(token, "acknowledge_answer", { question_id: `${RUN}-evq`, revision: answer.revision });
    // A non-matching event (another question) must not reach this filtered subscription.
    const other = await okTool(token, "create_question", { id: `${RUN}-evq-other`, prompt: "Events conformance: unrelated", options: [{ id: "a", label: "A" }] });
    const mark = receiver.received.length;
    await owner("answer_question", { connection_id: who.connection_id, question_id: `${RUN}-evq-other`, revision: other.question.revision, choice: "a" }, `answer "Events conformance: unrelated" in Roberto.`);
    const stray = await waitFor(() => receiver.received.slice(mark).find((entry) => entry.json?.data?.question_id === `${RUN}-evq-other`) ?? null, { timeout: 8000 });
    check(!stray, "events.filter", "an answer to a different question is not delivered to the filtered subscription");
    const unsubscribe = await mcp(token, "events/unsubscribe", { name: "answer.created", arguments: { question_id: `${RUN}-evq` }, delivery: { mode: "webhook", url: `${receiver.url}/events` } }, { modern: true });
    check(unsubscribe.status === 200 && unsubscribe.json?.result, "events.unsubscribe", "events/unsubscribe -> empty result");
    // The owner's message wakes the dot: message.created on its own subscription, then the message loop.
    await guarded("events.message", async () => {
      const mark = receiver.received.length;
      const messageSub = await mcp(token, "events/subscribe", { name: "message.created", arguments: {}, delivery: { mode: "webhook", url: `${receiver.url}/events`, secret }, cursor: null }, { modern: true });
      if (!check(messageSub.status === 200 && messageSub.json?.result?.id, "events.message.subscribe", `events/subscribe message.created -> ${messageSub.json?.result?.id ? "subscribed" : `HTTP ${messageSub.status} ${messageSub.text.slice(0, 160)}`}`)) return;
      const text = `Events conformance ${RUN}: please reply`;
      const sent = await ownerSendsMessage(who.connection_id, text);
      if (!sent) return skip("events.message.delivery", NO_MESSAGE_HOOK);
      const delivery = await waitFor(() => receiver.received.slice(mark).find((entry) => entry.json?.name === "message.created" && entry.json?.data?.text === text) ?? null);
      if (!check(Boolean(delivery), "events.message.delivery", delivery ? "message.created delivered to the subscription" : "no message.created delivery within the wait")) return;
      check(verifyStandardWebhook(secret, delivery.headers, delivery.body) && delivery.headers["x-mcp-subscription-id"] === messageSub.json.result.id, "events.message.signature", "signed with the subscription secret, X-MCP-Subscription-Id matches");
      const data = delivery.json.data ?? {};
      check(["message_id", "thread_id", "text"].every((key) => typeof data[key] === "string" && data[key]), "events.message.data", "data has message_id, thread_id and text (payloadSchema required fields)");
      const listed = await okTool(token, "check_messages", { limit: 100 });
      const message = listed.messages.find((entry) => entry.id === data.message_id);
      if (!check(Boolean(message) && message.text === text, "events.message.check_messages", "check_messages lists the message whose id is data.message_id")) return;
      await agentAnswers(token, message, "events.message");
      const stop = await mcp(token, "events/unsubscribe", { name: "message.created", arguments: {}, delivery: { mode: "webhook", url: `${receiver.url}/events` } }, { modern: true });
      check(stop.status === 200 && stop.json?.result, "events.message.unsubscribe", "events/unsubscribe message.created -> empty result");
    });
  } finally {
    await receiver.close();
  }
}

async function cmdRoutine() {
  const token = await credential("mcp_webhook");
  if (!token) return skip("routine", "no credential");
  if (!LOOPBACK && !opt("public-url")) return skip("routine", "production needs --public-url (or point it at a real Grok Bot routine and watch its run history)");
  const key = `routine-key-${randomBytes(12).toString("hex")}`;
  const receiver = await startReceiver({ requireBearer: key });
  try {
    const set = await okTool(token, "set_callback_webhook", { url: `${receiver.url}/routine`, auth_header_value: key });
    check(/^whsec_/.test(set.signing_secret ?? ""), "routine.set_callback_webhook", "set_callback_webhook accepted the routine URL + key; signing secret returned once");
    const who = await okTool(token, "whoami", {});
    check(who.callback?.configured === true && who.callback?.url_host === new URL(receiver.url).host, "routine.whoami", `whoami -> callback.configured true, url_host ${who.callback?.url_host} (skill step 5 PASS)`);
    const question = await okTool(token, "create_question", { id: "q-roberto-setup-check", kind: "question", prompt: "Setup check: tap OK so Grok Bot knows your answers reach it.", options: [{ id: "ok", label: "OK" }], allow_free_text: false, urgency: "low" });
    await owner("answer_question", { connection_id: who.connection_id, question_id: "q-roberto-setup-check", revision: question.question.revision, choice: "ok" }, `answer the "Setup check" question in Roberto with OK.`);
    const delivery = await waitFor(() => receiver.received.find((entry) => entry.json?.name === "answer.created") ?? null);
    if (!check(Boolean(delivery), "routine.delivery", delivery ? "Roberto POSTed answer.created to the routine URL" : "no delivery within the wait")) return;
    check(delivery.headers.authorization === `Bearer ${key}`, "routine.bearer", "Authorization: Bearer <routine key> (Roberto added the Bearer prefix)");
    check(delivery.headers["content-type"]?.startsWith("application/json") && delivery.json.data?.question_id === "q-roberto-setup-check", "routine.body", "JSON body {eventId, name, data.question_id, ...} that the routine instruction expects");
    // The routine's "Process an event" steps:
    const answer = await okTool(token, "get_answer", { question_id: delivery.json.data.question_id });
    check(answer.status === "answered" && !answer.answer?.acknowledged_at, "routine.process.get_answer", "routine: get_answer -> answered, not yet acknowledged");
    await okTool(token, "acknowledge_answer", { question_id: answer.id, revision: answer.revision });
    const after = await okTool(token, "get_answer", { question_id: answer.id });
    check(Boolean(after.answer?.acknowledged_at), "routine.step6", "acknowledged_at set (skill step 6 PASS condition)");
    // Skill step 7: the owner's message wakes the routine, which answers it.
    await guarded("routine.message", async () => {
      const text = "Setup check, please reply OK.";
      const mark = receiver.received.length;
      const sent = await ownerSendsMessage(who.connection_id, text);
      if (!sent) return skip("routine.message", NO_MESSAGE_HOOK);
      const wake = await waitFor(() => receiver.received.slice(mark).find((entry) => entry.json?.name === "message.created") ?? null);
      if (!check(Boolean(wake), "routine.message.delivery", wake ? "Roberto POSTed message.created to the routine URL" : "no message.created delivery within the wait")) return;
      check(wake.headers.authorization === `Bearer ${key}` && typeof wake.json.eventId === "string", "routine.message.bearer", "Authorization: Bearer <routine key>, one event with an eventId");
      const data = wake.json.data ?? {};
      check(["message_id", "thread_id", "text"].every((field) => typeof data[field] === "string" && data[field]) && data.text === text, "routine.message.body", "data has message_id, thread_id and the owner's text (what the routine instruction reads)");
      // The routine's message.created steps:
      const listed = await okTool(token, "check_messages", { limit: 100 });
      const message = listed.messages.find((entry) => entry.id === data.message_id);
      if (!check(Boolean(message), "routine.message.check_messages", "routine: check_messages lists the message whose id is data.message_id")) return;
      await agentAnswers(token, message, "routine.message");
      const history = await okTool(token, "check_messages", { include_replied: true, limit: 100 });
      check(history.messages.find((entry) => entry.id === message.id)?.status === "replied", "routine.step7", "status replied (skill step 7 PASS condition)");
    });
    const cleared = await okTool(token, "clear_callback_webhook", {});
    const whoAfter = await okTool(token, "whoami", {});
    check(cleared.removed === true && whoAfter.callback?.configured === false, "routine.clear", "clear_callback_webhook -> deliveries stop");
  } finally {
    await receiver.close();
  }
}

function runCli(cliCommand, args, env, input = "") {
  return new Promise((resolve) => {
    const child = spawn("sh", ["-c", `${cliCommand} ${args.map((arg) => `'${String(arg).replace(/'/g, `'\\''`)}'`).join(" ")}`], { env, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (code) => {
      let json = null;
      try {
        json = JSON.parse(stdout.trim().split("\n").filter(Boolean).at(-1) ?? "null");
      } catch {
        json = null;
      }
      resolve({ code, stdout, stderr, json });
    });
    child.stdin.end(input);
  });
}

async function cmdCli() {
  const cliCommand = opt("cli") ?? "roberto hub";
  const dir = mkdtempSync(join(tmpdir(), "roberto-hub-conformance-"));
  const env = { ...process.env, ROBERTO_HUB_CONFIG_DIR: dir, ROBERTO_HUB_URL: REST };
  delete env.ROBERTO_HUB_TOKEN;
  try {
    const help = await runCli(cliCommand, ["help"], env);
    if (!check(help.code === 0 && /setup --claim/.test(help.stdout), "cli.help", `${cliCommand} help -> exit ${help.code}`)) return;
    const reply = await owner("issue_setup_code", { mode: "cli_poll" }, "create a Meta Muse connection in Roberto and pass its one-time code with --setup-code.");
    const code = reply?.code ?? opt("setup-code");
    if (!code) return skip("cli.setup", "no setup code");
    const setup = await runCli(cliCommand, ["setup", "--claim", code], env);
    check(setup.code === 0 && setup.json?.ok === true && !SECRETISH.test(setup.stdout), "cli.setup", "setup --claim stores the credential (0600) and prints no secret");
    const stored = JSON.parse(readFileSync(join(dir, "hub.json"), "utf8"));
    check(Boolean(stored.token), "cli.setup.file", "credential file written");
    const reuse = await runCli(cliCommand, ["setup", "--claim", code], { ...env, ROBERTO_HUB_CONFIG_DIR: mkdtempSync(join(tmpdir(), "roberto-hub-reuse-")) });
    check(reuse.code === 4, "cli.setup.single-use", `reusing the code -> exit ${reuse.code} (expect 4)`);
    const doctor = await runCli(cliCommand, ["doctor"], env);
    check(doctor.code === 0 && doctor.json?.ok === true, "cli.doctor", "doctor -> exit 0, ok true");
    const noMessages = await runCli(cliCommand, ["messages"], env);
    check(noMessages.code === 3, "cli.messages.none", `messages with nothing open -> exit ${noMessages.code} (expect 3)`);
    check((await runCli(cliCommand, ["item", "put", "--id", `${RUN}-muse-task`, "--kind", "task", "--title", "Renew passport", "--status", "in_progress", "--next-step", "Book photo", "--due", "2030-11-01T17:00:00Z"], env)).code === 0, "cli.item", "item put");
    check((await runCli(cliCommand, ["checkpoint", "--item", `${RUN}-muse-task`, "--id", `${RUN}-muse-cp`, "--summary", "Form filled in"], env)).code === 0, "cli.checkpoint", "checkpoint");
    const ask = await runCli(cliCommand, ["ask", "--id", `${RUN}-muse-q`, "--approval", "--prompt", "Book the 9:05 flight for $412? (conformance)", "--action", "Charge $412 for flight 905", "--digest", "sha256:conformance", "--item", `${RUN}-muse-task`], env);
    check(ask.code === 0, "cli.ask", "ask --approval");
    const waiting = await runCli(cliCommand, ["answer", "--id", `${RUN}-muse-q`], env);
    check(waiting.code === 3, "cli.answer.pending", `answer before the user decides -> exit ${waiting.code} (expect 3)`);
    const first = await runCli(cliCommand, ["inbox"], env);
    check(first.code === 0 || first.code === 3, "cli.inbox.initial", `inbox -> exit ${first.code}`);
    const empty = await runCli(cliCommand, ["inbox"], env);
    check(empty.code === 3, "cli.inbox.nothing-new", `inbox with nothing new -> exit ${empty.code} (expect 3)`);
    const me = await http(`${REST}/v1/me`, { headers: { authorization: `Bearer ${stored.token}` } });
    await owner("answer_question", { connection_id: me.json?.connection_id, question_id: `${RUN}-muse-q`, revision: ask.json?.question?.revision ?? 1, approve: true }, `approve "Book the 9:05 flight" in Roberto.`);
    const pendingFile = join(dir, "pending.jsonl");
    const polled = await waitFor(async () => {
      const result = await runCli(cliCommand, ["inbox", "--exec", `cat >> '${pendingFile}'`], env);
      return result.code === 0 ? result : null;
    }, { interval: 3000 });
    check(Boolean(polled) && existsSync(pendingFile), "cli.inbox.exec", "inbox --exec delivers new events to the hook (exit 0)");
    const lines = existsSync(pendingFile) ? readFileSync(pendingFile, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [];
    const event = lines.find((entry) => entry.name === "answer.created" && entry.data?.question_id === `${RUN}-muse-q`);
    check(Boolean(event), "cli.event", "pending.jsonl has answer.created for the question");
    const answered = await runCli(cliCommand, ["answer", "--id", `${RUN}-muse-q`], env);
    check(answered.code === 0 && answered.json?.answer?.decision === "approved", "cli.answer", `answer -> exit ${answered.code}, decision ${answered.json?.answer?.decision}`);
    check((await runCli(cliCommand, ["ack", "--id", `${RUN}-muse-q`, "--revision", String(answered.json?.revision ?? 1)], env)).code === 0, "cli.ack", "ack");
    const hookFail = await runCli(cliCommand, ["inbox", "--exec", "exit 1"], env);
    check(hookFail.code === 3 || hookFail.code === 1, "cli.inbox.cursor", `inbox after processing -> exit ${hookFail.code} (3 = nothing new; cursor advanced only on success)`);
    const poller = await runCli(cliCommand, ["install-poller", "--print", "--exec", `cat >> '${pendingFile}'`], env);
    check(poller.code === 0 && /# roberto-hub-poller$/.test(poller.stdout.trim()) && /inbox --cursor-file/.test(poller.stdout), "cli.poller", "install-poller --print -> one crontab line with the marker");
    const handoff = await runCli(cliCommand, ["handoff", "--goal", "Draft the Lisbon itinerary (conformance; decline me)", "--key", `${RUN}-muse-job`, "--item", `${RUN}-muse-task`], env);
    check(handoff.code === 0 && handoff.json?.job?.status === "needs_user", "cli.handoff", `handoff -> ${handoff.json?.job?.status}`);
    const job = await runCli(cliCommand, ["job", "--id", handoff.json?.job?.id ?? "x"], env);
    check(job.code === 3, "cli.job", `job while waiting -> exit ${job.code} (expect 3)`);
    // The owner's message reaches Muse through the poller: messages → working → reply (cli-polling-fallback.md step 5).
    await guarded("cli.message", async () => {
      const text = `Muse conformance ${RUN}: what's due this week?`;
      const readPending = () => (existsSync(pendingFile) ? readFileSync(pendingFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
      const mark = readPending().length;
      const sent = await ownerSendsMessage(me.json?.connection_id, text);
      if (!sent) return skip("cli.message", NO_MESSAGE_HOOK);
      const woke = await waitFor(async () => {
        const result = await runCli(cliCommand, ["inbox", "--exec", `cat >> '${pendingFile}'`], env);
        if (result.code !== 0) return null;
        return readPending().slice(mark).find((entry) => entry.name === "message.created" && entry.data?.text === text) ?? null;
      }, { interval: 3000 });
      if (!check(Boolean(woke), "cli.message.event", woke ? "the poller's hook got a message.created line" : "no message.created line within the wait")) return;
      const listed = await runCli(cliCommand, ["messages"], env);
      const lines = listed.stdout.trim().split("\n").filter(Boolean).map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      });
      const message = lines.find((entry) => entry?.id === woke.data.message_id);
      check(listed.code === 0 && lines.every(Boolean) && message?.text === text, "cli.messages", `messages -> exit ${listed.code}, one JSON line per open message; the event's data.message_id is a line's id`);
      if (!message) return;
      const working = await runCli(cliCommand, ["working", "--id", message.id], env);
      check(working.code === 0 && working.json?.message?.status === "working", "cli.working", `working --id -> exit ${working.code}, status ${working.json?.message?.status}`);
      const progress = await runCli(cliCommand, ["reply", "--to", message.id, "--progress", "--text", "Checking your calendar (conformance)"], env);
      check(progress.code === 0 && progress.json?.message?.kind === "progress", "cli.reply.progress", `reply --progress -> exit ${progress.code}, kind ${progress.json?.message?.kind}`);
      const asked = await runCli(cliCommand, ["ask", "--id", `${RUN}-muse-seat`, "--prompt", "Window or aisle? (conformance)", "--option", "window=Window", "--option", "aisle=Aisle", "--thread", message.thread_id], env);
      check(asked.code === 0 && asked.json?.question?.thread_id === message.thread_id, "cli.ask.thread", `ask --thread -> exit ${asked.code}, question thread_id ${asked.json?.question?.thread_id === message.thread_id ? "matches" : asked.json?.question?.thread_id}`);
      await runCli(cliCommand, ["cancel", "--id", `${RUN}-muse-seat`], env);
      const replied = await runCli(cliCommand, ["reply", "--to", message.id, "--id", `reply-${message.id}`, "--text", "Nothing is due this week (conformance)."], env);
      check(replied.code === 0 && replied.json?.created === true && replied.json?.message?.reply_to === message.id, "cli.reply", `reply --to -> exit ${replied.code}, kind ${replied.json?.message?.kind}`);
      const again = await runCli(cliCommand, ["reply", "--to", message.id, "--id", `reply-${message.id}`, "--text", "Nothing is due this week (conformance)."], env);
      check(again.code === 0 && again.json?.created === false, "cli.reply.idempotent", "the same reply id again -> created false (not posted twice)");
      const none = await runCli(cliCommand, ["messages"], env);
      check(none.code === 3, "cli.messages.replied", `messages after the reply -> exit ${none.code} (expect 3)`);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function cmdCatalog() {
  const token = await credential();
  if (!token) return skip("catalog", "no credential");
  const list = await mcp(token, "tools/list", {});
  const tools = list.json?.result?.tools ?? [];
  const names = (entries) => entries.map((entry) => entry.name).join(", ");
  // The catalog's shape: scopes_any_of isn't served in full (securitySchemes names only the first scope), so a
  // known tool keeps its snapshot value and a new tool starts from the served one.
  const live = tools.map((entry) => ({
    name: entry.name,
    title: entry.title,
    description: entry.description,
    annotations: { readOnlyHint: entry.annotations?.readOnlyHint, destructiveHint: entry.annotations?.destructiveHint, idempotentHint: entry.annotations?.idempotentHint, openWorldHint: entry.annotations?.openWorldHint },
    scopes_any_of: CATALOG.tools.find((tool) => tool.name === entry.name)?.scopes_any_of ?? entry.securitySchemes?.[0]?.scopes ?? [],
    input: { required: entry.inputSchema?.required ?? [], properties: Object.keys(entry.inputSchema?.properties ?? {}) },
  }));
  check(names(live) === names(CATALOG.tools), "catalog.tools.names", `live tools/list serves the ${CATALOG.tools.length} catalog tools, in catalog order`, `live: ${names(live)}`);
  const drift = live.filter((entry) => JSON.stringify(entry) !== JSON.stringify(CATALOG.tools.find((tool) => tool.name === entry.name)));
  check(tools.length > 0 && drift.length === 0, "catalog.tools.match", "titles, descriptions, annotations and input fields equal shared/tool-catalog.json", `drift: ${drift.map((entry) => entry.name).join(", ") || "(no tools served)"}`);
  const scopeDrift = tools.filter((entry) => {
    const known = CATALOG.tools.find((tool) => tool.name === entry.name);
    return known && JSON.stringify(entry.securitySchemes?.[0]?.scopes ?? []) !== JSON.stringify(known.scopes_any_of.slice(0, 1));
  });
  check(scopeDrift.length === 0, "catalog.tools.scopes", "each tool's securitySchemes scope is the first of its catalog scopes_any_of", `differs for: ${names(scopeDrift)}`);
  const events = (await mcp(token, "events/list", {}, { modern: true })).json?.result?.events ?? [];
  const liveEvents = events.map((entry) => ({ name: entry.name, description: entry.description, delivery: entry.delivery, filter: Object.keys(entry.inputSchema?.properties ?? {}), payload_required: entry.payloadSchema?.required ?? [] }));
  check(JSON.stringify(liveEvents) === JSON.stringify(CATALOG.events), "catalog.events.match", `live events/list equals shared/tool-catalog.json (${CATALOG.events.length} events)`, `live: ${names(liveEvents) || "(none)"}; catalog: ${names(CATALOG.events)}`);
  const prm = await http(`${BASE}/.well-known/oauth-protected-resource/mcp`);
  const served = prm.json?.scopes_supported ?? [];
  check(JSON.stringify(served) === JSON.stringify(SCOPES), "catalog.scopes.match", `scopes_supported equals the catalog scopes (${SCOPES.join(" ")})`, `served: ${served.join(" ")}`);
  if (flag("write")) {
    const next = { ...CATALOG, tools: live, events: liveEvents.length ? liveEvents : CATALOG.events };
    writeFileSync(join(ROOT, "shared/tool-catalog.json"), `${JSON.stringify(next, null, 2)}\n`);
    pass("catalog.write", "shared/tool-catalog.json tools and events refreshed. Re-run the validators");
    if (JSON.stringify(served) !== JSON.stringify(SCOPES)) warn("catalog.write.scopes", "scopes aren't refreshed (their descriptions aren't served): edit them by hand");
    const fresh = live.filter((entry) => !CATALOG.tools.some((tool) => tool.name === entry.name));
    if (fresh.length) warn("catalog.write.new-tools", `new tools ${names(fresh)}: scopes_any_of holds only the served first scope; check it against the server`);
  }
}

// --------------------------------------------------------------------- main
const COMMANDS = { metadata: cmdMetadata, edge: cmdEdge, register: cmdRegister, session: () => cmdSession(), oauth: cmdOauth, events: cmdEvents, routine: cmdRoutine, cli: cmdCli, catalog: cmdCatalog };
if (command === "help" || (!COMMANDS[command] && command !== "all")) {
  process.stdout.write(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 60).filter((line, index, lines) => line.startsWith("//") && lines.slice(0, index).every((before) => before.startsWith("//"))).map((line) => line.replace(/^\/\/ ?/, "")).join("\n") + "\n");
  process.exit(command === "help" ? 0 : 2);
}
process.stdout.write(`conformance ${command} against ${BASE}${LOOPBACK ? " (local stand-in)" : ""}, run ${RUN}\n`);
const order = command === "all" ? ["metadata", "edge", "register", "session", "events", "routine", "cli"] : [command];
for (const name of order) {
  if (!flag("json")) process.stdout.write(`\n[${name}]\n`);
  try {
    await COMMANDS[name]();
  } catch (error) {
    if (!(error instanceof Stop)) fail(`${name}.error`, error instanceof Error ? error.message : String(error));
  }
}
if (flag("json")) for (const row of results) process.stdout.write(`${JSON.stringify(row)}\n`);
const counts = ["PASS", "WARN", "SKIP", "FAIL"].map((level) => `${results.filter((row) => row.level === level).length} ${level}`).join(", ");
process.stdout.write(`\n-- ${counts}\n`);
process.exitCode = failures > 0 ? 1 : 0;
