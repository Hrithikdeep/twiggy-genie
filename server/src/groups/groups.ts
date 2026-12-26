// Group orders. A logged-in host starts one for one open restaurant in their
// city and shares a link. Friends join without an account and add dishes.
// Only the host previews and places it: it is the host's order, to the
// host's address. Every dish is checked against the rules of the person it
// is for (not the host's), when added, at preview and at place order.
// The preview and place checks are the SAME functions normal orders use.
import { randomBytes } from "node:crypto";
import type pg from "pg";
import { hashToken } from "../auth/tokens.js";
import { getUserRules, requireUserLocation } from "../commerce/location.js";
import { readOrder } from "../commerce/order-read.js";
import {
  askAgainError,
  assertStillOpen,
  claimPreviewAndCreateOrder,
  insertPreview,
  lockPreview,
  type PlaceResult,
  previewNotFound,
  restaurantForPreview,
  secondConfirmation,
} from "../commerce/orders.js";
import { isUuid, MAX_QUANTITY } from "../commerce/schemas.js";
import { travelMinutesBetween } from "../commerce/eta.js";
import { ensureSimulatorRunning } from "../commerce/simulator.js";
import type { Db } from "../db/transaction.js";
import { withTransaction } from "../db/transaction.js";
import { assertDietSet, type BlockReason, checkDish, type SafetyRules } from "../guardrails/dish-safety.js";
import type { Diet } from "../guardrails/diet.js";
import { extraConfirmationReasons } from "../guardrails/money.js";
import { safeName } from "../guardrails/sanitize.js";
import { HttpError } from "../http/errors.js";
import { normaliseAllergens } from "../profile/normalise.js";
import { closeMemberStreams, publishGroup } from "./group-events.js";

export const LINK_HOURS = 3;
export const MAX_PEOPLE = 10;
export const MAX_NAME = 30;
const DELIVERY_FEE = 0;
const BUDGET_NOTE = "Your personal budget does not apply to group orders.";

// Who is asking: the host (a logged-in user) or a friend (a group member).
export type Actor = { kind: "host"; userId: number } | { kind: "guest"; memberId: number };

type GroupRow = {
  id: string;
  host_user_id: number;
  restaurant_id: string;
  status: "OPEN" | "ORDERED" | "CANCELLED";
  version: number;
  order_id: string | null;
  expires_at: Date;
  expired: boolean;
};

type Member = { id: number; name: string; is_host: boolean; diet: Diet | null; allergens: string[] };

const GROUP_COLUMNS = "id, host_user_id, restaurant_id, status, version, order_id, expires_at, expires_at <= now() AS expired";

// ---------- Small helpers ----------

const groupNotFound = () => new HttpError(404, "No group order with this id.", "GROUP_NOT_FOUND");

function newSecret(): string {
  return randomBytes(32).toString("base64url"); // 32 random bytes, URL-safe text
}

// Locks the group until the transaction ends: every change to one group runs
// one after the other (the 10-people limit, two place requests at once...).
async function lockGroup(client: pg.PoolClient, groupId: string): Promise<GroupRow> {
  const result = await client.query<GroupRow>(`SELECT ${GROUP_COLUMNS} FROM group_orders WHERE id = $1 FOR UPDATE`, [groupId]);
  if (!result.rows[0]) throw groupNotFound();
  return result.rows[0];
}

// The host's own group, locked. Another user's group looks like no group.
async function lockHostGroup(client: pg.PoolClient, userId: number, groupId: string): Promise<GroupRow> {
  if (!isUuid(groupId)) throw groupNotFound();
  const group = await lockGroup(client, groupId);
  if (group.host_user_id !== userId) throw groupNotFound();
  return group;
}

// After ordering, cancelling or expiry, nobody can change the list.
function assertChangeable(group: GroupRow): void {
  if (group.status === "ORDERED") throw new HttpError(409, "This group has already ordered. The list can't change.", "GROUP_CLOSED");
  if (group.status === "CANCELLED") throw new HttpError(409, "This group order was cancelled.", "GROUP_CLOSED");
  if (group.expired) {
    throw new HttpError(410, `This group order has expired (it lasts ${LINK_HOURS} hours).`, "GROUP_EXPIRED");
  }
}

