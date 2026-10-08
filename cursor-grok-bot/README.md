# Cursor Marketplace plugin (Grok Bot)

Grok Bot is built and run by Cursor (Anysphere). "Grok Bot supports the same MCP servers, plugins, and skills as
Cursor" (https://x.ai/bot/guides/grok-bot-101), and "Connectors are installed as plugins from Marketplace"
(https://docs.x.ai/grok-bot/computer-and-apps.md). A team's Cursor admin controls which marketplace plugins Grok
Bot members can use (https://cursor.com/docs/grok-bot/teams.md). So the official route into Grok Bot is a **Cursor
Marketplace** listing. There is no separate xAI plugin program.

```
cursor-grok-bot/
├── plugin/                          ← the plugin root (what Cursor indexes; listed in /.cursor-plugin/marketplace.json)
│   ├── .cursor-plugin/plugin.json   Cursor Plugin manifest (name, description, version, author, logo, keywords)
│   ├── mcp.json                     the hosted MCP server, OAuth (no headers)
│   ├── skills/roberto-inbox/SKILL.md  deterministic setup + routine processing, PASS/FAIL checks
│   ├── assets/logo.svg, logo.png    logo, referenced by relative path
│   └── README.md                    install, usage and configuration
├── alternatives/header-auth/        the static-header variant (not indexed), see below
└── validate.mjs                     checks against the documented Cursor constraints
```

## Manifest format: why `.cursor-plugin/plugin.json`

Cursor loads two formats (https://cursor.com/docs/reference/plugins.md): an Agent Plugin (root `plugin.json` with
the `agent-plugins.org` schema) or a Cursor Plugin (`.cursor-plugin/plugin.json`). We use the **Cursor Plugin**
format because:

- `logo` is a Cursor Plugin field. The Agent Plugins schema has `additionalProperties: false` and no logo.
- `variables` (needed for the header-auth alternative) exist only in Cursor Plugins.
- The repository holds more than one directory, so the root `.cursor-plugin/marketplace.json` points Cursor at
  `cursor-grok-bot/plugin`. Resolution looks for `<source>/.cursor-plugin/plugin.json`.

## Auth: OAuth (shipped) vs. static header (alternative)

Both work against the same server. They differ in who holds the credential.

| | **OAuth (shipped in `plugin/mcp.json`)** | **Static header (`alternatives/header-auth/`)** |
|---|---|---|
| Config | `{"url": "https://api.robertoagent.com/mcp"}` | `"headers": {"Authorization": "Bearer ${ROBERTO_HUB_TOKEN}"}` plus a `variables` schema |
| User flow | **Add** → **Authorize** → Roberto sign-in → **Approve**. This is the documented Grok Bot plugin flow (https://cursor.com/help/grok-bot/connect-plugins.md) and Cursor's "Add to Cursor … authenticate with OAuth" (https://cursor.com/docs/mcp.md) | The user creates a Grok Bot connection in Roberto, copies the credential and pastes it in **Plugins → Configure** |
| Who holds the secret | Cursor's connector backend: "OAuth tokens are held on Cursor's connector backend, and the Bot invokes tools without receiving them" (https://cursor.com/docs/grok-bot/work.md) | Cursor's variable store. "Team admins set the actual values in the dashboard" (https://cursor.com/docs/reference/plugins.md#variables) |
| Per-user? | Yes. Each user authorizes their own Roberto | Only on personal installs. In a team marketplace an admin-set value would be **one shared credential for every member**, so don't use it there |
| Server support | Discovery from the 401 `WWW-Authenticate: resource_metadata=...`, RFC 8414 metadata, DCR at `/oauth/register`, PKCE S256, public clients (`token_endpoint_auth_method: none`), refresh rotation | `rbh_` credential, scoped and revocable in Roberto |
| Redirect URIs | `https://www.cursor.com/agents/mcp/oauth/callback` (web and agents, which is the one Grok Bot uses) and `http://localhost:8787/callback` (desktop). Both are accepted by DCR (https, or loopback http) | n/a |

**The plugin ships OAuth.** It's the flow Grok Bot documents for marketplace plugins, it's per-user, and no secret
is copied by hand. The header variant is for setups where OAuth registration fails, for example if a client sends a
`token_endpoint_auth_method` other than `none` (the server accepts only public clients). That shows up as
`invalid_client_metadata` in Cursor's MCP Logs; see [`test-mode/cursor-grok-bot.md`](../test-mode/cursor-grok-bot.md).
To use the variant, copy the two files from `alternatives/header-auth/` over `plugin/.cursor-plugin/plugin.json` and
`plugin/mcp.json`, keeping the version in sync.

## The routine skill

Grok Bot routine webhooks are user-configured, not plugin-declared. The routine's **Webhook** section shows
**POST to**, a **key** (sent as `Authorization: Bearer <key>`) and the full header, and "A response of 200 means
Grok Bot accepted the call and started a run" (https://cursor.com/help/grok-bot/routines.md). So the plugin ships
`skills/roberto-inbox/SKILL.md`. It has the Bot create one webhook routine with a fixed instruction, register the
routine's URL and key through `set_callback_webhook` (Roberto adds `Bearer `), and prove the round trip with a
setup question whose answer the routine must acknowledge, then (optionally) with a message the user sends from a
Roberto room that the routine must answer. Processing re-reads state with `get_answer`, `get_job` and
`check_messages`, which makes duplicate deliveries harmless.

The same routine handles the user's messages. On `message.created` it calls `check_messages`, marks the message as
being worked on with `acknowledge_message`, does the work, and replies with `post_message` (`reply_to` = the message
id), so the reply appears in the user's Roberto room under the Bot's name.

If the Bot can't read its own routine's URL and key, the skill asks the user to paste them into Roberto (never into
chat).

## Validate

```sh
node cursor-grok-bot/validate.mjs
```

It checks the manifest (name rule, version, author, logo path, keywords), every `${VAR}` in `mcp.json` declared in
`variables` (for both variants), the single remote server on the permanent origin, the skill frontmatter, that the
skill's tool and event names exist on the server, that the skill handles every server event (including the
`message.created` loop: `check_messages`, `acknowledge_message`, `post_message` with `reply_to`), that no literal
credential is present, the README (including a row for every server tool and every scope), the root
`marketplace.json`, relative paths only, no executables, and a permissive license (Publisher Terms §3.3).

## Releasing a change

Cursor indexes the plugin from this repository through `/.cursor-plugin/marketplace.json`. Bump `version` in both
`plugin/.cursor-plugin/plugin.json` and `alternatives/header-auth/plugin.json`, run the validator, and request a
re-index; Cursor reviews every update (Publisher Terms §2.1).
