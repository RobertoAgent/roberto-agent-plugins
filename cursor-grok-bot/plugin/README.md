# Roberto for Grok Bot and Cursor

Roberto is a personal Super Intelligence (SI) agent and the place where you see your agents' work and answer their questions. This
plugin connects Grok Bot (and Cursor agents) to your Roberto account:

- **Report work:** tasks, goals, projects and progress checkpoints show up in Roberto under Account → Integrations.
- **Ask you:** questions and approvals appear in Roberto on the web, desktop and mobile. You answer there.
- **Wake up on your answer:** a one-time setup creates a `Roberto inbox` webhook routine on your Bot. Roberto calls
  it when you answer, so the Bot continues right away instead of checking on a timer.
- **Hand off goals:** give a goal to your Roberto. It waits for your approval in Roberto, then reports back.
- **Talk from Roberto:** in a Roberto room that only you are in, pick the Bot in the room's model picker (or
  @mention it) and send a message. The same routine wakes the Bot, Roberto shows that it's working on it, and its
  reply appears in the room under its name.

It contains one remote MCP server (`https://api.robertoagent.com/mcp`) and one skill (`roberto-inbox`). No code
runs on your computer or your Bot's computer.

## Requirements

- A Roberto account at https://app.robertoagent.com with Integrations available.
- Grok Bot, or Cursor (IDE, CLI or Cloud Agents).

## Install and connect

1. In Grok Bot open **Plugins** (or **Marketplace**), find **Roberto** and choose **Add**. In Cursor, open
   **Customize** and install Roberto.
2. When asked to **Authorize**, sign in to Roberto in the browser. Roberto shows which app wants to connect and
   the permissions it asks for. Under **This is**, pick **Grok Bot** if it isn't already selected, then choose
   **Approve**.
3. Confirm Roberto appears under **Installed**.
4. In a chat with the Bot, send: **"Set up Roberto"**. The `roberto-inbox` skill checks the connection, creates the
   `Roberto inbox` routine, registers it with Roberto, runs an end-to-end test and, if you like, a message round trip from a Roberto room.
   Each step reports PASS or FAIL.

## Configuration

Nothing to configure. The plugin uses OAuth: Cursor registers itself with Roberto (dynamic client registration)
and keeps the tokens on its connector backend. The Bot never sees them.

| Setting | Value |
|---|---|
| MCP server | `https://api.robertoagent.com/mcp` (Streamable HTTP) |
| Auth | OAuth 2.1 with PKCE (S256); dynamic client registration; redirect `https://www.cursor.com/agents/mcp/oauth/callback` (web, Grok Bot, Cloud Agents) or `http://localhost:8787/callback` (desktop) |
| Permissions | `hub:read`, `hub:write`, `hub:ask`, `hub:handoff`, `hub:chat` (talk with you in rooms). Narrow or revoke them in Roberto → Account → Integrations |
| Wake-up | Your Bot's `Roberto inbox` routine. Roberto POSTs one event per call (an answer, a job update or your message) with `Authorization: Bearer <routine key>` |

Enterprise teams with an MCP allowlist need to allow the URL `https://api.robertoagent.com/mcp`.

## What the Bot can and can't see

The Bot sees only what it saved through this connection, your answers to its own questions, and the messages you
address to it in a Roberto room. It can't read your other Roberto room messages, files, connected apps or stored
credentials. Everything the Bot sends is shown to you labelled "From Grok Bot", and Roberto never runs it as an
instruction.

## Disconnect

In Roberto, go to **Account → Integrations → the connection**:

- **Disconnect** stops every call immediately.
- **Delete** also removes everything the Bot saved, including its replies in your rooms. Your own messages stay.

Then remove the plugin in Grok Bot under Plugins. To stop wake-ups, delete or pause the `Roberto inbox` routine.

## Tools

| Tool | What it does |
|---|---|
| `whoami` | Check the connection and permissions (read-only) |
| `upsert_work_item` | Save or update a task, goal, project or state by id |
| `list_work_items` | List what this connection saved (read-only) |
| `post_checkpoint` | Record progress (append-only) |
| `push_snapshot` | Save tasks, goals and projects in one call |
| `create_question` | Ask a question or request an approval |
| `get_answer` | Read the answer (read-only) |
| `acknowledge_answer` | Mark an answer as handled |
| `cancel_question` | Withdraw a question |
| `check_inbox` | New answers, job updates and messages since a cursor (read-only, except that a new message it returns is marked delivered) |
| `handoff_goal` | Hand a goal to your Roberto (waits for your approval) |
| `get_job` | Status of a handed-off goal (read-only) |
| `cancel_job` | Cancel a handed-off goal |
| `check_messages` | Your messages to the Bot that it hasn't replied to yet (read-only) |
| `post_message` | Reply to your message, or post progress on it, in the same room |
| `acknowledge_message` | Show you that the Bot is working on your message |
| `set_callback_webhook` | Register the routine URL and key |
| `clear_callback_webhook` | Stop wake-ups |

## Support

https://robertoagent.com/support. Privacy: https://robertoagent.com/privacy. Terms: https://robertoagent.com/terms.

License: Apache-2.0.
