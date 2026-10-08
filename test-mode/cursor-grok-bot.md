# Cursor and Grok Bot test mode

Sources: https://cursor.com/docs/plugins.md (Test plugins locally, Team marketplaces), https://cursor.com/docs/mcp.md,
https://cursor.com/help/grok-bot/connect-plugins.md, https://cursor.com/help/grok-bot/routines.md.

Run `node cursor-grok-bot/validate.mjs` first. PASS: `0 FAIL`.

## A. Cursor IDE: local plugin

1. Copy the plugin root into the local plugin folder (a copy, not a symlink to elsewhere on disk):

   ```sh
   mkdir -p ~/.cursor/plugins/local/roberto
   cp -R cursor-grok-bot/plugin/. ~/.cursor/plugins/local/roberto/
   ```

2. Restart Cursor, or run **Developer: Reload Window**. On Teams and Enterprise, **Allow Local Plugin Imports**
   must be on (Dashboard → Settings → Security & Identity → Marketplace and Plugins).
3. Open **Customize**. PASS: the plugin **roberto** lists one MCP server, `roberto`, and one skill, `roberto-inbox`.
4. Enable the server. Cursor gets a 401, discovers OAuth from the `WWW-Authenticate` header, registers itself and
   opens the Roberto consent page. Choose **Approve**.

   PASS: the server shows as connected with 18 tools. FAIL at registration usually means Cursor registered as a
   confidential client: check **Output → MCP Logs** for `invalid_client_metadata`. If so, switch to
   `cursor-grok-bot/alternatives/header-auth/`.
5. In Agent chat, type `/roberto-inbox` or "Set up Roberto". Cursor has no routines, so expect `PASS 1` and
   `PASS 2`, then a note at step 3.

## B. Grok Bot: team marketplace (without the Marketplace listing)

There is no documented local sideload into Grok Bot. Use a team marketplace (Teams or Enterprise plan):

1. Push this repository (or your fork) to a Git host your Cursor team can read.
2. Go to **Dashboard → Plugins & MCPs → Team Marketplaces → Add Marketplace → Import from Repo** and paste the repo
   URL. Cursor reads `/.cursor-plugin/marketplace.json`, which points at `cursor-grok-bot/plugin`.
3. Set **Marketplace Access** to your test group and the plugin to **Default Off**.
4. In Grok Bot open **Plugins**, find **Roberto**, choose **Add**, then **Authorize**. Sign in to Roberto and choose
   **Approve**.

   PASS: Roberto appears under **Installed** and is not "Needs auth".
5. In a chat with a Bot, send **"Set up Roberto"**.

   PASS: the Bot reports `PASS 1` through `PASS 7`. In step 6 the setup-check question is answered in Roberto and
   acknowledged by the routine; in step 7 the message you send the Bot from a Roberto room is answered by the
   routine in the same room.
6. Check the routine: Bot details → **Tasks** → **Routines** → `Roberto inbox`. Its **Webhook** section shows
   **POST to** and **key**; **Run history** (on the phone) shows **Succeeded** for the setup-check run.
7. Ask the Bot for an approval (*"Before you send the invoice, ask me in Roberto to approve it"*), approve it in
   Roberto, and confirm the Bot continues within about a minute without being prompted.
8. In a Roberto room that only you are in, pick the Bot in the model picker and send *"What's on my task list?"*.
   PASS: a routine run starts, the message shows as working, and the Bot's reply appears in the room within a minute
   or two.

## C. Routine webhook, by hand

To check the routine itself without Roberto, use **Test** on the routine, or:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' -X POST '<POST to URL>' \
  -H 'Authorization: Bearer <key>' -H 'Content-Type: application/json' \
  -d '{"eventId":"evt_test","name":"question.updated","timestamp":"2026-10-08T00:00:00Z","data":{"question_id":"q-test","status":"cancelled"},"cursor":"x"}'
```

PASS: `200` ("Grok Bot accepted the call and started a run"), and the run ends with nothing to do, because
`question.updated` for an unknown question is ignored. A hand-made `message.created` body also ends with nothing
to do: its `message_id` isn't in `check_messages`, so the routine stops. A `401` means a wrong key; a `400` means the routine is
paused.

## D. Protocol emulation (no Cursor login needed)

```sh
node test-mode/conformance/conformance.mjs register   # DCR with both Cursor redirect URIs
ROBERTO_HUB_TOKEN=... node test-mode/conformance/conformance.mjs routine --listen 127.0.0.1:9000 --public-url https://<tunnel>/
```

`register` proves the server accepts `https://www.cursor.com/agents/mcp/oauth/callback` and
`http://localhost:8787/callback` with PKCE S256. `routine` proves the delivery is exactly what the skill's routine
instruction expects: `Authorization: Bearer <key>` plus the JSON event body, for an answer and for the owner's
message (with an owner hook that supports `send_owner_message`, or by sending it yourself when prompted).

The emulation can't act as Cursor itself, so check these in A and B: Cursor's registration succeeds (no
`invalid_client_metadata` in **Output → MCP Logs**), the Bot reads and registers its routine's URL and key (skill
steps 4 and 5, or it asks you to paste them into Roberto), and Roberto appears in Grok Bot's **Plugins** list.