// Every change adds 1 to the version, so an older preview can't be used.
async function bumpVersion(client: pg.PoolClient, groupId: string): Promise<number> {
  const result = await client.query<{ version: number }>(
    "UPDATE group_orders SET version = version + 1 WHERE id = $1 RETURNING version",
    [groupId],
  );
  return result.rows[0].version;
}

// The rules of the person a dish is for. The host's come from the profile,
// read now, so a profile change counts at once. A friend's are their own.
async function rulesFor(db: Db, member: Member, hostUserId: number): Promise<SafetyRules> {
  if (!member.is_host) return { diet: member.diet, allergens: member.allergens };
  const profile = await getUserRules(db, hostUserId);
  return { diet: profile.diet, allergens: profile.allergens };
}

// The check's messages say "your allergies". In a group they must say whose.
function forPerson(name: string, reasons: BlockReason[]): string {
  return `For ${name}: ${reasons.map((reason) => reason.message.replace(/\byour\b/g, "their")).join(" ")}`;
}

function assertSafeFor(member: Member, dish: DishFields, rules: SafetyRules): void {
  assertDietSet(rules);
  const { allowed, reasons } = checkDish(dish, rules);
  if (!allowed) {
    throw new HttpError(409, forPerson(member.name, reasons), reasons[0].code, {
      dish_id: dish.id,
      dish_name: safeName(dish.name),
      person: member.name,
    });
  }
}

type DishFields = { id: string; name: string; veg_type: string; jain_friendly: boolean; allergens: string[] };

async function memberById(db: Db, groupId: string, memberId: number): Promise<Member | null> {
  const result = await db.query<Member>(
    "SELECT id, name, is_host, diet, allergens FROM group_members WHERE id = $1 AND group_id = $2",
    [memberId, groupId],
  );
  return result.rows[0] ?? null;
}

// After the commit: open pages fetch their view again.
function announce(groupId: string, version: number) {
  publishGroup(groupId, version);
}

// ---------- Views ----------

type ItemRow = DishFields & {
  item_id: number;
  member_id: number;
  member_name: string;
  is_host: boolean;
  member_diet: Diet | null;
  member_allergens: string[];
  quantity: number;
  price: number;
  prep_minutes: number;
};

async function groupItems(db: Db, groupId: string): Promise<ItemRow[]> {
  const result = await db.query<ItemRow>(
    `SELECT gi.id AS item_id, gi.member_id, m.name AS member_name, m.is_host,
            m.diet AS member_diet, m.allergens AS member_allergens, gi.quantity,
            d.id, d.name, d.veg_type, d.jain_friendly, d.allergens, d.price, d.prep_minutes
     FROM group_items gi
     JOIN group_members m ON m.id = gi.member_id
     JOIN dishes d ON d.id = gi.dish_id
     WHERE gi.group_id = $1
     ORDER BY m.id, d.id`,
    [groupId],
  );
  return result.rows;
}

async function groupBasics(db: Db, groupId: string) {
  const result = await db.query<GroupRow & { restaurant_name: string }>(
    `SELECT g.id, g.host_user_id, g.restaurant_id, g.status, g.version, g.order_id, g.expires_at,
            g.expires_at <= now() AS expired, r.name AS restaurant_name
     FROM group_orders g JOIN restaurants r ON r.id = g.restaurant_id
     WHERE g.id = $1`,
    [groupId],
  );
  return result.rows[0];
}

async function membersOf(db: Db, groupId: string): Promise<Member[]> {
  const result = await db.query<Member>(
    "SELECT id, name, is_host, diet, allergens FROM group_members WHERE group_id = $1 ORDER BY id",
    [groupId],
  );
  return result.rows;
}

