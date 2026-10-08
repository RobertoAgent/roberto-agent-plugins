# Test mode: try each package before it's listed

Each directory has a developer or test mode for running a package before it's listed. These files give the exact
steps and the PASS output for each step:

| File | Platform | Test mode |
|---|---|---|
| `chatgpt.md` | ChatGPT (plugins, dots) | **Plugins → + → Add custom MCP server**, or the full packaged plugin through a local marketplace in the ChatGPT desktop app |
| `cursor-grok-bot.md` | Cursor and Grok Bot | `~/.cursor/plugins/local/roberto` in Cursor; a **team marketplace** import for Grok Bot |
| `meta-muse.md` | Meta Muse | A custom connector built by Muse itself (CLI and polling), or the directory connector |

## Before any vendor test: run the probes

`conformance/conformance.mjs` acts as each platform would. It reads the packaged `mcp.json` and does the same
discovery, OAuth, MCP, events, routine and CLI calls the platform makes, so a broken config shows up before you
try it in the platform. It has no dependencies (Node 20+).

```sh
# read-only, no account needed
node test-mode/conformance/conformance.mjs metadata
node test-mode/conformance/conformance.mjs edge

# registers OAuth clients with the ChatGPT and Cursor redirect URIs; checks PKCE and iss on errors
node test-mode/conformance/conformance.mjs register

# full OAuth in your browser (loopback redirect), then every review test-case tool call
node test-mode/conformance/conformance.mjs oauth

# with an integration credential from Roberto (Account → Integrations → Connect → Other MCP agent)
ROBERTO_HUB_TOKEN=... node test-mode/conformance/conformance.mjs session

# Grok Bot routine and ChatGPT MCP Events need a public https receiver that forwards to --listen
ROBERTO_HUB_TOKEN=... node test-mode/conformance/conformance.mjs routine --listen 127.0.0.1:9000 --public-url https://<tunnel>/
ROBERTO_HUB_TOKEN=... node test-mode/conformance/conformance.mjs events  --listen 127.0.0.1:9000 --public-url https://<tunnel>/

# Muse fallback: the CLI flow (needs @robertoagent/cli with `roberto hub`)
node test-mode/conformance/conformance.mjs cli --setup-code <one-time code>
```

Steps that need the person who owns the Roberto account (approve the consent screen, answer a question, send the
agent a message from a Roberto room) are printed, and the probe waits up to `--wait` seconds. For an unattended run
against a local server, `--owner-hook CMD` performs them instead. The hook gets one JSON request on stdin,
`{"action": ...}`, and prints a JSON reply:

| Action | Request fields | Reply |
|---|---|---|
| `issue_credential` | `mode` | `{"token": "..."}` |
| `issue_setup_code` | `mode` | `{"code": "..."}` |
| `approve_oauth` | `authorize_url`, `redirect_uri` | `{"callback_url": "<redirect with code, state, iss>"}` |
| `answer_question` | `connection_id`, `question_id`, `revision`, `choice` or `approve` | `{"ok": true}` |
| `send_owner_message` (optional) | `connection_id`, `text`: send it to that agent as the owner would from a Roberto room | `{"message_id": "..."}`, or `{"unsupported": true}` to skip the message checks |

`--base http://127.0.0.1:PORT` points every check at a local server. The MCP path still comes from the packaged
`mcp.json`.

## Expected PASS (summary)

| Command | PASS means |
|---|---|
| `metadata` | 401 with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`; resource = `https://api.robertoagent.com/mcp`; issuer = `https://api.robertoagent.com`; `scopes_supported` lists the five catalog scopes; S256, CIMD, `iss` support, DCR, `none` token auth; plain-text domain token; three playbooks served as `text/markdown` |
| `edge` | Connector user agents (python-httpx, Go, node, curl) reach the app (401), not an edge 403 |
| `register` | DCR accepts the ChatGPT redirect and both Cursor redirects; PKCE `plain` is refused with `error=invalid_request` and `iss` |
| `oauth` | Code flow with `state` and exact `iss`; token bound to the MCP resource; refresh rotates; another resource refused; replaying the code revokes the issued tokens. With `--scope hub:read`: writes, questions and `check_messages` are refused with `insufficient_scope` |
| `session` | Both handshakes; 18 tools with explicit annotations equal to `shared/tool-catalog.json`; four events; the five positive review cases' tool calls succeed; `check_messages` works read-only; with `send_owner_message`, the owner's message is listed (`delivered`), `acknowledge_message` → `working`, a progress post, `post_message` with `reply_to` → `replied`, a retried reply id isn't posted twice, and `create_question` keeps its `thread_id`; errors carry codes; no secrets or debug ids in outputs |
| `events` | Subscribe; signed verification challenge; one signed delivery with `webhook-id` = `eventId` and `X-MCP-Subscription-Id`; a filtered-out event isn't delivered; unsubscribe. Then a `message.created` subscription: the owner's message is delivered signed with `message_id`, `thread_id` and `text`, and the dot's loop (`check_messages`, `acknowledge_message`, `post_message`) marks it replied |
| `routine` | Routine URL + key registered; delivery carries `Authorization: Bearer <key>` and the event body; the skill's step 6 PASS condition (`acknowledged_at`) holds; the owner's message reaches the routine as `message.created` and the skill's step 7 PASS condition (`replied`) holds |
| `cli` | Setup code is single-use; `doctor`, `item`, `checkpoint`, `ask`, `answer` (3, then 0), `inbox --exec`, `ack`, `install-poller --print`, `handoff`, `job` exit codes as documented; `messages` exits 3 with nothing open; with `send_owner_message`, the poller gets `message.created`, then `messages` (0), `working`, `reply --progress`, `ask --thread`, `reply --to` and `messages` (3 again) |
| `catalog` | Live `tools/list`, `events/list` and `scopes_supported` equal `shared/tool-catalog.json` (`--write` refreshes tools and events) |
