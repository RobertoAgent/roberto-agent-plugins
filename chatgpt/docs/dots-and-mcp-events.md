# Dots and MCP Events

## There is no separate Dots package

OpenAI dots use the plugins that are installed and enabled for the account: "Your dot can use supported plugins
installed and enabled for your account, with their connected accounts and existing permissions"
(https://learn.chatgpt.com/docs/dots, https://learn.chatgpt.com/docs/dots/computers-and-apps). ChatGPT and Codex
"share one universal plugin directory" (https://developers.openai.com/plugins/concepts/plugins). So this one
package, once published, is how Dots users get Roberto. Workspace admins decide which plugins dots may use through
Plugin controls (https://learn.chatgpt.com/docs/enterprise/dots-admin-guide).

Which ChatGPT accounts and regions have dots is set by OpenAI; see https://learn.chatgpt.com/docs/dots.

## How a dot gets Roberto events

Nothing in the ZIP declares events. ChatGPT finds them on the live server, as with tools:

1. **Discovery.** ChatGPT calls `server/discover` with protocol `2026-07-28`. Roberto advertises
   `capabilities: { "tools": {}, "events": {} }`. ChatGPT then calls `events/list` and gets four events:

   | Event | Fires when | Filter (`arguments`) | `data` |
   |---|---|---|---|
   | `answer.created` | The user answers one of this connection's questions | `question_id` (optional) | `question_id`, `kind`, `revision`, `status`, `work_item_id`, `answer` |
   | `question.updated` | The user dismisses a question, or it expires | `question_id` (optional) | `question_id`, `status`, `reason`, `revision` |
   | `job.updated` | A handed-off job changes status | `job_id` (optional) | `job_id`, `status`, `status_reason`, `summary`, `result`, `revision` |
   | `message.created` | The user sends this connection a message from a Roberto room | `thread_id` (optional) | `message_id`, `thread_id`, `thread_ref`, `text`, `created_at` |

   The events appear on the plugin page in the portal after **Scan**.

2. **Subscribe.** In a dot or Work chat, the user asks for monitoring in plain words, for example *"When I answer
   one of your questions in Roberto, read my answer and continue the task"* or *"Answer the messages I send you from
   Roberto."* ChatGPT calls `events/subscribe` with
   `name`, `arguments`, `delivery: { mode: "webhook", url, secret: "whsec_..." }` and `cursor`. The onboarding skill
   (`skills/roberto-setup`) tells ChatGPT which events to subscribe to and what to do when each arrives.

3. **Callback verification.** Before activating, Roberto POSTs a signed `{"type":"verification","challenge":...}`
   to the callback. If it doesn't get back a matching `challenge`, the subscribe call fails with JSON-RPC
   `-32015` (`CallbackEndpointError`).

4. **Delivery.** Each event is one POST with the envelope `{eventId, name, timestamp, data, cursor}` and the headers
   `webhook-id` (= `eventId`), `webhook-timestamp`, `webhook-signature` (Standard Webhooks HMAC-SHA256 with the
   subscription secret) and `X-MCP-Subscription-Id`. Bodies are at most 256 KiB, sent over HTTPS only, with no
   redirects, and never to private addresses. Failures are retried with exponential backoff and the same
   `eventId`. A `410` ends the subscription; a `413` is final.

5. **Act.** The dot wakes, reads the current state with `get_answer` or `get_job` (the event is a signal, not the
   source of truth), continues, and calls `acknowledge_answer`. For `message.created`, the loop is:

   1. `check_messages` lists the user's open messages to this connection, oldest first. The message whose `id`
      equals `data.message_id` is the one to handle. If it isn't listed, it was already answered or timed out.
   2. `acknowledge_message` with `message_id` = that id, right away. Roberto shows the user "working".
   3. The dot does what the message asks, under its normal rules. Optional updates: `post_message` with
      `reply_to` = the id and `kind` `progress`.
   4. `post_message` with `reply_to` = the id, the answer as `text`, and a stable `id` (for example
      `reply-<message id>`). The reply appears in the same Roberto room under ChatGPT's name, and the message
      moves to `replied`.

   A message not picked up within 20 minutes, or not replied to within 120 minutes, is marked failed and the user
   sees that in Roberto.

6. **Stop.** `events/unsubscribe` (same `name`, `arguments` and `url`) stops delivery. Disconnecting the plugin in
   Roberto revokes the token and removes every subscription in the same transaction.

Where events work, per https://developers.openai.com/plugins/build/mcp-events: "Work chats on ChatGPT web, in Work
chats in the desktop app with **Cloud** selected, and with dots". Polling, streaming, `gap` and `terminated` aren't
supported by ChatGPT. Outside those surfaces, ChatGPT uses `check_inbox` and `check_messages` when the user asks.

## Testing checklist (from the OpenAI MCP Events guide)

1. `server/discover` and `events/list` return the four definitions. *Covered by `test-mode/conformance`.*
2. The events appear on the plugin page; rescan after server changes.
3. Ask ChatGPT to subscribe in a Work chat or dot.
4. `events/subscribe` arrives with the right `name` and `arguments`.
5. Callback verification succeeds and the subscription is stored.
6. A matching event gets a 2xx.
7. ChatGPT receives the data and acts.
8. A non-matching event (a different `question_id` filter) isn't delivered.
9. Stopping monitoring calls `events/unsubscribe`, and delivery stops.
10. A message sent to ChatGPT from a Roberto room arrives as `message.created`; the dot calls `check_messages`,
    `acknowledge_message` and `post_message`, and the reply shows in the same room.

Also test duplicate subscriptions, restarts, disconnection, revoked access, invalid signatures, duplicate deliveries
and bursts.
