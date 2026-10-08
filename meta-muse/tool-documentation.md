# Roberto MCP connector: tool documentation

Endpoint: `https://api.robertoagent.com/mcp`. The Streamable HTTP transport answers each POST with one JSON-RPC
message as JSON. There is no session and no server-sent stream; every request is authenticated. Protocol versions:
`2026-07-28` (`server/discover`, per-request `_meta`, MCP Events) and the `initialize` handshake for `2025-11-25`,
`2025-06-18`, `2025-03-26` and `2024-11-05`. The same operations are available as REST under
`https://api.robertoagent.com/api/agent-hub/v1/` (used by the CLI fallback in `cli-polling-fallback.md`).

This covers guidelines §5.4 ("setup instructions, inputs and outputs, read/write classifications, sensitive
designations, permissions, side effects, status handling, errors, and rate limits") and §5.6 (Read / Write /
Sensitive write per tool until the portal supports annotations). The machine-readable copy is
`tool-classification.json`.

## Setup

1. The user connects Roberto in Muse (Settings → Connectors → Roberto). Muse runs OAuth 2.1 with PKCE against
   `https://api.robertoagent.com`. The user signs in to Roberto and approves on the consent screen, which lists the
   requested permissions. Alternatively, the user creates a connection in Roberto (Account → Integrations →
   Connect → Other MCP agent). Roberto shows a scoped credential once (prefix `rbh_`), which Muse keeps in its
   Secure Credentials Store and sends as `Authorization: Bearer <credential>`. Disconnect revokes it immediately.
2. Muse calls `whoami` to confirm the connection and the granted scopes.
3. There is no push into Muse: no documented inbound path exists for third-party connectors. Muse picks up answers
   and the user's messages by calling `check_inbox` (cursor-based, cheap) on its own schedule, or by `get_answer`
   for a specific question and `check_messages` for open messages. The optional shell poller in
   `cli-polling-fallback.md` checks about once a minute and wakes Muse only when something is new.

## Permissions (OAuth scopes)

| Scope | Grants | Tools |
|---|---|---|
| `hub:read` | Read what this connection created, its answers, inbox and jobs; manage its own wake-up webhook | `list_work_items`, `get_answer`, `check_inbox`, `get_job`, `set_callback_webhook`, `clear_callback_webhook` |
| `hub:write` | Create and update this connection's tasks, goals, projects, state and checkpoints | `upsert_work_item`, `post_checkpoint`, `push_snapshot`, `list_work_items` |
| `hub:ask` | Ask the user questions and request approvals | `create_question`, `get_answer`, `acknowledge_answer`, `cancel_question` |
| `hub:handoff` | Hand goals to the user's Roberto (each waits for the user's approval) | `handoff_goal`, `get_job`, `cancel_job` |
| `hub:chat` | Receive the user's messages addressed to this connection and reply to them (Roberto shows it as "Talk with you in rooms") | `check_messages`, `post_message`, `acknowledge_message` |

`whoami` needs no scope. A tool listed under several scopes needs any one of them.

**Read Only option (§3.1).** Request only `hub:read`. A `hub:read` connection can't read or answer the user's
messages (`check_messages` needs `hub:chat`). Caveat: two tools that `hub:read` allows change delivery
configuration, not content: `set_callback_webhook` and `clear_callback_webhook`. Muse has no use for them.

## Classification summary