// What the HOST sees: everyone's rules, and whether each item is still safe.
export async function hostView(db: Db, groupId: string) {
  const group = await groupBasics(db, groupId);
  const hostRules = await getUserRules(db, group.host_user_id);
  const members = await membersOf(db, groupId);
  const rulesOf = (member: { is_host: boolean; diet: Diet | null; allergens: string[] }): SafetyRules =>
    member.is_host ? { diet: hostRules.diet, allergens: hostRules.allergens } : { diet: member.diet, allergens: member.allergens };
  const items = await groupItems(db, groupId);
  return {
    id: group.id,
    status: group.status,
    expired: group.expired,
    expires_at: group.expires_at,
    version: group.version,
    restaurant: { id: group.restaurant_id, name: safeName(group.restaurant_name) },
    max_people: MAX_PEOPLE,
    members: members.map((member) => ({ id: member.id, name: member.name, is_host: member.is_host, ...rulesOf(member) })),
    items: items.map((item) => {
      const safety = checkDish(item, rulesOf({ is_host: item.is_host, diet: item.member_diet, allergens: item.member_allergens }));
      return {
        id: item.item_id,
        member_id: item.member_id,
        member_name: item.member_name,
        dish_id: item.id,
        name: safeName(item.name),
        quantity: item.quantity,
        unit_price: item.price,
        line_total: item.price * item.quantity,
        safe: safety.allowed,
        problems: safety.allowed ? [] : [forPerson(item.member_name, safety.reasons)],
      };
    }),
    total: items.reduce((sum, item) => sum + item.price * item.quantity, 0) + DELIVERY_FEE,
    order: group.order_id ? await readOrder(db, group.host_user_id, group.order_id) : null,
  };
}

// What a FRIEND sees: names, items and totals only. Never anyone else's diet
// or allergies, never the host's address, profile, chat, cart or other orders.
export async function guestView(db: Db, memberId: number) {
  const meResult = await db.query<Member & { group_id: string }>(
    "SELECT id, group_id, name, is_host, diet, allergens FROM group_members WHERE id = $1",
    [memberId],
  );
  const me = meResult.rows[0];
  const group = await groupBasics(db, me.group_id);
  const members = await membersOf(db, me.group_id);
  const items = await groupItems(db, me.group_id);

  // Only the order's progress: no address, no items list from the host's order.
  let order = null;
  if (group.order_id) {
    const full = await readOrder(db, group.host_user_id, group.order_id);
    order = {
      status: full.status,
      history: full.history,
      eta_minutes: full.eta_minutes,
      estimated_delivery_at: full.estimated_delivery_at,
    };
  }

  return {
    group_id: group.id, // so the page can tell if a link is for this same group
    status: group.status,
    expired: group.expired,
    expires_at: group.expires_at,
    version: group.version,
    restaurant: { id: group.restaurant_id, name: safeName(group.restaurant_name) },
    max_people: MAX_PEOPLE,
    me: { id: me.id, name: me.name, diet: me.diet, allergens: me.allergens },
    members: members.map((member) => ({ id: member.id, name: member.name, is_host: member.is_host })),
    items: items.map((item) => {
      const mine = item.member_id === me.id;
      // A problem says which allergy, so only the person's own items get it.
      const safety = mine ? checkDish(item, { diet: me.diet, allergens: me.allergens }) : null;
      return {
        id: item.item_id,
        member_id: item.member_id,
        member_name: item.member_name,
        mine,
        dish_id: item.id,
        name: safeName(item.name),
        quantity: item.quantity,
        unit_price: item.price,
        line_total: item.price * item.quantity,
        ...(safety && !safety.allowed ? { problems: safety.reasons.map((reason) => reason.message) } : {}),
      };
    }),
    total: items.reduce((sum, item) => sum + item.price * item.quantity, 0) + DELIVERY_FEE,
    order,
  };
}

