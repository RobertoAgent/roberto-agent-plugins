# ChatGPT test mode

Sources: https://developers.openai.com/plugins/deploy/connect-chatgpt,
https://developers.openai.com/api/docs/guides/custom-mcp-server, https://developers.openai.com/plugins/build/mcp-events.

Prerequisites: `node test-mode/conformance/conformance.mjs metadata` and `edge` both pass against the server, and
you have a ChatGPT account that can add custom MCP servers. Part C also needs an account with dots or Work chats.

## A. Connect the server as a custom plugin (no ZIP)

1. Open https://chatgpt.com/plugins, choose **+**, then **Add custom MCP server**.
2. Name: `Roberto`. Server URL: `https://api.robertoagent.com/mcp`. Auth: **OAuth**.
3. Choose **I understand and want to continue**, then **Create as a plugin**, then **Install**.
4. ChatGPT opens Roberto. Sign in, check that the consent page says ChatGPT wants to connect and lists five
   permissions, and choose **Approve**.

   PASS: you're back in ChatGPT and the plugin shows as connected. FAIL with "This connection request isn't valid"
   means the redirect URI isn't accepted. Check that DCR or CIMD saw `https://chatgpt.com/connector_platform_oauth_redirect`.
5. In a new chat, `@`-mention Roberto and run the eight test cases from `chatgpt/plugin/plugin.json`
   (`extensions.com.openai.review.test_cases`) in order, in one chat. Case 4 reads the answer to the question from
   case 3, so answer it in Roberto (choose **Sakura**) between the two. For each run, note the surface, the tool
   called, its arguments, the result, whether ChatGPT asked for confirmation, and PASS or FAIL.

   PASS: every positive case calls exactly the tools in its `tools_triggered` with its `expected_behavior`; the
   negative cases call no Roberto tool. Write tools ask for confirmation (anything without `readOnlyHint: true` is
   treated as a write).
6. After server changes, use **Refresh** on the plugin to re-pull tools.

## B. Install the full packaged plugin (ZIP contents, onboarding skill)

1. Build: `./chatgpt/build.sh`. PASS: `0 FAIL` and a printed SHA-256.
2. Unzip `chatgpt/dist/roberto-chatgpt-1.0.0.zip` into a folder and register that folder in a local marketplace at
   `~/.agents/plugins/marketplace.json`, as described in the OpenAI build docs. Then install it in the ChatGPT
   desktop app.
3. PASS: the listing shows the name **Roberto**, the subtitle **Tasks and approvals in Roberto**, the logo and the
   three starter prompts. After connecting, the `roberto-setup` onboarding skill runs and reports `PASS` for step 1.

## C. Dots and MCP Events

1. In a dot (or a Work chat on ChatGPT web, or the desktop app with **Cloud** selected), send: *"Set up Roberto and
   watch for my answers."*
2. PASS: the onboarding skill reports `PASS 1` and `PASS 2`, and Roberto receives `events/subscribe` for
   `answer.created`, `job.updated`, `question.updated` and `message.created`, with a verified callback.
3. Ask the dot: *"Ask me in Roberto which restaurant to book for Friday dinner: Luigi's or Sakura."* Answer
   **Sakura** in Roberto.
4. PASS: within seconds the dot wakes, reports Sakura, and the question shows as handled in Roberto.
5. In Roberto, open a room that only you are in, pick **ChatGPT** in the room's model picker and send *"What's on
   my Roberto task list?"*.

   PASS: within seconds the message shows as working in Roberto (`check_messages`, `acknowledge_message`), and
   ChatGPT's reply (`post_message` with `reply_to`) appears in the same room under its name. The message then shows
   as replied.
6. Say *"Stop watching Roberto."* PASS: `events/unsubscribe` arrives, and later answers and messages aren't
   delivered.

## D. Other surfaces

Run the first and third positive test cases (the connection check and the restaurant question) on ChatGPT mobile
(iOS or Android), ChatGPT desktop and Codex. In a regular chat on any surface, *"Check my Roberto messages and answer
them"* runs the same message calls without events. Plugins must work on desktop **and** mobile, and the test cases
must pass on every supported ChatGPT and Codex surface.

## Tools for debugging

- MCP Inspector: `npx @modelcontextprotocol/inspector@latest`, transport Streamable HTTP, URL
  `https://api.robertoagent.com/mcp`, OAuth. It connects from your machine (`conformance.mjs edge` checks that
  clients like it get through).
- API Playground: Tools → Add → MCP Server, for raw request and response logs.
- `node test-mode/conformance/conformance.mjs oauth` runs the same OAuth and MCP calls ChatGPT makes and prints
  PASS/FAIL per step.
