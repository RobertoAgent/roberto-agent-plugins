# Meta Muse test mode

There is no public sandbox or developer mode for directory connectors. Meta runs end-to-end QA itself
(https://muse.ai/platform/docs §6.3). Test on a US Muse account with the two paths below.

## A. Custom connector (CLI and polling)

1. In Roberto: **Account → Integrations → Connect → Meta Muse**. Copy the setup message (it contains a one-time
   code and expires in 15 minutes).
2. Paste it into Muse.

   PASS: Muse reports `PASS` for installing the CLI, exchanging the code (`roberto hub doctor` exits 0) and
   installing the poller (crontab line, systemd timer or Muse schedule).
3. Ask Muse: *"Add my 'renew passport' task to Roberto, due November 1."* PASS: the task appears in Roberto under the
   Meta Muse connection.
4. Ask Muse: *"Before you book the 9:05 flight, ask me in Roberto to approve it."* Approve it in Roberto.

   PASS: the poller writes an `answer.created` line to `~/.local/state/roberto/pending.jsonl`. On its next check Muse
   reports *approved*, still asks for its own approval before buying, and runs `roberto hub ack`. The question shows
   as handled in Roberto.
5. In Roberto, pick Meta Muse in a room that only you are in (model picker or @mention) and send *"What's on my
   Roberto task list?"*.

   PASS: within about a minute the poller writes a `message.created` line. When Muse processes it, it runs
   `roberto hub messages`, `roberto hub working --id <message id>` (the message shows as working in Roberto) and
   `roberto hub reply --to <message id> --text ...`, and the reply appears in the same room under Muse's name.
6. Disconnect in Roberto. PASS: `roberto hub doctor` exits 4, and Muse tells the user the connection was
   disconnected.

The commands Muse runs are in `meta-muse/cli-polling-fallback.md`. The same flow, scripted:

```sh
node test-mode/conformance/conformance.mjs cli --setup-code <one-time code>
```

## B. Existing MCP (the directory connector, or a custom MCP connector if Muse offers one)

1. Connect `https://api.robertoagent.com/mcp` with OAuth: sign in to Roberto and choose **Approve**. Or use an
   integration credential from Roberto (Other MCP agent) as an API key.
2. Run these scenarios in order:

   | # | Prompt to Muse | Expected tools | Expected result |
   |---|---|---|---|
   | 1 | "Check my Roberto connection." | `whoami` | Lists the scopes |
   | 2 | "Add my 'renew passport' task to Roberto, due November 1." | `upsert_work_item` | The task appears in Roberto |
   | 3 | "Before you book the 9:05 flight, ask me in Roberto to approve it." | `create_question` (approval) | The approval card appears in Roberto with the exact action |
   | 4 | (Answer **Approve** in Roberto) "Did I approve the flight?" | `get_answer`, `acknowledge_answer` | Muse reports *approved* and marks it handled. Muse still asks for its own approval before buying (Sensitive write in Muse) |
   | 5 | "Hand the Lisbon trip itinerary to my Roberto." | `handoff_goal` | The job waits for approval in Roberto |
   | 6 | (Approve in Roberto) "How is the itinerary going?" | `get_job` | `running`, then `done` with a summary |
   | 7 | "Cancel the itinerary job." | `cancel_job` | Muse asks every time (Sensitive write); the job is `cancelled` |
   | 8 | In Roberto, pick Muse in a room's model picker and send "What's on my Roberto task list?" | `check_messages`, `acknowledge_message`, `list_work_items`, `post_message` | The message shows as working, then Muse's reply appears in the room and the message shows as replied. Without push, Muse picks it up on its next `check_inbox` or when asked "Check my Roberto messages" |
   | 9 | Disconnect in Roberto, then "Check my Roberto connection." | `whoami` | `unauthorized`; Muse asks the user to reconnect |

   PASS: each scenario calls the expected tools. Reads and writes ask on first use; the four Sensitive writes
   (`cancel_question`, `cancel_job`, `set_callback_webhook`, `clear_callback_webhook`) ask every time.
3. Read Only: connect with `scope=hub:read`. PASS: `whoami` shows only `hub:read`, and `upsert_work_item` and
   `check_messages` fail with `insufficient_scope`.

Protocol emulation without a Muse login:

```sh
node test-mode/conformance/conformance.mjs metadata   # PKCE S256, hub:read scope offered
node test-mode/conformance/conformance.mjs oauth      # code flow + every tool call Muse would make
```