// The restaurant's menu, each dish marked for ONE person: allowed or blocked and why.
async function menuFor(db: Db, restaurantId: string, rules: SafetyRules) {
  const result = await db.query<DishFields & { price: number; spice_level: number }>(
    `SELECT id, name, veg_type, jain_friendly, allergens, price, spice_level
     FROM dishes WHERE restaurant_id = $1 ORDER BY name, id`,
    [restaurantId],
  );
  return {
    dishes: result.rows.map((dish) => {
      const safety = checkDish(dish, rules);
      return {
        id: dish.id,
        name: safeName(dish.name),
        veg_type: dish.veg_type,
        spice_level: dish.spice_level,
        price: dish.price,
        allowed: safety.allowed,
        reasons: safety.reasons.map((reason) => reason.message),
      };
    }),
  };
}

// ---------- Host: start, link, view, menu, cancel ----------

export async function startGroup(pool: pg.Pool, userId: number, input: { restaurant_id: string; name: string }) {
  const token = newSecret();
  const groupId = await withTransaction(pool, async (client) => {
    const user = await requireUserLocation(client, userId);
    const exists = await client.query("SELECT 1 FROM restaurants WHERE id = $1", [input.restaurant_id]);
    if (exists.rows.length === 0) {
      throw new HttpError(404, `Restaurant ${input.restaurant_id} does not exist`, "RESTAURANT_NOT_FOUND");
    }
    // Same check as a normal preview: open, and in the host's delivery city.
    await restaurantForPreview(client, input.restaurant_id, user);

    // An expired group no longer blocks a new one.
    await client.query(
      "UPDATE group_orders SET status = 'CANCELLED' WHERE host_user_id = $1 AND status = 'OPEN' AND expires_at <= now()",
      [userId],
    );
    const open = await client.query("SELECT 1 FROM group_orders WHERE host_user_id = $1 AND status = 'OPEN'", [userId]);
    if (open.rows.length > 0) {
      throw new HttpError(409, "You already have an open group order. Finish or cancel it first.", "GROUP_ALREADY_OPEN");
    }

    const group = await client.query<{ id: string }>(
      `INSERT INTO group_orders (host_user_id, restaurant_id, link_hash, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(hours => $4)) RETURNING id`,
      [userId, input.restaurant_id, hashToken(token), LINK_HOURS],
    );
    await client.query("INSERT INTO group_members (group_id, name, is_host) VALUES ($1, $2, true)", [
      group.rows[0].id,
      cleanName(input.name),
    ]);
    return group.rows[0].id;
  });
  return { link_token: token, group: await hostView(pool, groupId) };
}

// A new link. The old one stops at once: only the newest hash is stored.
// Friends who already joined keep working (their cookie, not the link).
export async function newLink(pool: pg.Pool, userId: number, groupId: string) {
  const token = newSecret();
  const version = await withTransaction(pool, async (client) => {
    const group = await lockHostGroup(client, userId, groupId);
    assertChangeable(group);
    await client.query(
      "UPDATE group_orders SET link_hash = $2, expires_at = now() + make_interval(hours => $3) WHERE id = $1",
      [groupId, hashToken(token), LINK_HOURS],
    );
    return bumpVersion(client, groupId);
  });
  announce(groupId, version);
  return { link_token: token, group: await hostView(pool, groupId) };
}

// The host's newest group (open or finished), or null.
export async function currentGroup(db: Db, userId: number) {
  const result = await db.query<{ id: string }>(
    "SELECT id FROM group_orders WHERE host_user_id = $1 ORDER BY created_at DESC LIMIT 1",
    [userId],
  );
  return { group: result.rows[0] ? await hostView(db, result.rows[0].id) : null };
}

// Checks that this group is the host's (for read-only routes like the view).
export async function assertHost(db: Db, userId: number, groupId: string): Promise<void> {
  if (!isUuid(groupId)) throw groupNotFound();
  const result = await db.query("SELECT 1 FROM group_orders WHERE id = $1 AND host_user_id = $2", [groupId, userId]);
  if (result.rows.length === 0) throw groupNotFound();
}

