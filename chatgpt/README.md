# ChatGPT plugin (ChatGPT, Codex and OpenAI dots)

One package for OpenAI's plugin directory, which ChatGPT and Codex share. Dots use the plugins installed on the
account, so there is no separate Dots package. Dots get Roberto events from this same plugin through MCP Events
([`docs/dots-and-mcp-events.md`](docs/dots-and-mcp-events.md)).

```
chatgpt/
├── plugin/                        ← the ZIP root (Agent Plugins layout)
│   ├── plugin.json                manifest + extensions.com.openai (interface, onboardingSkill, review test cases, publication)
│   ├── mcp.json                   exactly one remote server: https://api.robertoagent.com/mcp (streamable-http, OAuth)
│   ├── assets/logo.png            512×512
│   ├── assets/composer-icon.png   128×128
│   └── skills/roberto-setup/SKILL.md   onboarding skill: connection check, dot event subscriptions, message loop, rules
├── docs/dots-and-mcp-events.md    how dots discover, subscribe to and act on Roberto events
├── build.sh                       deterministic ZIP → dist/roberto-chatgpt-<version>.zip (+ .sha256)
└── validate.mjs                   checks the manifest, mcp.json, assets, skill, test cases and ZIP against the documented limits
```

The package has no `.app.json`, hooks, screenshots (the server returns no custom UI) or secrets. Tool metadata
(names, descriptions, schemas, annotations, `securitySchemes`) isn't packaged: ChatGPT reads it from the live
server. `shared/tool-catalog.json` mirrors it so the validator can check the skill and the test cases.

## Build and validate

```sh
./chatgpt/build.sh                                            # package ZIP + validation
DEMO_RECORDING_URL=https://... ./chatgpt/build.sh --final     # ZIP with review.demo_recording_url set
node chatgpt/validate.mjs [--final] [--zip PATH]
```

Building twice from the same sources gives the same SHA-256 (sorted entries, fixed timestamps and modes, no extra
fields). `--final` also requires the fields OpenAI needs for review (`review.demo_recording_url` and
`publication.release_notes`). Bump `version` in `plugin/plugin.json` for every new ZIP, and update
`publication.release_notes` to describe the change.

## Listing fields and limits

`validate.mjs` enforces the limits from OpenAI's plugin submission docs:

| Field | Value | Limit |
|---|---|---|
| `displayName` | Roberto | ≤30 |
| `shortDescription` | Tasks and approvals in Roberto | ≤30 (30) |
| `longDescription` | see `plugin.json` | ≤4000 (about 2,300) |
| `defaultPrompt` | 3 prompts | ≤3 × ≤128 |
| `category` | Productivity | dashboard list |
| URLs | website, support, privacy, terms on robertoagent.com | https, ≤1024, same publisher |
| `review.test_cases` | 5 positive, 3 negative | exactly 5 and 3; every `tools_triggered` name is a served tool |

An account that can't use agent connections gets a `forbidden` error, "Agent connections aren't available on this
Roberto account right now", and the onboarding skill tells the user exactly that.

To try the package in ChatGPT before it's listed, see [`test-mode/chatgpt.md`](../test-mode/chatgpt.md).
