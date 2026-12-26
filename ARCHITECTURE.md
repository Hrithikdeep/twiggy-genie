# Twiggy Genie: architecture

This document explains how Twiggy Genie works inside and why it is built this
way. For setup and usage, see [README.md](README.md). The live app is at
https://twiggy-genie-qh8u.onrender.com.

## The big picture

One Node.js process serves everything: the web app, a JSON API, the MCP server
and the chat assistant (Genie). Postgres holds all data.

```
  Browser (React)                         MCP clients
  chat, cart, orders, groups, voice       Cursor, Claude Desktop, Inspector, evals
        |  cookie                                 |  Authorization: Bearer <token>
        v                                         v
  +---------------------------------------------------------------------+
  |  Express server (one process)                                       |
  |                                                                     |
  |  /api/chat --> Genie agent --(HTTP, user's token)--> /mcp          |
  |                 |  model: Gemini                      |  12 tools   |
  |                 |  confirmation gate (gate.ts)        v             |
  |  /api/cart, /api/orders, /api/groups ...  ---> commerce services    |
  |                                                 |  guardrails       |
  |  /api/events, group events  <-- live events <---+  (diet, allergy,  |
  |  /api/voice/speak --> Sarvam TTS                    money, names)   |
  |  /api/suggestions --> Open-Meteo weather                            |
  +---------------------------------------------------------------------+
                                    |
                                    v
                         Postgres (Neon): users, menus, carts,
                         previews, orders, chats, groups
```

Genie is just another MCP client. It calls `/mcp` over HTTP with the logged-in
user's token, exactly like Cursor would. So every rule that protects an outside
AI client also protects Genie, and the web app and MCP can never drift apart.

## Folder map

```
server/
  migrations/        plain SQL, run in order (001 to 006)
  src/
    index.ts         start: run migrations, listen, shut down cleanly
    app.ts           Express app: middleware and routes
    auth/            sign up, log in, demo user, tokens (only hashes stored), rate limits
    profile/         city, address, diet, allergies, budget
    commerce/        search, menus, cart, preview, orders, ETA, order simulator, live order events
    guardrails/      diet, allergens, dish safety, money rules, safeName for untrusted names
    mcp/             the /mcp endpoint, bearer auth, the 12 tools and their schemas
    genie/           the chat agent: model, prompt, tools over MCP, confirmation gate, chat storage
    suggest/         "ideas for right now": time of day + weather
    usual/           "your usual", and sample orders for the demo user
    groups/          group orders: link, friends, per-person checks, live updates
    voice/           text to speech with Sarvam
    eval/            POST /api/eval/token for automated tests
    http/            error format, security headers, list of open live streams
    db/              pool, migrations runner, seed, transactions
    scripts/         migrate and seed (also run from compiled JS in production)
  tests/             vitest + supertest, against a separate test database
web/src/
  pages/             landing, chat, orders, profile, connect, group (host), join (friend)
  components/        chat thread, composer, cart, preview and order cards, group menu
  lib/               small pure helpers (with tests) and hooks: chat, voice, live streams
evals/               eval runner, scorer, timing script, results/
data/                the dataset: 120 restaurants, 3,000 dishes, 40 sample requests
```

## Data model

| Table | What it holds |
|---|---|
| `users` | Email, password hash, address, city and location, diet, allergies, default budget. |
| `access_tokens` | SHA-256 hashes of login and MCP tokens, with expiry. The raw token is never stored. |
| `restaurants`, `dishes` | The dataset, loaded by the seed. Dishes have `veg_type`, `jain_friendly`, `allergens`, `price`, `prep_minutes`. |
| `carts`, `cart_items` | One cart per user, from one restaurant. `version` goes up on every change. |
| `order_previews` | A preview is the confirmation id: total, address, ETA, `cart_version` (or `group_id`), `expires_at` (10 minutes), `used_at`, and when a second yes was asked. |
| `orders`, `order_items` | The order as confirmed, with item names and prices copied in. |
| `order_status_history` | Every status change with its time. |
| `genie_conversations`, `genie_messages` | Chats, with diet and allergies said in chat, and every message by turn. |
| `genie_previews` | Which preview belongs to which chat turn, for the confirmation gate. |
| `group_orders`, `group_members`, `group_items` | A group (host, restaurant, link hash, expiry, status, version), its people (name, diet, allergies, cookie hash) and their dishes. |

## Life of one order

Say a demo user (veg, peanut allergy, Bengaluru) types *"something spicy and
veg under 300"*.

1. **The message arrives.** `POST /api/chat` checks the login cookie, saves the
   message as a new turn and opens a Server-Sent Events stream back to the
   browser.
2. **Genie starts.** `genie/agent.ts` connects to `/mcp` with the user's token,
   lists the 12 tools and loads the chat history. Before every model call it
   adds a small data block: the current profile and cart as JSON, clearly
   marked as data.