export async function hostMenu(db: Db, userId: number, groupId: string) {
  await assertHost(db, userId, groupId);
  const group = await groupBasics(db, groupId);
  const rules = await getUserRules(db, userId);
  return menuFor(db, group.restaurant_id, { diet: rules.diet, allergens: rules.allergens });
}

export async function cancelGroup(pool: pg.Pool, userId: number, groupId: string) {
  const version = await withTransaction(pool, async (client) => {
    const group = await lockHostGroup(client, userId, groupId);
    assertChangeable(group);
    await client.query("UPDATE group_orders SET status = 'CANCELLED' WHERE id = $1", [groupId]);
    return bumpVersion(client, groupId);
  });
  announce(groupId, version);
  return hostView(pool, groupId);
}

// The host removes a person. Their items go too, and their cookie stops at once
// (the member row, which holds the cookie's hash, is deleted).
export async function removeMember(pool: pg.Pool, userId: number, groupId: string, memberId: number) {
  const version = await withTransaction(pool, async (client) => {
    const group = await lockHostGroup(client, userId, groupId);
    assertChangeable(group);
    const member = await memberById(client, groupId, memberId);
    if (!member) throw new HttpError(404, "No such person in this group.", "MEMBER_NOT_FOUND");
    if (member.is_host) throw new HttpError(400, "The host can't be removed. Cancel the group instead.", "CANNOT_REMOVE_HOST");
    await client.query("DELETE FROM group_members WHERE id = $1", [memberId]);
    return bumpVersion(client, groupId);
  });
  closeMemberStreams(groupId, memberId);
  announce(groupId, version);
  return hostView(pool, groupId);
}

// ---------- Friends: look up a link, join, view, menu ----------

export function cleanName(name: string): string {
  const cleaned = safeName(name, MAX_NAME);
  if (cleaned === "") throw new HttpError(400, "Please enter a name.", "NAME_REQUIRED");
  return cleaned;
}

// The group behind a link token, with clear errors for a wrong, old or
// expired link, a finished group or a full group.
async function groupForLink(db: Db, token: string, lock: boolean) {
  const result = await db.query<GroupRow & { restaurant_name: string; host_name: string; people: number }>(
    `SELECT g.id, g.host_user_id, g.restaurant_id, g.status, g.version, g.order_id, g.expires_at,
            g.expires_at <= now() AS expired, r.name AS restaurant_name,
            (SELECT name FROM group_members WHERE group_id = g.id AND is_host) AS host_name,
            (SELECT count(*)::int FROM group_members WHERE group_id = g.id) AS people
     FROM group_orders g JOIN restaurants r ON r.id = g.restaurant_id
     WHERE g.link_hash = $1
     ${lock ? "FOR UPDATE OF g" : ""}`,
    [hashToken(token)],
  );
  const group = result.rows[0];
  if (!group) {
    throw new HttpError(404, "This link is not valid. It may have been replaced by a newer one: ask the host.", "LINK_NOT_VALID");
  }
  if (group.status !== "OPEN") {
    throw new HttpError(409, "This group order is finished. Nothing can be added any more.", "GROUP_FINISHED");
  }
  if (group.expired) throw new HttpError(410, "This link has expired. Ask the host for a new one.", "LINK_EXPIRED");
  return group;
}

export async function lookupLink(db: Db, token: string) {
  const group = await groupForLink(db, token, false);
  return {
    group_id: group.id,
    restaurant: { id: group.restaurant_id, name: safeName(group.restaurant_name) },
    host_name: group.host_name,
    people: group.people,
    max_people: MAX_PEOPLE,
    full: group.people >= MAX_PEOPLE,
    expires_at: group.expires_at,
  };
}