| Tool | Class | Scopes (any) | Side effects |
|---|---|---|---|
| `whoami` | Read | none | None |
| `list_work_items` | Read | read, write | None |
| `get_answer` | Read | read, ask | None |
| `check_inbox` | Read | read | Read receipt only: a new message it returns moves to delivered |
| `get_job` | Read | read, handoff | None |
| `check_messages` | Read | chat | Read receipt only: a newly read message moves to delivered |
| `upsert_work_item` | Write | write | Creates or updates one record owned by this connection |
| `post_checkpoint` | Write | write | Appends one progress note |
| `push_snapshot` | Write | write | Upserts listed items; stores shared identity, memory summary and app names |
| `create_question` | Write | ask | Stores a question and notifies the user in Roberto |
| `acknowledge_answer` | Write | ask | Marks an answer handled |
| `cancel_question` | **Sensitive write** | ask | Withdraws a pending question (final) |
| `handoff_goal` | Write | handoff | Creates a job that waits for the user's approval in Roberto |
| `cancel_job` | **Sensitive write** | handoff | Cancels a handed-off job (final) |
| `post_message` | Write | chat | Adds a reply or progress update to the user's conversation in Roberto |
| `acknowledge_message` | Write | chat | Marks the user's message as being worked on |
| `set_callback_webhook` | **Sensitive write** | read | Sends future events to an external HTTPS URL |
| `clear_callback_webhook` | **Sensitive write** | read | Stops event deliveries |

Rule (from the MCP annotations the server serves): `readOnlyHint=true` gives Read; `destructiveHint=true` or
`openWorldHint=true` gives Sensitive write; everything else is Write. No tool combines a hidden send, share,
publish or payment with a read (§3.2). `check_messages` and `check_inbox` record only a read receipt the user sees;
they create and send nothing. `create_question` and `post_message` reach only the account owner, inside Roberto. `handoff_goal`
starts nothing until the user approves it in Roberto.

## Tools

Field names on the wire are snake_case. Ids you choose match `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`. Every result is
returned as `structuredContent` and as JSON text. Over MCP, single-object reads (`get_answer`, `get_job`,
`cancel_question`, `acknowledge_answer` and `cancel_job`) return the object itself; REST wraps it
(`{"question": ...}`, `{"job": ...}`). The message tools return the same wrapped shapes over MCP and REST
(`{"messages": [...]}`, `{"message": ...}`).

### `whoami` (Read)

- **Input:** none.
- **Output:** `connection_id`, `provider`, `display_name`, `mode`, `scopes[]`, `owner_name`, `contract_version`,
  `callback: {configured, url_host}`.
- **Use:** first call after connecting; health check.

### `upsert_work_item` (Write)

- **Input:** `kind` (task|goal|project|state, required), `title` (≤200, required), `id` (stable; resending updates),
  `status` (≤40), `summary`, `blocker`, `next_step` (≤4000 each), `due_at` (ISO 8601), `parent_id`, `data` (JSON
  ≤16 KB), `expected_revision`.
- **Output:** `item` (all fields plus `revision`, `created_at`, `updated_at`), `changed`.
- **Status handling:** `stale_revision` (409) when `expected_revision` doesn't match. Re-read with
  `list_work_items` and retry.

### `list_work_items` (Read)

- **Input:** `kind`, `after` (last id received), `limit` (1–100).
- **Output:** `items[]`, `next_after` (pass as `after` for the next page; `null` at the end).

### `post_checkpoint` (Write)

- **Input:** `summary` (required), `id` (makes retries safe), `work_item_id`, `status`, `data`.
- **Output:** `checkpoint`, `created`.

### `push_snapshot` (Write)

- **Input:** `identity` (object), `tasks[]`, `goals[]`, `projects[]` (≤200 each; same fields as work items, `id`
  and `title` required), `memory_summary` (≤8000, only what the user chose to share), `connected_apps[]` (≤50
  names).
- **Output:** `upserted`, `unchanged`, `state`.
- **Note:** items missing from a snapshot are kept, not deleted.

### `create_question` (Write)