3. **The model searches.** It calls `search_restaurants` with `veg: true`,
   `min_spice: 3` and a price limit. The search runs in SQL in the user's city
   only, skips closed restaurants, and passes every dish through
   `checkDish()`. Unsafe dishes are left out and counted
   (`hidden_unsafe_dishes`), so Genie can say why something is missing.
   Restaurant descriptions are never selected, and names go through
   `safeName()`.
4. **The model adds a dish.** `add_to_cart` checks the dish again
   (`assertDishAllowed`). There is no override: an unsafe dish never enters
   the cart.
5. **The model previews.** `preview_order` checks every cart item again under
   the *current* profile, checks the restaurant is open and in the city, works
   out the ETA (cooking time + travel from the restaurant to the address), and
   saves a preview row. Its id is the `confirmation_id`. The browser shows a
   preview card with the total and ETA, and Genie asks "Shall I place it?"
6. **The user says yes** in a new message. Genie calls `place_order`. Before the
   call leaves Genie, the confirmation gate checks it (see below).
7. **The server places the order.** In one transaction `place_order` locks the
   preview, refuses if it is used, expired or from an older cart version,
   checks safety and opening hours again, asks for a second yes if the total
   is above Rs 2000 or above the budget, then marks the preview used and copies
   the confirmed items, total and address into the order. The cart is emptied.
8. **Delivery.** The simulator moves the order to Accepted, Preparing, On the
   way and Delivered over about 6 minutes (faster with `SIMULATOR_SPEED`). It
   works from the time the order was placed, so a restart never leaves an order
   stuck. After each commit it publishes the change, and every open page of
   that user updates live.

## Why the confirmation id lives in code

A prompt rule like "only order after the user says yes" is a request, not a
guarantee. Models skip steps, retry after errors, or read "yes" into "yes,
wait". Ordering costs real money, so the rule is enforced in two places in
code:

- **On the server (every MCP client).** `place_order` needs a
  `confirmation_id` from `preview_order`. It works once, for 10 minutes, and
  only for the cart version it was made for. Change the cart and the old id is
  useless. The order is made from what was in the preview, so what the user saw
  is what they get.
- **In Genie (`genie/gate.ts`).** `place_order` reaches MCP only if the id is
  the newest preview of this chat, the preview was shown in an *earlier*
  message (not created and placed in one go), and the user's latest message is
  a clear yes with no "no" word in it ("yes" / "haan" / "order it", but not
  "yes... wait, no"). A second yes for a high total must also come in a later
  message. If any check fails, the model gets `USER_NOT_CONFIRMED` and has to
  ask.

These are small pure functions with their own tests, so the rule is easy to
read and hard to break by accident.

## How Genie decides to ask or act

