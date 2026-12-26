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

## Get a test token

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

## More

- [ARCHITECTURE.md](ARCHITECTURE.md): how it works inside, and why.
- [data/README.md](data/README.md): the dataset.
- Source: https://github.com/Hrithikdeep/twiggy-genie