- **Input:** `prompt` (≤1000, required), `id` (stable), `kind` (question|approval), `details` (≤8000), `options[]`
  (≤8, `{id, label≤120}`), `allow_free_text`, `work_item_id`, `thread_id` (the `thread_id` of the user's message
  you're handling, so the question shows up in that conversation), `affected_action` (≤500), `action_digest`
  (≤128), `urgency` (low|normal|high), `expires_at` (≤30 days).
- **Output:** `question` (`status: pending`, `revision`), `created`, `revised`.
- **Side effects:** the user gets a room card and a mobile push in Roberto. Resending the same id with the same
  content is a no-op. Changed content on a pending question creates a new revision. On an answered or closed
  question it returns `conflict` (409): ask again with a new id.
- **Limits:** 100 open questions per connection; 60 questions per hour.

### `get_answer` (Read)

- **Input:** `question_id`.
- **Output:** the question: `id`, `status` (pending|answered|cancelled|expired), `revision`, and when answered `answer`:
  `choice`, `choice_label`, `text`, `decision` (approved|denied for approvals), `question_revision`,
  `action_digest`, `author {kind: owner, name, verified: true, surface}`, `answered_at`, `acknowledged_at`.
- **Status handling:** act on an approval only if `decision` is `approved`, `question_revision` equals the
  revision you asked, and `action_digest` matches the action.

### `acknowledge_answer` (Write)

- **Input:** `question_id`, `revision`.
- **Output:** the question, with `answer.acknowledged_at` set. Idempotent.

### `cancel_question` (Sensitive write)

- **Input:** `question_id`.
- **Output:** the question, with `status: cancelled`. A no-op if it's already answered or closed.

### `check_inbox` (Read)

- **Input:** `cursor` (from the previous call; omit the first time), `limit` (1–100).
- **Output:** `events[]` (`eventId`, `name` = answer.created|question.updated|job.updated|message.created,
  `timestamp`, `data`, `cursor`), `cursor`, `has_more`. A `message.created` event's `data` is `message_id`,
  `thread_id`, `thread_ref`, `text` and `created_at`.
- **Status handling:** store the returned `cursor` and pass it next time. Events can repeat, so handle each
  `eventId` once. Events are kept for 30 days.

### `handoff_goal` (Write)

- **Input:** `goal` (≤4000, required), `idempotency_key`, `context` (≤8000), `success_criteria`, `work_item_id`.
- **Output:** `job` (`status: needs_user`, `status_reason: awaiting_owner_approval`), `created`.
- **Lifecycle:** `needs_user` → the user approves → `running` → `done`, `blocked` or `needs_user`, or `declined`,
  `cancelled` or `failed`. Only Roberto's report summary and result come back.
- **Limits:** 20 active jobs per connection; 20 handoffs per hour.

### `get_job` (Read)

- **Input:** `job_id`.
- **Output:** the job: `id`, `goal`, `status`, `status_reason`, `summary`, `result`, `revision`, `completed_at`.

### `cancel_job` (Sensitive write)

- **Input:** `job_id`.
- **Output:** the job, with `status: cancelled`. Final.

### `check_messages` (Read)

- **Input:** `thread_id` (only this thread, optional), `include_replied` (also return messages already replied
  to), `limit` (1–100, default 20).
- **Output:** `messages[]`, oldest first. Each has `id` (the message id: pass it as `message_id` to
  `acknowledge_message` and as `reply_to` to `post_message`), `thread_id`, `thread_ref`, `direction` (`to_agent`),
  `kind`, `text` (≤8000), `reply_to`, `status` (queued|delivered|working|replied|failed), `status_reason`,
  `created_at`, `delivered_at`, `working_at`, `replied_at`.
- **Status handling:** without `include_replied`, only open messages (queued, delivered, working) are listed.
  Reading a message for the first time moves it from `queued` to `delivered` (a read receipt the user sees). A
  message that isn't picked up within 20 minutes becomes `failed` with `status_reason` `not_picked_up`; one that
  isn't replied to within 120 minutes of being sent becomes `failed` with `no_reply`. Roberto shows both to the user.
- **Use:** when a `message.created` event arrives (in `check_inbox` or the poller), or on Muse's own schedule.

### `post_message` (Write)

- **Input:** `text` (≤8000, required), `reply_to` (the `id` of the user's message you're answering), `thread_id`
  (where to post when not replying; default: your most recent thread), `kind` (reply|progress; progress is an update
  before the final reply), `id` (stable; makes retries safe).
- **Output:** `message` (`direction: from_agent`, `kind` reply|progress|message, `status: posted`, `reply_to`),
  `thread` (`id`, `ref`, `title`, `created_at`, `updated_at`), `created` (`false` when the same `id` was already
  posted).
- **Side effects:** the text appears in the user's conversation with Muse in Roberto, under the connection's name.
  A reply marks the user's message `replied`; progress marks it `working`. Replies and new messages (not progress
  updates) notify the user in Roberto, including a mobile push. The only recipient is the account owner. Ask for
  decisions with `create_question` instead.