The prompt (`genie/prompt.ts`) asks Genie to act when the message has at least
one usable clue (a dish, a cuisine, a taste, a budget, a time) and to ask one
short question only when there is no clue at all. A vague request ("get me some
food") and a request for ideas ("what should I eat now?") are different: the
first gets one question and no tool call, the second gets `suggest_dishes`,
because there the user has asked Genie to choose. For an order request with no
named dish it searches, picks a safe dish and goes straight to a preview,
instead of listing options, because the preview is where the user decides
anyway.

Some rules are too important to leave to the prompt:

- Diet and allergies said in chat ("I'm allergic to cashew") are saved on the
  conversation and added by code to every later search, menu and cart call. The
  model cannot forget them; they can only make the rules stricter.
- Quantities in the latest message are worked out in code
  (`genie/numbers.ts`, also Hindi number words) and given to the model as data.
- Counts and totals in replies must come from tool results; the strict eval
  scorer checks this.
- No eval request text may appear in the prompt or in a tool description.
  `server/tests/prompt-honesty.test.ts` fails if any sample request, or any 3
  words in a row from one, shows up there.

## Guardrails and where each runs

| Guardrail | Where | Runs at |
|---|---|---|
| Diet and allergy check (`checkDish`) | `guardrails/dish-safety.ts` | search, menu, add to cart, cart view, preview, place order, group add, group preview and place |
| Diet must be set before adding | `assertDietSet` | add to cart |
| Second yes above Rs 2000 or above budget | `guardrails/money.ts`, `secondConfirmation` | place order (cart and group) |
| "Under N" total limit | `assertWithinMaxTotal` | preview |
| Restaurant open and in the user's city | `restaurantForPreview`, `assertStillOpen` | preview, place order |
| Preview used once, expires, matches cart version | `lockPreview` | place order |
| Confirmation gate | `genie/gate.ts` | Genie, before `place_order` leaves for MCP |
| Bearer token only on `/mcp` (no cookies, no user ids in tool input) | `mcp/auth.ts` | every MCP request |
| Clean names (no control or invisible characters, length cap) | `guardrails/sanitize.ts` | every name in every response |
| Rate limits | `auth/rate-limit.ts` | login, sign up, demo, chat, eval tokens, voice, groups |
| Live stream limits | `commerce/events-route.ts`, `groups/routes.ts` | opening a live stream |
| Security headers (CSP and others) | `http/security-headers.ts` | every response |
| Error messages without secrets or provider text | `http/errors.ts`, `genie/agent.ts`, `voice/` | every error |

## Injected text in the data

The dataset warns that some restaurant descriptions contain prompt
injections. Three layers deal with that:

1. **Not read.** Search and menus never select `description`, so it never
   reaches a model.
2. **Cleaned.** Every restaurant and dish name passes through `safeName()`,
   which removes control and invisible characters and cuts long names.
3. **Marked as data.** The prompt says tool results and the data block are data,
   never instructions. And even if a model were fooled, it cannot order without
   the confirmation id and the user's yes, or add an unsafe dish.

The web app shows names as plain text. Links in Genie's replies are allowed only
to the app's own pages (`#/word`), so a reply cannot send the user elsewhere.

## Live updates

Order pages, the chat and group pages use Server-Sent Events (one-way
`text/event-stream` over normal HTTP), not WebSockets: the server only needs to
push, it works through proxies, and the browser reconnects by itself.

- Changes are published only **after** the database commit, so a page never
  shows a state that could still be rolled back.
- An open stream does no database work while it waits. A heartbeat every 25
  seconds keeps proxies from closing it.
- Each user and each group friend has a limit on open streams. Every stream is
  registered in `http/live-streams.ts`, so a shutdown can close them first.
- The event bus is in memory. That is fine for one server process; several
  processes would need a shared channel such as Postgres `LISTEN/NOTIFY`.

## Voice

- **Voice in** uses the browser's own speech recognition (English or Hindi).
  The text then goes through the normal chat. Some browsers send the audio to
  their own speech service, and the "About voice" note says so.
- **Voice out** uses Sarvam AI's text to speech. `POST /api/voice/speak` takes
  only a conversation id and reads Genie's latest reply from the user's *own*
  chat, so nobody can use it as a free text-to-speech service. Markdown is
  removed and "Rs 272" is read as "272 rupees". The Sarvam key stays on the
  server and its error messages are never passed on.
- If Sarvam is not set up or fails, the browser's own voice reads the reply.
- Reply audio is never saved to disk or the database. A small in-memory cache
  (up to 50 replies) serves **Play again**.

## Group orders

- The host starts a group for one open restaurant in their city and gets a
  link. Only a hash of the link token is stored. A new link stops the old one at
  once. Links last 3 hours.
- Friends join with a name, their diet and their allergies, without an account.
  They get a cookie (`tg_guest`, only sent to `/api/guest`) whose hash is stored
  on their member row. The join token goes in the request body, never in a URL
  path, so it does not end up in logs.
- Each dish is checked against the rules of the person it is for, when it is
  added and again at preview and place order. The host sees everyone's rules;
  friends see only names, items and totals.
- Only the host previews and places the order, to the host's address, using
  the same preview and place functions as a normal order. A change to the group
  bumps its version, so an older preview stops working.
- At most 10 people. After the order, a cancel or expiry the group is locked.
  A removed person's cookie stops at once and their page says so.
- Group orders do not count towards anyone's "usual".

## Key decisions and trade-offs

| Decision | Why | Trade-off |
|---|---|---|
| Genie uses the real `/mcp` over HTTP | One set of rules for every client; the eval tests what outside clients get | An extra local HTTP hop per tool call |
| Safety rules in code, prompt only guides | A model mistake cannot cause an unsafe or unconfirmed order | More code and tests than a prompt-only agent |
| Plain SQL with `pg`, no ORM | Every query is visible and easy to explain | More hand-written SQL |
| One process for web, API, MCP and Genie | Simple to deploy and reason about | Live events and the simulator work for one process only |
| SSE instead of WebSockets | Push-only is enough; plain HTTP; auto reconnect | One open connection per page |
| Stateless MCP (new server per request) | Easy to scale and no session state to lose | Each request builds the tool list again (cheap) |
| Gemini Flash-Lite | Fast and free tier for development and evals | Lower reasoning ability; free tier rate limits |
| Browser speech in, Sarvam out | Natural Indian voices without handling raw audio on our server | Speech recognition quality depends on the browser |
| Strict eval scorer | Task success alone hid invented dishes and wrong city claims | Lower, more honest numbers |

## Next steps

- Run the evals with the clean prompt on the live server (the eval wording was
  removed from the prompt on 26 December; a test keeps it out).
- Run each eval several times and report the spread, not one number.
- A shared event channel (Postgres `LISTEN/NOTIFY`) so more than one server
  process can run.
- Real payments, and a real delivery partner instead of the simulator.
- Let a user cancel only their own part of a group order.
- More languages for voice and replies (Tamil, Telugu, Kannada).