// Returns the new member and the secret for their cookie (only its hash is stored).
export async function joinGroup(pool: pg.Pool, input: { token: string; name: string; diet: Diet; allergens: string[] }) {
  const secret = newSecret();
  const name = cleanName(input.name);
  const { groupId, memberId, version } = await withTransaction(pool, async (client) => {
    const group = await groupForLink(client, input.token, true); // locked: the people count can't race
    if (group.people >= MAX_PEOPLE) {
      throw new HttpError(409, `This group is full (${MAX_PEOPLE} people).`, "GROUP_FULL");
    }
    const member = await client.query<{ id: number }>(
      `INSERT INTO group_members (group_id, name, diet, allergens, session_hash)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [group.id, name, input.diet, normaliseAllergens(input.allergens), hashToken(secret)],
    );
    return { groupId: group.id, memberId: member.rows[0].id, version: await bumpVersion(client, group.id) };
  });
  announce(groupId, version);
  return { secret, group_id: groupId, member_id: memberId };
}

// The member behind a friend's cookie. null = no such member (never joined,
// or removed by the host).
export async function memberForCookie(db: Db, secret: string): Promise<{ id: number; group_id: string } | null> {
  const result = await db.query<{ id: number; group_id: string }>(
    "SELECT id, group_id FROM group_members WHERE session_hash = $1",
    [hashToken(secret)],
  );
  return result.rows[0] ?? null;
}

export async function guestMenu(db: Db, memberId: number) {
  const result = await db.query<{ restaurant_id: string; diet: Diet; allergens: string[] }>(
    `SELECT g.restaurant_id, m.diet, m.allergens
     FROM group_members m JOIN group_orders g ON g.id = m.group_id WHERE m.id = $1`,
    [memberId],
  );
  const row = result.rows[0];
  return menuFor(db, row.restaurant_id, { diet: row.diet, allergens: row.allergens });
}

// ---------- Items (host and friends) ----------

// Adds a dish for the person asking (the host for themselves, a friend for
// themselves). Checked against THAT person's rules.
export async function addGroupItem(pool: pg.Pool, actor: Actor, groupId: string, input: { dish_id: string; quantity: number }) {
  const version = await withTransaction(pool, async (client) => {
    const group = actor.kind === "host" ? await lockHostGroup(client, actor.userId, groupId) : await lockGroup(client, groupId);
    assertChangeable(group);
    const member = await actingMember(client, actor, groupId);

    const dishResult = await client.query<DishFields & { is_open: boolean; restaurant_name: string }>(
      `SELECT d.id, d.name, d.veg_type, d.jain_friendly, d.allergens, r.is_open, r.name AS restaurant_name
       FROM dishes d JOIN restaurants r ON r.id = d.restaurant_id
       WHERE d.id = $1 AND d.restaurant_id = $2`,
      [input.dish_id, group.restaurant_id],
    );
    const dish = dishResult.rows[0];
    if (!dish) throw new HttpError(404, "This dish is not on this restaurant's menu.", "DISH_NOT_FOUND");
    assertSafeFor(member, dish, await rulesFor(client, member, group.host_user_id));
    if (!dish.is_open) {
      throw new HttpError(409, `${safeName(dish.restaurant_name)} is closed right now, so its dishes can't be added.`, "RESTAURANT_CLOSED");
    }

    const mine = await client.query<{ quantity: number }>(
      "SELECT quantity FROM group_items WHERE member_id = $1 AND dish_id = $2",
      [member.id, dish.id],
    );
    await assertDishTotal(client, groupId, dish.id, input.quantity);
    const newQuantity = (mine.rows[0]?.quantity ?? 0) + input.quantity;
    await client.query(
      `INSERT INTO group_items (group_id, member_id, dish_id, restaurant_id, quantity) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (member_id, dish_id) DO UPDATE SET quantity = EXCLUDED.quantity`,
      [groupId, member.id, dish.id, group.restaurant_id, newQuantity],
    );
    return bumpVersion(client, groupId);
  });
  announce(groupId, version);
}

