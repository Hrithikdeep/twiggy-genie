// Group orders over HTTP on the test database: per-person rules, links,
// cookies, host-only actions, preview and place, limits, live streams and
// privacy. Each test makes its own host, so tests never share a group.
import { createHash } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { findUserIdByToken } from "../src/auth/tokens.js";
import { stopSimulator } from "../src/commerce/simulator.js";
import { groupStreamCount } from "../src/groups/group-events.js";
import { newUser, pastOrder } from "./commerce-helpers.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
let app: ReturnType<typeof createApp>;
let server: Server;
let baseUrl: string;
let restaurantId: string;
type Dish = { id: string; name: string; price: number; restaurant_id: string; allergens: string[] };
let chicken: Dish; // nonveg
let peanutDish: Dish; // has peanut
let plain: Dish; // veg, no allergens, price above Rs 110

beforeAll(async () => {
  pool = await prepareTestDatabase();
  // Big limits here; the limit tests make their own small app.
  app = createApp(pool, { groups: { joinLimit: 10_000, changeLimit: 10_000, maxStreams: 2, heartbeatMs: 100 } });
  server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const found = await pool.query<{ id: string }>(
    `SELECT r.id FROM restaurants r
     WHERE r.city = 'Bengaluru' AND r.is_open
       AND EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.veg_type = 'nonveg' AND d.allergens = '{}')
       AND EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND 'peanut' = ANY (d.allergens))
       AND EXISTS (SELECT 1 FROM dishes d WHERE d.restaurant_id = r.id AND d.veg_type = 'veg' AND d.allergens = '{}' AND d.price > 110)
     ORDER BY r.id LIMIT 1`,
  );
  restaurantId = found.rows[0].id;
  const pick = async (where: string) =>
    (
      await pool.query<Dish>(
        `SELECT id, name, price, restaurant_id, allergens FROM dishes WHERE restaurant_id = $1 AND ${where} ORDER BY id LIMIT 1`,
        [restaurantId],
      )
    ).rows[0];
  chicken = await pick("veg_type = 'nonveg' AND allergens = '{}'");
  peanutDish = await pick("'peanut' = ANY (allergens)");
  plain = await pick("veg_type = 'veg' AND allergens = '{}' AND price > 110");
}, 120_000);

afterAll(async () => {
  stopSimulator();
  await new Promise((resolve) => server?.close(resolve));
  await pool?.end();
});

// ---------- Helpers ----------

const as = (token: string) => ({
  get: (path: string) => request(app).get(path).set("Authorization", `Bearer ${token}`),
  post: (path: string, body: object = {}) => request(app).post(path).set("Authorization", `Bearer ${token}`).send(body),
  patch: (path: string, body: object) => request(app).patch(path).set("Authorization", `Bearer ${token}`).send(body),
  delete: (path: string) => request(app).delete(path).set("Authorization", `Bearer ${token}`),
});

async function newHost(diet = "veg") {
  const token = await newUser(app, { diet, city: "Bengaluru" });
  const userId = (await findUserIdByToken(pool, token))!;
  return { token, userId, api: as(token) };
}

async function startGroup(host: Awaited<ReturnType<typeof newHost>>) {
  const response = await host.api.post("/api/groups", { restaurant_id: restaurantId, name: "Asha" });
  expect(response.status).toBe(201);
  return { link: response.body.link_token as string, id: response.body.group.id as string };
}

// A friend in their own "browser" (supertest agent keeps the guest cookie).
async function join(link: string, person: { name: string; diet: string; allergens?: string[] }, onApp = app) {
  const agent = request.agent(onApp);
  const response = await agent.post("/api/join").send({ token: link, allergens: [], ...person });
  const cookie = String(response.headers["set-cookie"] ?? "").split(";")[0]; // "tg_guest=..."
  return { agent, response, cookie, memberId: response.body.member_id as number };
}

async function joined(link: string, person: { name: string; diet: string; allergens?: string[] }) {
  const friend = await join(link, person);
  expect(friend.response.status).toBe(201);
  return friend;
}

const addAsGuest = (friend: { agent: request.Agent }, dish: Dish, quantity = 1) =>
  friend.agent.post("/api/guest/items").send({ dish_id: dish.id, quantity });

