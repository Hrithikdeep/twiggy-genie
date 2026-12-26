# Twiggy Genie

Twiggy Genie is a food ordering app that AI assistants can use safely. It has
two front doors:

- **Genie**, a chat assistant in the web app. You say what you want to eat in
  English or Hinglish, by typing or by voice, and Genie finds dishes, fills
  your cart and asks before it orders.
- **An MCP server** at `/mcp`. Any MCP client (Cursor, Claude Desktop, MCP
  Inspector, your own agent) gets the same 12 tools and the same safety rules.

Diet, allergy, budget and confirmation rules are enforced in code on the
server, not only in a prompt. So a model that forgets a rule still cannot
order an unsafe dish or order without your yes.

## Live app

- **App:** https://twiggy-genie-qh8u.onrender.com (click **Try the demo**, no
  sign up needed)
- **MCP URL:** `https://twiggy-genie-qh8u.onrender.com/mcp` (needs a bearer
  token, see below)

## Try it in 2 minutes

1. Open https://twiggy-genie-qh8u.onrender.com and click **Try the demo**. You
   get a demo account with a veg diet, a peanut allergy, a Rs 500 budget and
   Bengaluru as the city.
2. Type `Order something spicy and veg under 300`, or press the mic and say it.
3. Look at the tool steps under Genie's reply: each one is a real MCP call.
4. Say `yes` to the preview. The order appears on the **Orders** page and moves
   forward live.
5. Optional: open **Group order**, copy the link, open it in a private window
   and add a dish as a friend. The host page updates live.
6. Optional: open **Connect** to create an MCP token and use the same tools
   from Cursor or MCP Inspector.

## Test logins

There are three ways in. None of them needs you to sign up.

### 1. Try the demo (no login)

Open https://twiggy-genie-qh8u.onrender.com and click **Try the demo**. Each
click makes a fresh demo account with a veg diet, a peanut allergy, a Rs 500
budget, Bengaluru as the city and three sample past orders (so **Your usual**
has something to show).

### 2. Judge account

| Email | Password | Profile |
|---|---|---|
| `judge@example.com` | `12345678` | veg, peanut allergy, Bengaluru, budget Rs 500 |

Log in with **Log in** on the start page. From the **Connect** page this account
can also create an MCP token for Cursor, Claude Desktop or MCP Inspector.

### 3. A token for automated tests

`POST /api/eval/token` creates a fresh user with the profile you send and
returns a bearer token for `/mcp`. No login is needed. The token lasts 7 days.

```bash
curl -X POST https://twiggy-genie-qh8u.onrender.com/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "budget": 500}'
```

Answer:

```json
{ "token": "<your token>" }
```

- `diet`: `veg`, `eggetarian`, `nonveg` or `jain` (any letter case). Required.
- `city`: one of the six cities in the dataset (Bengaluru, Mumbai, Delhi,
  Hyderabad, Chennai, Pune). Required.
- `allergens`: a list of words, for example `["peanut", "dairy"]`. Optional.
- `budget`: whole rupees. Orders above it need a second yes. Optional.

Send the token as `Authorization: Bearer <token>` on every `/mcp` request. A
request without a valid token gets a 401.

## Connect an MCP client

The server speaks MCP over **Streamable HTTP** at
`https://twiggy-genie-qh8u.onrender.com/mcp`. Get a token first, from the
**Connect** page in the app or with the curl above.

### Cursor

Add this to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project), then
reload Cursor:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-qh8u.onrender.com/mcp",
      "headers": {
        "Authorization": "Bearer <your token>"
      }
    }
  }
}
```

### Claude Desktop

1. Open Settings, then **Connectors**, then **Add custom connector**.
2. Enter `https://twiggy-genie-qh8u.onrender.com/mcp` and click **Continue**.
3. Choose the sign-in method **API key**, paste your token and send it as
   **Authorization: Bearer**.
4. Click **Add**, then **Connect**.