// Sets an item's quantity (0 removes it). A friend: only their own items.
// The host: their own items, and may remove (0) anyone's item.
export async function setGroupItem(pool: pg.Pool, actor: Actor, groupId: string, itemId: number, quantity: number) {
  const version = await withTransaction(pool, async (client) => {
    const group = actor.kind === "host" ? await lockHostGroup(client, actor.userId, groupId) : await lockGroup(client, groupId);
    assertChangeable(group);
    const me = await actingMember(client, actor, groupId);

    const itemResult = await client.query<DishFields & { member_id: number; quantity: number }>(
      `SELECT gi.member_id, gi.quantity, d.id, d.name, d.veg_type, d.jain_friendly, d.allergens
       FROM group_items gi JOIN dishes d ON d.id = gi.dish_id
       WHERE gi.id = $1 AND gi.group_id = $2`,
      [itemId, groupId],
    );
    const item = itemResult.rows[0];
    // Someone else's item looks exactly like no item to a friend.
    if (!item || (actor.kind === "guest" && item.member_id !== me.id)) {
      throw new HttpError(404, "No such item in your list.", "ITEM_NOT_FOUND");
    }
    if (item.member_id !== me.id && quantity !== 0) {
      throw new HttpError(403, "You can remove someone else's item, but not change it.", "ONLY_REMOVE");
    }

    if (quantity === 0) {
      await client.query("DELETE FROM group_items WHERE id = $1", [itemId]);
    } else {
      // Asking for more is checked again; less is always fine.
      if (quantity > item.quantity) {
        assertSafeFor(me, item, await rulesFor(client, me, group.host_user_id));
        await assertDishTotal(client, groupId, item.id, quantity - item.quantity);
      }
      await client.query("UPDATE group_items SET quantity = $2 WHERE id = $1", [itemId, quantity]);
    }
    return bumpVersion(client, groupId);
  });
  announce(groupId, version);
}

// The member the actor is. A friend must belong to THIS group.
async function actingMember(client: pg.PoolClient, actor: Actor, groupId: string): Promise<Member> {
  if (actor.kind === "host") {
    const result = await client.query<Member>(
      "SELECT id, name, is_host, diet, allergens FROM group_members WHERE group_id = $1 AND is_host",
      [groupId],
    );
    return result.rows[0];
  }
  const member = await memberById(client, groupId, actor.memberId);
  if (!member) throw groupNotFound();
  return member;
}

// The order lists each dish once, so one dish can be at most MAX_QUANTITY
// for the whole group (the same limit as a normal cart).
async function assertDishTotal(client: pg.PoolClient, groupId: string, dishId: string, adding: number): Promise<void> {
  const result = await client.query<{ total: number }>(
    "SELECT coalesce(sum(quantity), 0)::int AS total FROM group_items WHERE group_id = $1 AND dish_id = $2",
    [groupId, dishId],
  );
  if (result.rows[0].total + adding > MAX_QUANTITY) {
    throw new HttpError(
      400,
      `One dish can be at most ${MAX_QUANTITY} for the whole group. The group already has ${result.rows[0].total}.`,
      "QUANTITY_LIMIT",
    );
  }
}

// ---------- Preview and place (host only) ----------

// Every item, checked again against the rules of the person it is for NOW.
async function assertAllSafe(client: pg.PoolClient, group: GroupRow, items: ItemRow[]): Promise<void> {
  for (const item of items) {
    const member: Member = {
      id: item.member_id,
      name: item.member_name,
      is_host: item.is_host,
      diet: item.member_diet,
      allergens: item.member_allergens,
    };
    assertSafeFor(member, item, await rulesFor(client, member, group.host_user_id));
  }
}

const totalOf = (items: ItemRow[]) => items.reduce((sum, item) => sum + item.price * item.quantity, 0) + DELIVERY_FEE;