- **Status handling:** `not_found` (404) when `reply_to` or `thread_id` isn't a message or thread of this
  connection.

### `acknowledge_message` (Write)

- **Input:** `message_id` (the `id` from `check_messages`, required).
- **Output:** `message`, with `status: working` (unchanged if it was already working, replied or failed).
  Idempotent.
- **Use:** right after Muse starts on a message, so the user sees it's being handled.

### `set_callback_webhook` (Sensitive write)

- **Input:** `url` (public https, ports 443/8443), `auth_header_name`, `auth_header_value`.
- **Output:** `url`, `auth_header_name`, `signing_secret` (shown once).
- **Side effects:** replaces any previous destination. Events (answers, job updates and the user's messages) are
  POSTed with Standard Webhooks signatures. Muse has no inbound webhook, so Muse doesn't need this tool.

### `clear_callback_webhook` (Sensitive write)

- **Input:** none. **Output:** `removed`.

## Errors

A failed tool call returns `isError: true` with `structuredContent: {"error": {"code", "message", "details?"}}`.
REST returns the same body with the HTTP status.

| Code | HTTP | Meaning | What Muse should do |
|---|---|---|---|
| `invalid_request` | 400 | A field is missing, too long or malformed (`details.field`) | Fix the input |
| `unauthorized` | 401 | Token missing, expired or revoked | Refresh or reconnect; stop if the user disconnected |
| `insufficient_scope` | 403 | The connection lacks the needed scope (`details.required`) | Ask the user to grant it in Roberto |
| `forbidden` | 403 | Agent connections aren't available on this Roberto account | Tell the user; stop |
| `not_found` | 404 | Unknown id for this connection | Check the id |
| `conflict` | 409 | The question is already answered or closed | Ask with a new id |
| `stale_revision` | 409 | `expected_revision` mismatch | Re-read and retry |
| `limit_exceeded` | 409 | A per-connection limit was reached | Close old items first |
| `payload_too_large` | 413 | Request over 256 KiB | Send less |
| `rate_limited` | 429 | Too many calls (`details.retry_after`) | Wait `retry_after` seconds |
| `unavailable` | 503 | Integrations are paused or starting | Retry later |
| `internal` | 500 | Unexpected error (no details exposed) | Retry later |

## Rate limits

Per credential: 120 reads per minute and 60 writes per minute (`check_messages` counts as a read, `post_message`
and `acknowledge_message` as writes). Per connection: 60 questions per hour and 20 handoffs per hour. Per IP: 30 authorizations and 60 token calls per minute, and 20 client registrations per hour.

## Security notes

- Tokens are random 256-bit values, stored only as SHA-256 hashes and shown once. Disconnecting revokes every
  credential in the same transaction.
- Every agent request runs under row-level security limited to the calling connection's rows. A connection can
  never read another connection's or another user's data, the user's other Roberto room messages, files or
  credentials. It sees only the messages the user addressed to it.
- Message text, in both directions, is encrypted at rest (AES-256-GCM), including in the inbox events that carry it.
- Text from Muse is stored and shown to the user as data labelled with its source. It's never run as an
  instruction. Handoff goals reach Roberto only after the user approves them.
- No request bodies, tokens or headers are logged.