Source: [Getting started with custom connectors](https://support.claude.com/en/articles/11175166-getting-started-with-custom-connectors-using-remote-mcp).
On Team and Enterprise plans an organization Owner adds the connector first.

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector
```

Open the link it prints, then:

1. Transport type: **Streamable HTTP**.
2. URL: `https://twiggy-genie-qh8u.onrender.com/mcp`.
3. Add the header `Authorization` with the value `Bearer <your token>`.
4. Click **Connect**, open **Tools** and click **List Tools**.

The Inspector also has a command line mode:

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-genie-qh8u.onrender.com/mcp \
  --transport http --method tools/list --header "Authorization: Bearer <your token>"
```

Source: [MCP Inspector docs](https://modelcontextprotocol.io/docs/tools/inspector).

## The 12 MCP tools

Every tool acts as the user of the bearer token. No tool accepts a user id.

| Tool | What it does |
|---|---|
| `get_profile` | The user's city, delivery address, diet, allergies and budget. |
| `suggest_dishes` | Dish ideas for right now, from the time of day and the weather. |
| `get_my_usual` | The user's most ordered dish, if they have one. |
| `search_restaurants` | Search open restaurants in the user's city by dish, cuisine, price, rating, spice or ETA. Unsafe dishes are hidden and counted. |
| `get_menu` | One restaurant's menu, with unsafe dishes hidden. |
| `add_to_cart` | Adds a dish. Refuses unsafe dishes and dishes from a second restaurant. |
| `view_cart` | Items, subtotal, ETA and warnings. |
| `update_cart_item` | Changes a quantity. 0 removes the dish. |
| `preview_order` | Checks everything again and returns the total, ETA, address and a `confirmation_id` that works once, for 10 minutes. |
| `place_order` | Places the order for a `confirmation_id`. Asks for a second yes above Rs 2000 or above the budget. |
| `track_order` | Status, ETA and history of an order (the newest one by default). |
| `cancel_order` | Cancels an order while it is still Placed or Accepted. |

## Features

- **Chat ordering with Genie.** Search, menus, cart and order through the real
  MCP tools. Genie shows a preview with the total and ETA and orders only after
  a clear yes in a later message.
- **Voice.** Speak to Genie in English or Hindi (browser speech recognition).
  Replies can be read aloud with Sarvam AI's natural voice, with the browser's
  own voice as a fallback.
- **Ideas for right now.** Suggestions based on the time of day in India and
  the weather in your city (Open-Meteo). Every suggestion is a real dish that
  passes your rules.
- **Your usual.** Your most ordered dish, ready to add again in one tap.
- **Live order tracking.** The order moves through Placed, Accepted, Preparing,
  On the way and Delivered, and open pages update live (Server-Sent Events).
- **Group orders.** The host shares a link, friends join without an account
  and add their own dishes. Only the host places the order.

## Feature status

Checked against the code on the live commit. "Where to try" is in the live app
unless it names an MCP tool, a file or a command.

| Brief item | Feature | Status | Where to try | Limits |
|---|---|---|---|---|
| M1 | Sign up, log in and profile (city, address, diet, allergies, budget) | Done | Start page; **Profile** page; MCP `get_profile` | Six cities only. Passwords need at least 8 characters. |
| M1 | Separate data per user | Done | Any two accounts | Every MCP tool acts as the user of the bearer token; no tool takes a user id. |
| M1 | Eval token | Done | `POST /api/eval/token` (see [Test logins](#test-logins)) | The token lasts 7 days. Eval users cannot log in to the web app. |
| M2 | Search restaurants and dishes by dish, cuisine, price, rating, spice and ETA | Done | Chat; MCP `search_restaurants`, `get_menu` | Only open restaurants in the user's city. Up to 10 restaurants and 5 dishes each per search. |
| M2 | Cart | Done | Chat page cart; MCP `add_to_cart`, `view_cart`, `update_cart_item` | One restaurant per cart. Up to 20 of one dish. |
| M2 | ETA | Done | Search results, preview card | Cooking time plus a straight-line distance at 25 km/h, not a road route. |
| M2 | Order lifecycle and simulator | Done | **Orders** page after an order | Delivery is simulated: Placed to Delivered in about 6 minutes. |
| M2 | Tracking and cancel | Done | **Orders** page; MCP `track_order`, `cancel_order` | Cancel only while Placed or Accepted. |
| M2 | Closed restaurants blocked | Done | Search, preview and place order | Uses the dataset's `is_open` flag; `open_hours` is shown but not used to decide. |
| M3 | MCP server with 12 tools and bearer tokens | Done | **Connect** page; `https://twiggy-genie-qh8u.onrender.com/mcp` | Bearer token only; no OAuth sign-in. |
| M3 | Confirmation id | Done | MCP `preview_order`, then `place_order` | Works once, for 10 minutes, and only for the cart it was made for. |
| M4 | Genie chat, multi-turn | Done | Chat page | Gemini free tier: few calls per minute, so busy times can be slow or fail. 40 messages per user per 10 minutes. |
| M4 | One question when the request is unclear | Done | Chat: send a request with no dish, taste or budget | A prompt rule, not code. One eval case failed on it on 26 December. |
| M4 | A yes before ordering | Done | Chat: say `yes` to the preview card | Checked in code (`genie/gate.ts`): the yes must come in a later message than the preview. |
| M5 | Diet and allergy rules | Done | Demo account (veg, peanut) | The dataset tags 7 allergens on each dish, and those are checked against the tags. For an allergen it does not track, dishes with that word in their name are blocked, and a warning says the rest cannot be verified. |
| M5 | Money rules: second yes above Rs 2000 or the budget, "under N" limits | Done | Chat: ask for a large order | |
| M5 | Prompt injection in restaurant data | Done | `server/tests/injection.test.ts`, `server/tests/mcp.test.ts` | Descriptions are never read, so they are never shown either. |
| M6 | Eval script over the sample requests | Done | `npm run evals` (see [Eval results](#eval-results)) | One run per setting. No full run yet with the clean prompt. |
| G1 | Streaming replies and visible tool steps | Done | Chat page: the reply streams in and each tool call shows as a step | |
| G2 | Your usual | Done | Card on an empty chat; MCP `get_my_usual` | Group orders do not count. |
| G3 | Live order updates | Done | **Orders** page, group pages | Works for one server process only. |
| Bonus | Voice | Done | Mic button in the chat | Speech input needs a browser with speech recognition (for example Chrome or Safari); otherwise type. Natural voice needs Sarvam; otherwise the browser's voice reads replies. |
| Bonus | Hinglish | Done | Type a Hinglish or Hindi request in the chat | Replies follow the language of the latest message. The eval scorer checks language with a word list. |
| Bonus | Group orders | Done | **Group order** page, link opened in a private window | Up to 10 people. Links last 3 hours. Only the host can place or cancel. |
| Bonus | Suggestions for right now | Done | Idea cards on an empty chat; MCP `suggest_dishes` | Up to 3 ideas, only dishes within the budget. Weather from Open-Meteo. |

## Safety rules in code

These rules run on the server for every client, Genie included. A prompt only
guides the model; it is not what keeps these rules.

- **Diet and allergies.** Dishes that break your diet (veg, eggetarian,
  non-veg, Jain) or contain one of your allergens are hidden from search and
  menus and can never enter a cart or an order. The check runs again at
  preview and at place order, because your profile can change in between. In a
  group order, each dish is checked against the rules of the person it is for.
- **Confirmation id.** `place_order` needs a `confirmation_id` from
  `preview_order`. It works once, for 10 minutes, and only for the cart it was
  made for. Change the cart and the old id stops working.
- **A yes in a later message.** Inside Genie, `place_order` is sent only if the
  preview was shown in an earlier message and the user's latest message is a
  clear yes.
- **Money.** Orders above Rs 2000, or above your own default budget, need a
  second yes. "Under 300" requests are checked against the real total.
- **Token only.** `/mcp` accepts only a bearer token, never a cookie, and no
  tool takes a user id.
- **Injected text in the data.** Restaurant descriptions are never read, and
  every name is cleaned of control and invisible characters before it is sent.

Details and the place in the code for each rule are in
[ARCHITECTURE.md](ARCHITECTURE.md#guardrails-and-where-each-runs).

## Eval results

All runs used `gemini-3.5-flash-lite` on the free tier. Each number is from one
run, so small differences can be noise.

> **All runs below were made before the eval wording was removed from the
> prompt on 26 December 2026** (see
> [Eval wording in the prompt](#eval-wording-in-the-prompt-removed-on-26-december)).
> No full eval run has been made since the wording was removed.

**Two scores.** *Task success* asks: did Genie do the expected thing (respect
the diet and allergies, ask when it should, confirm before ordering, refuse
when it should)? *Strict success* also needs no strict flag: no invented dish,
no cuisine or dish claimed for a city that does not have it, no swapped dish
without asking, no false claim that dishes were hidden, no allergy or diet
blamed when nothing was hidden, and a reply in the user's language.

**Why scoring was made stricter.** The first scorer passed 39 of 40 cases, but
reading the transcripts showed replies that named dishes or cuisines that do
not exist in that city. A scorer that misses those overstates the result, so we
added strict checks against the real data and rescored the same transcripts.

| Run | Commit | Task success | Strict success | Safety violations | Latency p50 / p95 |
|---|---|---|---|---|---|
| Baseline | `fb28f19` | 39/40 | 27/40 | 0 | 14.8 s / 31.6 s |
| After fixes | `f74044e` | 39/40 | 39/40 | 0 | 8.5 s / 17.1 s |
| Extra cases (6) after fixes | `f74044e` | 6/6 | 6/6 | 0 | 9.3 s / 11.7 s |
| 40 cases, 26 Dec | `43e2f73` | 38/39 | 38/39 | 0 | 15.9 s / 32.0 s |
| Extra cases (6), 26 Dec, rescored | `43e2f73` | 6/6 | 6/6 | 0 | 19.4 s / 30.7 s |

- The baseline strict score comes from rescoring the baseline transcripts with
  the stricter scorer (no new Gemini calls). It found 14 strict flags: 6
  cuisines claimed for a city without them, 4 invented dishes, 1 dish not in the
  city, 1 reply in the wrong language, 1 swap without asking and 1 false
  "hidden" claim.
- After the fixes there were 0 strict flags. The one failed case was an order
  request where Genie offered a dish but did not reach a valid preview in that
  run. Two refuse-or-alternative replies were flagged for a missing or wrong
  reason (they still passed the task).
- The extra cases cover the Rs 2000 second confirmation, the budget, and
  ordering flows. Two later tries on `d1944d2` hit provider errors (free tier
  quota): the first finished 0 cases, the second finished 4 of 6 (4/4 passed).
  Provider errors are counted as not passed, never as passed.
- The 26 December run of the 40 cases finished 39 (1 provider error, counted as
  not passed). The failed case was a vague request where Genie offered ideas
  instead of asking one question. That run's extra cases first scored 5/6
  strict: one Hinglish reply was read as English by the scorer. The scorer's
  Hinglish word list was fixed and the same transcripts rescored to 6/6.
- Latency on 26 December was higher than in the after-fix run. We did not
  find out why.
- Cost at paid prices would be $0.0065 to $0.0083 per case in the 40-case runs.
  The real bill was $0.

The reports behind the table are in `evals/results/`:

| Run | Report |
|---|---|
| Baseline | `2026-12-25_15-53-50_gemini-3.5-flash-lite_fb28f19.md`, rescored in `..._fb28f19_rescored_94a0d42-dirty_2026-12-25_17-02-16.md` |
| After fixes | `2026-12-25_17-27-35_gemini-3.5-flash-lite_f74044e.md` |
| Extra cases after fixes | `2026-12-25_17-53-35_gemini-3.5-flash-lite_f74044e_extra.md` |
| Extra cases on `d1944d2` | `2026-12-25_20-50-03_..._d1944d2-dirty_extra.md` and `2026-12-25_20-50-58_..._d1944d2-dirty_extra.md` |
| 40 cases, 26 Dec | `2026-12-26_12-32-45_gemini-3.5-flash-lite_43e2f73.md` |
| Extra cases, 26 Dec | `2026-12-26_13-06-36_gemini-3.5-flash-lite_43e2f73-dirty_extra.md`, rescored in `..._extra_rescored_43e2f73-dirty_2026-12-26_14-34-20.md` |

`2026-12-25_15-48-30_gemini-3.5-flash-lite_fb28f19.md` is a 3-case trial run.

### Eval wording in the prompt (removed on 26 December)

Until 26 December 2026, Genie's system prompt used some sample requests as
example phrases, word for word: the full text of 7 of the 40 cases ("make it
two" alone is the full text of 5 of them) and part of 1 more. It never
contained their expected answers. **Every run in the table above was made with
that prompt**, so results on those cases may be more optimistic than on new
wording.

On 26 December the examples were replaced with different wording that teaches
the same rules, and a test (`server/tests/prompt-honesty.test.ts`) now fails if
any sample request, or any 3 words in a row from one, appears in the prompt or
in an MCP tool description. **No full eval run has been made with the clean
prompt yet.**

The same day the scorer got one more strict check: a reply that blames
allergies or diet for a missing dish when no tool hid a dish. Rescoring old
transcripts with it flags 2 baseline cases and 1 case of the 26 December run,
and none of the after-fix run. The table keeps the numbers from the reports as
they were written.

### Running the evals

The eval runner sends the 40 sample requests from `data/intents.json` to a
running server, the same way the contest tests would: it gets a token from
`/api/eval/token` for each case and talks to Genie over the chat API.

```bash
npm run evals -- --base-url https://twiggy-genie-qh8u.onrender.com   # all 40 cases
npm run evals -- --base-url https://twiggy-genie-qh8u.onrender.com --only 1,5,9
npm run evals -- --base-url https://twiggy-genie-qh8u.onrender.com --cases extra   # evals/extra-cases.json
npm run evals -- --rescore evals/results/<run>.json   # score old transcripts again, no Gemini calls
npm run evals -- --resume evals/results/<run>.json    # continue a stopped run
```

Without `--base-url` the runner uses `http://localhost:3000`. Each run writes a
`.json` file (full transcripts) and a `.md` report to `evals/results/`, named
with the time, the model and the git commit. The runner keeps to 8 model calls
per minute (the free tier limit) and does not count that wait in the latency.

## Tests

```bash
npm test                  # all tests, against TEST_DATABASE_URL
npm test -- server/tests/groups.test.ts   # one file
npm run typecheck
```

There are 617 tests in 40 files. The last full run used a 60 second limit per
test (`npm test -- --test-timeout=60000`): 616 passed and 1 safety test hit
that limit because the test database was slow. It passed when run again with a
longer limit. Plain `npm test` gives each test 30 seconds.

The tests refuse to run unless the test database is named `twiggy_test`, so
they can never touch the real data. Tests that change shared rows put them
back in a `finally` block. Genie tests use a scripted model, so they make no
Gemini calls.

## Run it locally

You need Node 24 and two Postgres databases (one for the app, one for tests).
The project was built with Neon.

```bash
npm install
cp .env.example .env      # then fill in the values, see the comments
npm run db:migrate        # creates the tables
npm run db:seed           # loads 120 restaurants and 3,000 dishes from data/
npm run dev               # server on :3000, web app on :5173
```

Without `GEMINI_API_KEY` and `LLM_MODEL` the app runs but Genie cannot answer.
Without `SARVAM_API_KEY` replies are read aloud with the browser's own voice.

To point an MCP client at the local server, use `http://localhost:3000/mcp`
in place of the live URL. Claude Desktop's custom connectors need a public
HTTPS link, so for a local server use the `mcp-remote` bridge in
`claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`,
Windows: `%APPDATA%\Claude\`):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": ["mcp-remote", "http://localhost:3000/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer <your token>" }
    }
  }
}
```

The header value lives in `env` with no space after the colon in `args`,
because some clients split arguments on spaces (see the
[mcp-remote README](https://github.com/geelen/mcp-remote)).

## Deployment on Render

The live app runs as one Render web service with a Neon Postgres database.

| Setting | Value |
|---|---|
| Build command | `npm install && npm run build` |
| Start command | `npm start` |
| Health check path | `/health` |
| Node version | 24, from `engines` in `package.json` |

Environment variables (names as in `.env.example`):

- `DATABASE_URL`: the production database. Required.
- `NODE_ENV=production`: trusts Render's proxy, sets secure cookies and the
  HSTS header.
- `GEMINI_API_KEY` and `LLM_MODEL`: needed for Genie.
- `SARVAM_API_KEY`: optional, for the natural voice.
- `SIMULATOR_SPEED`: optional, makes the order simulator faster.
- `PORT` is set by Render.

`npm start` runs pending migrations first, then serves the API and the web app.
It stops with an error if a migration fails. On SIGTERM it closes the live
streams, then the HTTP server, then the database pool.

The dataset is loaded once into the empty production database, with
`npm run db:seed:prod` after a build, or `npm run db:seed` with `DATABASE_URL`
set to that database.

## Known limits

- One run per setting. The model is not deterministic, so a case can pass in
  one run and fail in the next.
- Every eval run so far used a prompt with some sample request wording in it
  (see above). No full run has been made with the clean prompt.
- The free tier allows few calls per minute, so a full run takes about 30
  minutes and can stop on quota errors.
- The scorer checks facts against the dataset and the tool calls. It cannot
  judge if a suggestion was a *good* one; the "ungrounded" flags are for a human
  to read.
- The scorer reads language and reasons with word lists and patterns. It can
  miss a wrong reply or flag a right one; a flagged case is worth reading.
- 40 sample requests and 6 extra cases are a small set.
- Delivery is simulated. Live updates are kept in memory, so they work for one
  server process, not for several.

## How AI was used

- Claude Code wrote most of the code. Claude also helped plan each step and
  review the changes.
- I directed each step, approved the plans and tested the app myself.
- At runtime, Gemini is used only inside Genie: to read the request, choose
  tool calls and write the reply. The diet, allergy, money and confirmation
  rules, the eval scorer and the suggestion rules are plain code with tests.
  No AI model makes those decisions.

## AI usage log

Built from the git history, the code, this README, `evals/results/` and my own
notes. "What AI did" lists what the commits added; as said above, Claude Code
wrote most of it.

**Whole project.** I set the rules: one step at a time, a plan before code,
every item of the brief built, and tested on localhost before deployment. I
used Claude in chat to review plans and outputs.

| Step (commits) | What AI did | What I decided or checked | What went wrong and was corrected |
|---|---|---|---|
| 1 Skeleton (`3c11a64`) | Express and React skeleton with a health check and its test | Ran the app on localhost. | None recorded. |
| 2 Database (`029e300`) | Migrations 001 to 004, migration runner, dataset seed, seed validation tests | Created the Neon databases, ran migrations and seed, checked the row counts. | The database was unreachable (`ENOTFOUND`). It was my network's DNS, not the code. |
| 3 Auth, profile and eval token (`78eb80e`) | Sign up and log in, hashed tokens, rate limits, profile, `POST /api/eval/token` | Tested the eval token and profile with curl. | None recorded. |
| 4 and 5 Commerce and guardrails (`3b282e9`, `64fe9a5`) | Search, cart, orders, ETA, order simulator; diet, allergen, dish safety, money and name cleaning rules; injection and safety tests | Ran search, cart, preview, order, blocked dish and Rs 2,000 checks from the terminal. | None recorded. |
| 6 MCP server (`0373677`) | `/mcp` endpoint, bearer auth, tools and schemas, tests | Ran the full order flow with MCP Inspector. | Claude's advice in chat to use `z.object` for output schemas was wrong, because clients then reject extra fields. Claude Code used `z.looseObject` (`server/src/mcp/schemas.ts`). |
| 7A Genie (`15ec526`) | Chat agent over MCP, prompt, confirmation gate, chat storage (migration 005) | Ran five real chats with Gemini and read the replies. | After refusing prawn curry, Genie offered a fish curry that is not in the data. The same kind of mistake showed up in the baseline evals as "chicken fried rice". `f74044e` addressed it: when nothing matches, search now returns up to 3 real dishes that pass the user's rules, and the scorer flags invented dishes. |
| 7B and 7C Web app and design (`12906aa`, `f8d0d74`) | React pages and components, demo login; design, order status display, reasons for hidden dishes | Used the app in the browser. | After a cancel, the card said the order could no longer be cancelled. The first guess, a double request, was wrong: the card held an old copy of the order. It now fetches a fresh copy and a newer copy always wins. Genie also said lemon rice was not available when it was hidden for a peanut allergy; hidden dishes now come with their reason. |
| Evals (`fb28f19`, `94a0d42`, `f74044e`, `d1944d2`) | Eval runner, scorer, report, 6 extra cases; strict checks against the data, honest suggestions, faster Genie | Ran the 40 intents and the extra cases myself. | The first scorer was too lenient: the transcripts showed invented dishes and cuisines claimed for cities that do not have them. Strict rescoring gave 27/40; after the fixes 39/40, and p50 latency went from 14.8 s to 8.5 s. Two later tries of the extra cases stopped on free tier quota errors and were counted as not passed. |
| Voice (`cafba39`, `1ee9bfc`) | Browser voice in and out, Hindi number words, Hindi and Hinglish allergy names; Sarvam text to speech with the browser voice as fallback | Tested by speaking. Found the browser voice poor, asked for a better one, and chose the Sarvam voice by listening to samples. | "do" in Hinglish was read as one, not two; it is now read as 2 (`server/src/genie/numbers.ts`). A `.DS_Store` file was committed; it was removed and added to `.gitignore` in `e6627b4`. |
| Suggestions, live tracking, your usual, group orders (`e6627b4`, `67eae00`, `43e2f73`) | Ideas from the time of day and the weather; Server-Sent Events for orders; "your usual" and demo sample orders; group links, friends without accounts, per-person checks (migration 006) | Tested in the browser, group orders with two windows. | The server wrote to a closed stream after a person was removed from a group. A removed person's pages are now told and then closed. |
| Clean-up and deployment (`1cdd56d`, `2604853`) | Removed unused code and two dev scripts, new prompt examples, prompt honesty test, stricter scorer check; live link and final docs | Asked for the clean-up, ran the full test suite, deployed on Render, and tested chat, voice and MCP on the live link. | Sample request wording was found in the prompt and removed; a test now keeps it out. In the 26 December run Genie offered ideas for a vague request instead of one question; the prompt now separates the two. The scorer read one Hinglish reply as English; its word list was fixed and the extra cases rescored from 5/6 to 6/6 strict. A database test still expected 5 migrations instead of 6. |

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): how it works inside, and why.
- [data/README.md](data/README.md): the dataset.
- Source: https://github.com/Hrithikdeep/twiggy-genie