export async function previewGroup(pool: pg.Pool, userId: number, groupId: string) {
  return withTransaction(pool, async (client) => {
    const group = await lockHostGroup(client, userId, groupId);
    assertChangeable(group);
    // The address comes only from the host's profile.
    const user = await requireUserLocation(client, userId);
    const items = await groupItems(client, groupId);
    if (items.length === 0) throw new HttpError(400, "The group list is empty. Add dishes first.", "GROUP_EMPTY");

    const restaurant = await restaurantForPreview(client, group.restaurant_id, user);
    await assertAllSafe(client, group, items);

    const total = totalOf(items);
    // The host's personal budget does not apply: only the Rs 2000 rule.
    const extraReasons = extraConfirmationReasons(total, null);
    const prepMinutes = Math.max(...items.map((item) => item.prep_minutes));
    const travelMinutes = travelMinutesBetween(restaurant, user);
    const inserted = await insertPreview(client, {
      userId,
      cartId: null,
      groupId,
      version: group.version,
      restaurantId: restaurant.id,
      total,
      user,
      prepMinutes,
      travelMinutes,
    });

    return {
      preview_id: inserted.id,
      expires_at: inserted.expires_at,
      restaurant: { id: restaurant.id, name: restaurant.name },
      items: items.map((item) => ({
        person: item.member_name,
        dish_id: item.id,
        name: safeName(item.name),
        quantity: item.quantity,
        unit_price: item.price,
        line_total: item.price * item.quantity,
      })),
      subtotal: total - DELIVERY_FEE,
      delivery_fee: DELIVERY_FEE,
      total,
      delivery_address: user.address,
      eta_minutes: prepMinutes + travelMinutes,
      needs_extra_confirmation: extraReasons.length > 0,
      extra_confirmation_reasons: extraReasons,
      budget_note: BUDGET_NOTE,
    };
  });
}

export async function placeGroupOrder(
  pool: pg.Pool,
  userId: number,
  groupId: string,
  input: { preview_id: string; confirm_again?: boolean },
) {
  if (!isUuid(input.preview_id)) throw previewNotFound();

  const result = await withTransaction(pool, async (client): Promise<PlaceResult & { version?: number }> => {
    // The group lock comes first: a second place request waits here, then
    // sees ORDERED (or a used preview) and stops.
    const group = await lockHostGroup(client, userId, groupId);
    assertChangeable(group);
    const preview = await lockPreview(client, input.preview_id, userId, groupId);
    if (group.version !== preview.cart_version) {
      throw new HttpError(409, "The group list changed after this preview. Create a new preview and confirm again.", "GROUP_CHANGED");
    }
    await assertStillOpen(client, preview.restaurant_id);

    const items = await groupItems(client, groupId);
    if (totalOf(items) !== preview.total) {
      throw new HttpError(409, "Prices changed since the preview. Create a new preview and confirm again.", "PRICES_CHANGED");
    }
    // Safety again: anyone's rules (the host's profile) may have changed.
    await assertAllSafe(client, group, items);

    const askAgain = await secondConfirmation(client, preview, extraConfirmationReasons(preview.total, null), input.confirm_again);
    if (askAgain) return { askAgain };

    const orderId = await claimPreviewAndCreateOrder(client, preview.id, groupId);
    // The order lists each dish once, with everyone's quantities added up.
    await client.query(
      `INSERT INTO order_items (order_id, dish_id, dish_name, unit_price, quantity)
       SELECT $1, d.id, d.name, d.price, sum(gi.quantity)
       FROM group_items gi JOIN dishes d ON d.id = gi.dish_id
       WHERE gi.group_id = $2
       GROUP BY d.id, d.name, d.price`,
      [orderId, groupId],
    );
    await client.query("UPDATE group_orders SET status = 'ORDERED', order_id = $2 WHERE id = $1", [groupId, orderId]);
    return { orderId, version: await bumpVersion(client, groupId) };
  });

  if ("askAgain" in result) throw askAgainError(result.askAgain);
  ensureSimulatorRunning(pool);
  announce(groupId, result.version!);
  return hostView(pool, groupId);
}

// The restaurants a host can start a group with: open, in their city.
export async function restaurantChoices(db: Db, userId: number) {
  const user = await requireUserLocation(db, userId);
  const result = await db.query<{ id: string; name: string; cuisine: string; rating: number }>(
    "SELECT id, name, cuisine, rating FROM restaurants WHERE city = $1 AND is_open ORDER BY name, id",
    [user.city],
  );
  return { city: user.city, restaurants: result.rows.map((row) => ({ ...row, name: safeName(row.name) })) };
}
