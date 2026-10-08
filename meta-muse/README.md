# Meta Muse connector

Meta's **Muse Connector Platform** (https://muse.ai/platform) lists connectors that "are discoverable by the Muse
agent and in **Settings > Connectors**" (https://muse.ai/platform/docs). Muse connectors have no manifest: a
connector is a hosted endpoint plus its documentation. Roberto's connector is the same hosted MCP server the other
packages use, and this folder holds its documentation and assets:

| File | Contents |
|---|---|
| [`tool-documentation.md`](tool-documentation.md) | Setup, scopes, the Read Only option, per-tool inputs, outputs, side effects, status handling, errors and rate limits, with a Read / Write / Sensitive write class per tool (guidelines §3.1, §3.2, §5.4, §5.6) |
| [`tool-classification.json`](tool-classification.json) | The same classes, machine-readable, derived from the MCP annotations the server serves |
| [`cli-polling-fallback.md`](cli-polling-fallback.md) | Connecting from Muse's own shell instead: Roberto CLI, one-time setup code, a poller, event handling and replying to the user's messages |
| `assets/icon-512.png`, `assets/icon.svg` | 512×512 icon (PNG and SVG) |
| [`validate.mjs`](validate.mjs) | Checks the icon, the classification against `shared/tool-catalog.json`, the tool documentation and the CLI fallback |

```sh
node meta-muse/validate.mjs
```

How a Muse connection works: Muse connects to `https://api.robertoagent.com/mcp` with OAuth (or a scoped Roberto
credential sent as a bearer token), records work and questions, polls `check_inbox` for the user's answers and
messages, and replies to messages with `post_message`. No inbound push path is documented for third-party
connectors, so Muse polls. To try it, see [`test-mode/meta-muse.md`](../test-mode/meta-muse.md).