// Opens a live stream with fetch and collects its events.
async function stream(path: string, headers: Record<string, string>) {
  const abort = new AbortController();
  const response = await fetch(`${baseUrl}${path}`, { headers, signal: abort.signal });
  const events: string[] = [];
  let ended = false;
  if (response.ok) {
    void (async () => {
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let raw = "";
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          raw += decoder.decode(value, { stream: true });
          const blocks = raw.split("\n\n");
          raw = blocks.pop() ?? "";
          for (const block of blocks) events.push(block.match(/^event: (.*)$/m)?.[1] ?? "ping");
        }
      } catch {
        // aborted
      }
      ended = true;
    })();
  }
  const waitFor = async (test: () => boolean) => {
    const end = Date.now() + 5000;
    while (!test()) {
      if (Date.now() > end) throw new Error(`timed out; got ${events.join(",")}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  return { response, events, waitFor, isEnded: () => ended, close: () => abort.abort() };
}

// ---------- Start and links ----------

describe("starting a group and its link", () => {
  it("only a logged-in host can start; the link token is stored only as a hash", async () => {
    expect((await request(app).post("/api/groups").send({ restaurant_id: restaurantId, name: "X" })).status).toBe(401);
    const host = await newHost();
    const group = await startGroup(host);
    expect(group.link.length).toBeGreaterThanOrEqual(40);
    const row = await pool.query("SELECT link_hash FROM group_orders WHERE id = $1", [group.id]);
    expect(row.rows[0].link_hash).toBe(createHash("sha256").update(group.link).digest("hex"));
    // One open group at a time.
    const second = await host.api.post("/api/groups", { restaurant_id: restaurantId, name: "Asha" });
    expect(second.body.code).toBe("GROUP_ALREADY_OPEN");
  });

  it("refuses a restaurant in another city", async () => {
    const host = await newHost();
    const other = await pool.query<{ id: string }>("SELECT id FROM restaurants WHERE city = 'Mumbai' AND is_open LIMIT 1");
    const response = await host.api.post("/api/groups", { restaurant_id: other.rows[0].id, name: "Asha" });
    expect(response.body.code).toBe("WRONG_CITY");
  });

  it("the join token goes in the body only, never in a path", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    expect((await request(app).post(`/api/join/${group.link}`).send({})).status).toBe(404);
    const lookup = await request(app).post("/api/join/lookup").send({ token: group.link });
    expect(lookup.status).toBe(200);
    expect(lookup.body).toMatchObject({ host_name: "Asha", people: 1, max_people: 10, full: false, restaurant: { id: restaurantId } });
  });

  it("wrong, old and expired links get clear errors; a new link stops the old one, joined friends keep working", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const wrong = await request(app).post("/api/join/lookup").send({ token: "x".repeat(43) });
    expect([wrong.status, wrong.body.code]).toEqual([404, "LINK_NOT_VALID"]);

    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    const fresh = await host.api.post(`/api/groups/${group.id}/link`);
    expect(fresh.status).toBe(200);
    const old = await request(app).post("/api/join").send({ token: group.link, name: "Late", diet: "veg" });
    expect(old.body.code).toBe("LINK_NOT_VALID");
    expect((await request(app).post("/api/join/lookup").send({ token: fresh.body.link_token })).status).toBe(200);
    expect((await addAsGuest(friend, plain)).status).toBe(200); // already joined: still fine

    // Expired: nothing can change, for anyone.
    await pool.query("UPDATE group_orders SET expires_at = now() - interval '1 minute' WHERE id = $1", [group.id]);
    const expired = await request(app).post("/api/join/lookup").send({ token: fresh.body.link_token });
    expect([expired.status, expired.body.code]).toEqual([410, "LINK_EXPIRED"]);
    expect((await addAsGuest(friend, plain)).body.code).toBe("GROUP_EXPIRED");
    expect((await host.api.post(`/api/groups/${group.id}/items`, { dish_id: plain.id })).body.code).toBe("GROUP_EXPIRED");
    expect((await host.api.post(`/api/groups/${group.id}/preview`)).body.code).toBe("GROUP_EXPIRED");
  });

  it("names pass through safeName and must not be empty", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "  Ri\u202Eya\n<b>x</b>  ", diet: "veg" });
    const state = await friend.agent.get("/api/guest/state");
    expect(state.body.me.name).toBe("Ri ya <b>x</b>"); // the page shows it as plain text
    const empty = await join(group.link, { name: " \u200B ", diet: "veg" });
    expect(empty.response.body.code).toBe("NAME_REQUIRED");
  });
});

// ---------- Each person's own rules ----------

describe("each dish is checked against the rules of the person it is for", () => {
  it("a non-veg friend may add chicken in a veg host's group; the host may not", async () => {
    const host = await newHost("veg");
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Kabir", diet: "nonveg" });

    expect((await addAsGuest(friend, chicken)).status).toBe(200);
    const hostTry = await host.api.post(`/api/groups/${group.id}/items`, { dish_id: chicken.id });
    expect(hostTry.body.code).toBe("DIET_BLOCKED");
    expect(hostTry.body.error).toMatch(/^For Asha: /);

    // Each menu is marked for its own reader.
    const friendMenu = await friend.agent.get("/api/guest/menu");
    expect(friendMenu.body.dishes.find((d: { id: string }) => d.id === chicken.id).allowed).toBe(true);
    const hostMenu = await host.api.get(`/api/groups/${group.id}/menu`);
    const blocked = hostMenu.body.dishes.find((d: { id: string }) => d.id === chicken.id);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reasons[0]).toContain("your diet is veg");

    // Preview and place: the chicken is the friend's, so it passes.
    const preview = await host.api.post(`/api/groups/${group.id}/preview`);
    expect(preview.status).toBe(201);
    expect(preview.body.items).toEqual([expect.objectContaining({ person: "Kabir", dish_id: chicken.id })]);
  });

  it("a friend with a peanut allergy can't add a peanut dish; a non-veg host with no allergy can", async () => {
    const host = await newHost("nonveg");
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Meera", diet: "nonveg", allergens: ["peanuts"] });

    const blocked = await addAsGuest(friend, peanutDish);
    expect(blocked.body.code).toBe("ALLERGEN_BLOCKED");
    expect(blocked.body.error).toContain("For Meera:");
    expect(blocked.body.error).toContain("peanut");
    const menu = await friend.agent.get("/api/guest/menu");
    const marked = menu.body.dishes.find((d: { id: string }) => d.id === peanutDish.id);
    expect(marked.allowed).toBe(false);
    expect(marked.reasons.join(" ")).toContain("peanut");

    expect((await host.api.post(`/api/groups/${group.id}/items`, { dish_id: peanutDish.id })).status).toBe(200);
  });

  it("checks again at preview and at place: the host's diet changed after the preview", async () => {
    const host = await newHost("nonveg");
    const group = await startGroup(host);
    await host.api.post(`/api/groups/${group.id}/items`, { dish_id: chicken.id });
    const preview = await host.api.post(`/api/groups/${group.id}/preview`);
    expect(preview.status).toBe(201);

    await pool.query("UPDATE users SET diet = 'veg' WHERE id = $1", [host.userId]);
    const place = await host.api.post(`/api/groups/${group.id}/order`, { preview_id: preview.body.preview_id });
    expect(place.body.code).toBe("DIET_BLOCKED");
    expect((await host.api.post(`/api/groups/${group.id}/preview`)).body.code).toBe("DIET_BLOCKED");
    const view = await host.api.get(`/api/groups/${group.id}`);
    expect(view.body.items[0]).toMatchObject({ safe: false });
  });
});

// ---------- Who can do what ----------

describe("access", () => {
  it("a friend changes only their own items; another friend's item looks like no item", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const ravi = await joined(group.link, { name: "Ravi", diet: "veg" });
    const sita = await joined(group.link, { name: "Sita", diet: "veg" });
    const added = await addAsGuest(sita, plain);
    const sitaItem = added.body.items.find((i: { mine: boolean }) => i.mine).id;

    const edit = await ravi.agent.patch(`/api/guest/items/${sitaItem}`).send({ quantity: 5 });
    expect([edit.status, edit.body.code]).toEqual([404, "ITEM_NOT_FOUND"]);
    const remove = await ravi.agent.patch(`/api/guest/items/${sitaItem}`).send({ quantity: 0 });
    expect(remove.status).toBe(404);
    const row = await pool.query("SELECT quantity FROM group_items WHERE id = $1", [sitaItem]);
    expect(row.rows[0].quantity).toBe(1);

    expect((await sita.agent.patch(`/api/guest/items/${sitaItem}`).send({ quantity: 2 })).status).toBe(200);
  });

  it("another group's cookie never reaches this group", async () => {
    const hostA = await newHost();
    const groupA = await startGroup(hostA);
    const hostB = await newHost();
    const groupB = await startGroup(hostB);
    const inA = await joined(groupA.link, { name: "Ravi", diet: "veg" });
    const inB = await joined(groupB.link, { name: "Bela", diet: "veg" });
    const bItem = (await addAsGuest(inB, plain)).body.items[0].id;

    expect((await inA.agent.patch(`/api/guest/items/${bItem}`).send({ quantity: 0 })).status).toBe(404);
    const state = await inA.agent.get("/api/guest/state");
    expect(state.body.members.map((m: { name: string }) => m.name)).toEqual(["Asha", "Ravi"]);
    // A guest cookie is no login: the host's routes stay closed.
    expect((await inA.agent.get(`/api/groups/${groupA.id}`)).status).toBe(401);
    expect((await request(app).get("/api/guest/state").set("Cookie", inA.cookie).set("Authorization", "Bearer x")).status).toBe(200);
  });

  it("host-only actions: other users get 'not found', friends are not logged in", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const stranger = await newHost();
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    await host.api.post(`/api/groups/${group.id}/items`, { dish_id: plain.id });

    for (const [method, path] of [
      ["get", `/api/groups/${group.id}`],
      ["post", `/api/groups/${group.id}/preview`],
      ["post", `/api/groups/${group.id}/order`],
      ["post", `/api/groups/${group.id}/link`],
      ["post", `/api/groups/${group.id}/cancel`],
      ["delete", `/api/groups/${group.id}/members/${friend.memberId}`],
    ] as const) {
      const byStranger = await (method === "get"
        ? stranger.api.get(path)
        : method === "delete"
          ? stranger.api.delete(path)
          : stranger.api.post(path, { preview_id: "00000000-0000-4000-8000-000000000000" }));
      expect([path, byStranger.status]).toEqual([path, 404]);
      const byFriend = await friend.agent[method](path).send({});
      expect([path, byFriend.status]).toEqual([path, 401]);
    }
  });

  it("the host removes any item (but does not change it) and any person; the host can't be removed", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    const itemId = (await addAsGuest(friend, plain)).body.items[0].id;

    const change = await host.api.patch(`/api/groups/${group.id}/items/${itemId}`, { quantity: 4 });
    expect(change.body.code).toBe("ONLY_REMOVE");
    expect((await host.api.patch(`/api/groups/${group.id}/items/${itemId}`, { quantity: 0 })).status).toBe(200);

    const hostMember = (await host.api.get(`/api/groups/${group.id}`)).body.members.find((m: { is_host: boolean }) => m.is_host);
    expect((await host.api.delete(`/api/groups/${group.id}/members/${hostMember.id}`)).body.code).toBe("CANNOT_REMOVE_HOST");
  });

  it("a removed person: their items go, their cookie stops at once, their open page is told and closed", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    await addAsGuest(friend, plain);
    const live = await stream("/api/guest/events", { cookie: friend.cookie });
    await live.waitFor(() => live.events.includes("changed"));
    expect(groupStreamCount(group.id, friend.memberId)).toBe(1);

    const removed = await host.api.delete(`/api/groups/${group.id}/members/${friend.memberId}`);
    expect(removed.status).toBe(200);
    expect(removed.body.items).toEqual([]);

    await live.waitFor(() => live.events.includes("removed") && live.isEnded());
    expect(groupStreamCount(group.id, friend.memberId)).toBe(0);
    const after = await friend.agent.get("/api/guest/state");
    expect([after.status, after.body.code, after.body.error]).toEqual([401, "GUEST_REMOVED", "You were removed from this group."]);
    expect((await addAsGuest(friend, plain)).status).toBe(401);
  });
});

// ---------- Privacy ----------

describe("a friend never reads the host's private data, or other friends' rules", () => {
  it("state, menu, item changes and the order status: names, items and totals only", async () => {
    const host = await newHost("nonveg");
    await pool.query("UPDATE users SET address = '12 Secret Street', allergens = '{soy}' WHERE id = $1", [host.userId]);
    const email = (await pool.query("SELECT email FROM users WHERE id = $1", [host.userId])).rows[0].email;
    const group = await startGroup(host);
    const ravi = await joined(group.link, { name: "Ravi", diet: "jain", allergens: ["shellfish"] });
    const sita = await joined(group.link, { name: "Sita", diet: "eggetarian", allergens: ["tree nut"] });
    await addAsGuest(sita, plain);
    const bodies: string[] = [];
    const keep = async (response: Promise<request.Response> | request.Test) => {
      const r = await response;
      bodies.push(r.text);
      return r;
    };

    const state = await keep(ravi.agent.get("/api/guest/state"));
    for (const member of state.body.members) expect(Object.keys(member).sort()).toEqual(["id", "is_host", "name"]);
    const sitaItem = state.body.items.find((i: { member_name: string }) => i.member_name === "Sita");
    expect(sitaItem.problems).toBeUndefined();
    await keep(ravi.agent.get("/api/guest/menu"));
    await keep(addAsGuest(ravi, plain));
    await keep(request(app).post("/api/join/lookup").send({ token: group.link }));

    // The host orders; friends see the progress, not the address.
    await host.api.post(`/api/groups/${group.id}/items`, { dish_id: chicken.id });
    const preview = await host.api.post(`/api/groups/${group.id}/preview`);
    expect(preview.body.delivery_address).toBe("12 Secret Street"); // the host sees it
    expect((await host.api.post(`/api/groups/${group.id}/order`, { preview_id: preview.body.preview_id })).status).toBe(201);
    const ordered = await keep(ravi.agent.get("/api/guest/state"));
    expect(Object.keys(ordered.body.order).sort()).toEqual(["estimated_delivery_at", "eta_minutes", "history", "status"]);

    const all = bodies.join("\n");
    // The host's address, email and allergy, and Sita's diet and allergy.
    for (const secret of ["12 Secret Street", email, "\"soy\"", "tree_nut", "eggetarian", "delivery_lat", "lat\""]) {
      expect(all.includes(secret), secret).toBe(false);
    }
    // Ravi's own rules are his to see.
    expect(state.body.me).toMatchObject({ diet: "jain", allergens: ["shellfish"] });

    // The guest cookie opens nothing else.
    for (const path of ["/api/profile", "/api/cart", "/api/orders", "/api/usual", "/api/chat/00000000-0000-4000-8000-000000000000"]) {
      expect((await ravi.agent.get(path)).status, path).toBe(401);
    }
  });

  it("the host sees everyone's rules", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    await joined(group.link, { name: "Ravi", diet: "jain", allergens: ["shellfish"] });
    const view = await host.api.get(`/api/groups/${group.id}`);
    expect(view.body.members.find((m: { name: string }) => m.name === "Ravi")).toMatchObject({ diet: "jain", allergens: ["shellfish"] });
  });
});

// ---------- Preview and place ----------

describe("preview and place order", () => {
  it("places the host's order, to the host's address, with everyone's dishes added up", async () => {
    const host = await newHost("nonveg");
    await pool.query("UPDATE users SET address = 'Host Lane 5' WHERE id = $1", [host.userId]);
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    await addAsGuest(friend, plain, 2);
    await host.api.post(`/api/groups/${group.id}/items`, { dish_id: plain.id, quantity: 1 });
    await host.api.post(`/api/groups/${group.id}/items`, { dish_id: chicken.id });

    const preview = await host.api.post(`/api/groups/${group.id}/preview`);
    expect(preview.body).toMatchObject({
      total: plain.price * 3 + chicken.price,
      delivery_address: "Host Lane 5",
      budget_note: "Your personal budget does not apply to group orders.",
    });
    const placed = await host.api.post(`/api/groups/${group.id}/order`, { preview_id: preview.body.preview_id });
    expect(placed.status).toBe(201);
    expect(placed.body).toMatchObject({ status: "ORDERED", order: { status: "PLACED", delivery_address: "Host Lane 5" } });

    const order = await pool.query("SELECT user_id, group_id FROM orders WHERE id = $1", [placed.body.order.id]);
    expect(order.rows[0]).toEqual({ user_id: host.userId, group_id: group.id });
    const items = await pool.query("SELECT dish_id, quantity FROM order_items WHERE order_id = $1 ORDER BY dish_id", [placed.body.order.id]);
    expect(items.rows).toEqual(
      [
        { dish_id: plain.id, quantity: 3 },
        { dish_id: chicken.id, quantity: 1 },
      ].sort((a, b) => a.dish_id.localeCompare(b.dish_id)),
    );
    // The host's Orders page lists it like any order.
    expect((await host.api.get("/api/orders")).body.orders.map((o: { id: string }) => o.id)).toContain(placed.body.order.id);

    // After ordering, nobody can change the list.
    expect((await addAsGuest(friend, plain)).body.code).toBe("GROUP_CLOSED");
    expect((await host.api.post(`/api/groups/${group.id}/preview`)).body.code).toBe("GROUP_CLOSED");
    expect((await request(app).post("/api/join/lookup").send({ token: group.link })).body.code).toBe("GROUP_FINISHED");
  });

  it("a change after the preview cancels it", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    await addAsGuest(friend, plain);
    const preview = await host.api.post(`/api/groups/${group.id}/preview`);
    await addAsGuest(friend, plain); // one more
    const place = await host.api.post(`/api/groups/${group.id}/order`, { preview_id: preview.body.preview_id });
    expect([place.status, place.body.code]).toEqual([409, "GROUP_CHANGED"]);
    // A new person joining is a change too.
    const second = await host.api.post(`/api/groups/${group.id}/preview`);
    await joined(group.link, { name: "Sita", diet: "veg" });
    expect((await host.api.post(`/api/groups/${group.id}/order`, { preview_id: second.body.preview_id })).body.code).toBe("GROUP_CHANGED");
  });

  it("group and cart previews never mix", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    await host.api.post(`/api/groups/${group.id}/items`, { dish_id: plain.id });
    const groupPreview = await host.api.post(`/api/groups/${group.id}/preview`);
    const asCart = await host.api.post("/api/orders", { preview_id: groupPreview.body.preview_id });
    expect(asCart.body.code).toBe("PREVIEW_NOT_FOUND");

    await host.api.post("/api/cart/items", { dish_id: plain.id });
    const cartPreview = await host.api.post("/api/orders/preview");
    const asGroup = await host.api.post(`/api/groups/${group.id}/order`, { preview_id: cartPreview.body.preview_id });
    expect(asGroup.body.code).toBe("PREVIEW_NOT_FOUND");
  });

  it("two place requests at once make exactly one order", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    await host.api.post(`/api/groups/${group.id}/items`, { dish_id: plain.id });
    const preview = await host.api.post(`/api/groups/${group.id}/preview`);
    const [a, b] = await Promise.all([
      host.api.post(`/api/groups/${group.id}/order`, { preview_id: preview.body.preview_id }),
      host.api.post(`/api/groups/${group.id}/order`, { preview_id: preview.body.preview_id }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    const count = await pool.query("SELECT count(*)::int AS n FROM orders WHERE group_id = $1", [group.id]);
    expect(count.rows[0].n).toBe(1);
  });

  it("above Rs 2000 needs a second yes; the host's personal budget does not apply", async () => {
    const host = await newHost();
    await pool.query("UPDATE users SET default_budget = 300 WHERE id = $1", [host.userId]);
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    await addAsGuest(friend, plain, 2); // above 300, below 2000

    const small = await host.api.post(`/api/groups/${group.id}/preview`);
    expect(small.body.total).toBeGreaterThan(300);
    expect(small.body).toMatchObject({ needs_extra_confirmation: false, extra_confirmation_reasons: [] });

    await addAsGuest(friend, plain, Math.ceil(2001 / plain.price) - 2);
    const big = await host.api.post(`/api/groups/${group.id}/preview`);
    expect(big.body.total).toBeGreaterThan(2000);
    expect(big.body.extra_confirmation_reasons).toEqual([`The total Rs ${big.body.total} is above Rs 2000.`]);

    const first = await host.api.post(`/api/groups/${group.id}/order`, { preview_id: big.body.preview_id, confirm_again: true });
    expect(first.body.code).toBe("EXTRA_CONFIRMATION_REQUIRED"); // the first call never skips the question
    const second = await host.api.post(`/api/groups/${group.id}/order`, { preview_id: big.body.preview_id, confirm_again: true });
    expect(second.status).toBe(201);
  });

  it("cancelling the group closes the list", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    expect((await host.api.post(`/api/groups/${group.id}/cancel`)).body.status).toBe("CANCELLED");
    expect((await addAsGuest(friend, plain)).body.code).toBe("GROUP_CLOSED");
    expect((await request(app).post("/api/join/lookup").send({ token: group.link })).body.code).toBe("GROUP_FINISHED");
    // A new group can start now.
    expect((await host.api.post("/api/groups", { restaurant_id: restaurantId, name: "Asha" })).status).toBe(201);
  });
});

// ---------- Limits ----------

describe("limits", () => {
  it("at most 10 people", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    for (let i = 1; i <= 9; i += 1) await joined(group.link, { name: `Friend ${i}`, diet: "veg" });
    expect((await request(app).post("/api/join/lookup").send({ token: group.link })).body).toMatchObject({ people: 10, full: true });
    const eleventh = await join(group.link, { name: "Late", diet: "veg" });
    expect([eleventh.response.status, eleventh.response.body.code]).toEqual([409, "GROUP_FULL"]);
  });

  it("one dish is at most 20 for the whole group", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    await addAsGuest(friend, plain, 15);
    const tooMany = await host.api.post(`/api/groups/${group.id}/items`, { dish_id: plain.id, quantity: 6 });
    expect(tooMany.body.code).toBe("QUANTITY_LIMIT");
    expect((await host.api.post(`/api/groups/${group.id}/items`, { dish_id: plain.id, quantity: 5 })).status).toBe(200);
    expect((await addAsGuest(friend, plain, 21)).status).toBe(400); // zod: 1 to 20
  });

  it("rate limits on joining and on adding", async () => {
    const small = createApp(pool, { groups: { joinLimit: 2, changeLimit: 2 } });
    const token = await newUser(small, { diet: "veg", city: "Bengaluru" });
    const started = await request(small).post("/api/groups").set("Authorization", `Bearer ${token}`).send({ restaurant_id: restaurantId, name: "Asha" });
    const link = started.body.link_token;
    const a = await join(link, { name: "A", diet: "veg" }, small);
    await join(link, { name: "B", diet: "veg" }, small);
    expect((await join(link, { name: "C", diet: "veg" }, small)).response.status).toBe(429);

    expect((await addAsGuest(a, plain)).status).toBe(200);
    expect((await addAsGuest(a, plain)).status).toBe(200);
    expect((await addAsGuest(a, plain)).status).toBe(429);
  });

  it("open live pages are limited per friend and per host, and cleaned up on close", async () => {
    const host = await newHost();
    const group = await startGroup(host);
    const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
    const one = await stream("/api/guest/events", { cookie: friend.cookie });
    const two = await stream("/api/guest/events", { cookie: friend.cookie });
    await one.waitFor(() => one.events.includes("changed"));
    await two.waitFor(() => two.events.includes("changed"));
    const three = await stream("/api/guest/events", { cookie: friend.cookie });
    expect(three.response.status).toBe(429); // the test app allows 2

    // The host's pages have their own count.
    const hostOne = await stream(`/api/groups/${group.id}/events`, { authorization: `Bearer ${host.token}` });
    await hostOne.waitFor(() => hostOne.events.includes("changed"));
    // A friend's change reaches the host's page.
    const before = hostOne.events.filter((e) => e === "changed").length;
    await addAsGuest(friend, plain);
    await hostOne.waitFor(() => hostOne.events.filter((e) => e === "changed").length > before);

    one.close();
    await two.waitFor(() => groupStreamCount(group.id, friend.memberId) === 1);
    two.close();
    hostOne.close();
    await two.waitFor(() => groupStreamCount(group.id, friend.memberId) === 0 && groupStreamCount(group.id, null) === 0);
  });
});

// ---------- Your usual ----------

describe("your usual", () => {
  it("group orders never count, so friends' dishes never become the host's usual", async () => {
    const host = await newHost("nonveg");
    const usualDish = { id: "D0001", name: "x", price: 343, restaurant_id: "R001" };
    await pastOrder(pool, host.userId, [{ dish: usualDish, quantity: 1 }], { daysAgo: 5 });
    await pastOrder(pool, host.userId, [{ dish: usualDish, quantity: 1 }], { daysAgo: 4 });
    const before = (await host.api.get("/api/usual")).body;
    expect(before).toMatchObject({ kind: "usual", times_ordered: 2, items: [{ dish_id: "D0001" }] });

    // Three group orders where a friend orders the same dish each time.
    for (let i = 0; i < 3; i += 1) {
      const group = await startGroup(host);
      const friend = await joined(group.link, { name: "Ravi", diet: "veg" });
      await addAsGuest(friend, plain);
      const preview = await host.api.post(`/api/groups/${group.id}/preview`);
      expect((await host.api.post(`/api/groups/${group.id}/order`, { preview_id: preview.body.preview_id })).status).toBe(201);
    }
    expect((await host.api.get("/api/usual")).body).toEqual(before);
  });
});
