// What the chat shows, as a list of items. Live SSE events and saved messages
// (after a page refresh) both become the same items, through applyEvent().
import type { Cart, Order, OrderStatus, Preview, StoredMessage } from "../api.js";
import { newerOrder, statusWord } from "./order-status.js";

export type ToolError = { code: string; message: string; details?: Record<string, unknown> };
export type ToolStatus = "running" | "done" | "blocked";

export type ToolItem = {
  kind: "tool";
  id: string; // the tool call id
  name: string;
  input: Record<string, unknown>;
  status: ToolStatus;
  result?: Record<string, unknown>;
  error?: ToolError;
};

export type ChatItem =
  | { kind: "user"; id: string; text: string; spoken?: boolean } // spoken = sent by voice, shown as heard
  | { kind: "assistant"; id: string; text: string }
  | ToolItem
  | { kind: "preview"; id: string; preview: Preview }
  | { kind: "order"; id: string; order: Order }
  | { kind: "notice"; id: string; tone: "warning" | "danger"; title: string; text: string; reasons: string[] }
  | { kind: "error"; id: string; message: string; canRetry: boolean }
  // A live order update, shown as one short line. Only on this screen: it is
  // never spoken and never sent to Genie, so it can never count as a "yes".
  | { kind: "status"; id: string; orderId: string; status: OrderStatus; text: string };

// One SSE event from POST /api/chat.
export type ChatEvent = { event: string; data: any };

// ---------- Live events ----------

// Returns a new list; never changes the old one (React needs that).
export function applyEvent(items: ChatItem[], { event, data }: ChatEvent): ChatItem[] {
  switch (event) {
    case "text":
      return appendText(items, String(data.delta ?? ""));
    case "tool_call":
      return [...items, { kind: "tool", id: data.id, name: data.name, input: data.input ?? {}, status: "running" }];
    case "tool_result":
      return applyToolResult(items, data);
    default:
      return items; // cart, done and error are handled by use-chat.ts
  }
}

function appendText(items: ChatItem[], delta: string): ChatItem[] {
  const last = items.at(-1);
  if (last?.kind === "assistant") {
    return [...items.slice(0, -1), { ...last, text: last.text + delta }];
  }
  return [...items, { kind: "assistant", id: `text-${items.length}`, text: delta }];
}

function applyToolResult(
  items: ChatItem[],
  data: { id: string; name: string; ok: boolean; result?: any; error?: ToolError },
): ChatItem[] {
  const updated = items.map((item): ChatItem =>
    item.kind === "tool" && item.id === data.id
      ? { ...item, status: data.ok ? "done" : "blocked", result: data.result, error: data.error }
      : item,
  );

  // Genie cancelled or checked an order: update its card, so it never offers
  // "Cancel" on an order that is already cancelled.
  if (data.ok && (data.name === "cancel_order" || data.name === "track_order")) {
    return updated.map((item): ChatItem =>
      item.kind === "order" && item.order.id === data.result?.id
        ? { ...item, order: newerOrder(item.order, data.result) }
        : item,
    );
  }

  // Some results also get their own card or notice.
  if (data.ok && data.name === "preview_order") {
    return [...updated, { kind: "preview", id: `preview-${data.id}`, preview: data.result }];
  }
  if (data.ok && data.name === "place_order") {
    return [...updated, { kind: "order", id: `order-${data.id}`, order: data.result }];
  }
  const notice = !data.ok && data.error ? noticeFor(data.id, data.error) : null;
  return notice ? [...updated, notice] : updated;
}

// Clear notices for the three errors a user must understand.
function noticeFor(id: string, error: ToolError): ChatItem | null {
  const details = error.details ?? {};
  const reasons = Array.isArray(details.reasons) ? details.reasons.map(String) : [];
  if (error.code === "EXTRA_CONFIRMATION_REQUIRED") {
    return {
      kind: "notice",
      id: `notice-${id}`,
      tone: "warning",
      title: "This order needs a second yes",
      text: typeof details.total === "number" ? `The total is Rs ${details.total}.` : "",
      reasons,
    };
  }
  if (error.code === "ALLERGEN_BLOCKED" || error.code === "DIET_BLOCKED") {
    const dish = typeof details.dish_name === "string" ? details.dish_name : "This dish";
    return {
      kind: "notice",
      id: `notice-${id}`,
      tone: "danger",
      title: error.code === "ALLERGEN_BLOCKED" ? "Blocked for your allergies" : "Not in your diet",
      text: `${dish} was not added.`,
      reasons: reasons.length > 0 ? reasons : [error.message],
    };
  }
  return null;
}

// ---------- Saved messages (after a page refresh) ----------

type Part = { type: string; text?: string; toolCallId?: string; toolName?: string; input?: unknown; output?: any };

// Saved AI SDK messages -> the same events the live stream sends -> items.
export function messagesToItems(messages: StoredMessage[]): ChatItem[] {
  let items: ChatItem[] = [];
  messages.forEach((message, index) => {
    const content = message.content as { role?: string; content?: string | Part[] };
    const parts: Part[] =
      typeof content.content === "string" ? [{ type: "text", text: content.content }] : (content.content ?? []);

    if (message.role === "user") {
      const text = parts.map((part) => part.text ?? "").join("");
      items = [...items, { kind: "user", id: `user-${index}`, text }];
      return;
    }

    let startedText = false; // each saved assistant message starts its own text bubble
    for (const part of parts) {
      if (part.type === "text" && part.text) {
        if (!startedText && items.at(-1)?.kind === "assistant") {
          items = [...items, { kind: "assistant", id: `text-${items.length}`, text: "" }];
        }
        items = applyEvent(items, { event: "text", data: { delta: part.text } });
        startedText = true;
      } else if (part.type === "tool-call") {
        items = applyEvent(items, {
          event: "tool_call",
          data: { id: part.toolCallId, name: part.toolName, input: part.input },
        });
      } else if (part.type === "tool-result") {
        items = applyEvent(items, { event: "tool_result", data: savedToolResult(part) });
      }
    }
  });
  return items;
}

// The AI SDK saves tool outputs as { type: "json", value } (or an error type).
function savedToolResult(part: Part) {
  const output = part.output ?? {};
  const value = output.type === "json" ? output.value : null;
  if (value && typeof value === "object" && !("error" in value)) {
    return { id: part.toolCallId, name: part.toolName, ok: true, result: value };
  }
  const error: ToolError = value?.error ?? { code: "TOOL_FAILED", message: "The tool failed." };
  return { id: part.toolCallId, name: part.toolName, ok: false, error };
}

// ---------- Live order status lines ----------

const STATUS_PHRASES: Partial<Record<OrderStatus, string>> = {
  ACCEPTED: "was accepted",
  PREPARING: "is being prepared",
  OUT_FOR_DELIVERY: "is on the way",
  DELIVERED: "was delivered",
  CANCELLED: "was cancelled",
};
const LINE_ORDER: OrderStatus[] = ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"];

// The key that says "this status of this order was already shown".
export const statusKey = (orderId: string, status: string) => `${orderId}:${status}`;

function statusItem(order: { id: string; restaurant: { name: string } }, status: OrderStatus): ChatItem | null {
  const phrase = STATUS_PHRASES[status];
  if (!phrase) return null; // PLACED: the order card already says it
  return {
    kind: "status",
    id: `status-${statusKey(order.id, status)}`,
    orderId: order.id,
    status,
    text: `Your order from ${order.restaurant.name} ${phrase}.`,
  };
}

// A live update of an order. If that order is in this chat: update its card
// and add one line for its status, unless that status was shown before
// (seen holds the keys of every line already shown, also before a refresh).
// Returns the new items and the key to remember (null if no line was added).
export function applyOrderUpdate(
  items: ChatItem[],
  order: Order,
  seen: ReadonlySet<string>,
): { items: ChatItem[]; shownKey: string | null } {
  if (!items.some((item) => item.kind === "order" && item.order.id === order.id)) return { items, shownKey: null };

  const updated = items.map((item): ChatItem =>
    item.kind === "order" && item.order.id === order.id ? { ...item, order: newerOrder(item.order, order) } : item,
  );
  const key = statusKey(order.id, order.status);
  const line = seen.has(key) ? null : statusItem(order, order.status);
  return line ? { items: [...updated, line], shownKey: key } : { items: updated, shownKey: null };
}

// After a page refresh: the lines shown before come back, right after their order card.
export function withSeenStatusLines(items: ChatItem[], seen: ReadonlySet<string>): ChatItem[] {
  return items.flatMap((item) => {
    if (item.kind !== "order") return [item];
    const lines = LINE_ORDER.filter((status) => seen.has(statusKey(item.order.id, status)))
      .map((status) => statusItem(item.order, status))
      .filter((line): line is ChatItem => line !== null);
    return [item, ...lines];
  });
}

// ---------- "Try again" ----------

export const CONTINUE_MESSAGE = "Please continue from where you stopped";

// Tools that change the cart or an order.
const CHANGING_TOOLS = new Set(["add_to_cart", "update_cart_item", "place_order", "cancel_order"]);

// What "Try again" sends. If the failed reply already changed something,
// sending the same message again could do it twice (two dosas instead of one).
export function retryMessage(failedReplyItems: ChatItem[], originalMessage: string): string {
  const changedSomething = failedReplyItems.some(
    (item) => item.kind === "tool" && item.status === "done" && CHANGING_TOOLS.has(item.name),
  );
  return changedSomething ? CONTINUE_MESSAGE : originalMessage;
}

// ---------- Preview buttons ----------

export type PreviewState = "active" | "old" | "used" | "expired" | "changed";

// Only the latest preview can be confirmed, and only while it still matches the cart.
export function previewState(options: {
  preview: Preview;
  isLatest: boolean;
  usedForOrder: boolean; // an order card came after it
  cart: Cart | null;
  now: number;
}): PreviewState {
  const { preview, cart } = options;
  if (!options.isLatest) return "old";
  if (options.usedForOrder) return "used";
  if (Date.parse(preview.expires_at) <= options.now) return "expired";
  if (!cart || !cartMatches(preview, cart)) return "changed";
  return "active";
}

function cartMatches(preview: Preview, cart: Cart): boolean {
  const key = (item: { dish_id: string; quantity: number; unit_price: number }) =>
    `${item.dish_id}:${item.quantity}:${item.unit_price}`;
  const previewItems = preview.items.map(key).sort().join("|");
  const cartItems = cart.items.map(key).sort().join("|");
  return (
    cart.restaurant?.id === preview.restaurant.id &&
    previewItems === cartItems &&
    cart.subtotal + preview.delivery_fee === preview.total
  );
}

// Which preview is the latest, and whether an order came after it.
export function latestPreviewInfo(items: ChatItem[]): { id: string | null; usedForOrder: boolean } {
  let id: string | null = null;
  let usedForOrder = false;
  for (const item of items) {
    if (item.kind === "preview") {
      id = item.id;
      usedForOrder = false;
    } else if (item.kind === "order" && id !== null) {
      usedForOrder = true;
    }
  }
  return { id, usedForOrder };
}

// ---------- Words for the tool trace ----------

const RUNNING: Record<string, string> = {
  search_restaurants: "Searching restaurants",
  get_menu: "Opening the menu",
  add_to_cart: "Adding to cart",
  view_cart: "Checking the cart",
  update_cart_item: "Updating the cart",
  preview_order: "Preparing the order preview",
  place_order: "Placing the order",
  track_order: "Checking the order status",
  cancel_order: "Cancelling the order",
  get_profile: "Reading your profile",
  suggest_dishes: "Finding ideas for right now",
  get_my_usual: "Looking up your usual",
};

const FAILED: Record<string, string> = {
  search_restaurants: "Search did not work",
  get_menu: "Could not open the menu",
  add_to_cart: "Could not add to cart",
  view_cart: "Could not read the cart",
  update_cart_item: "Could not update the cart",
  preview_order: "Could not prepare the preview",
  place_order: "Order not placed",
  track_order: "Could not check the order",
  cancel_order: "Could not cancel the order",
  get_profile: "Could not read your profile",
  suggest_dishes: "Could not find ideas",
  get_my_usual: "Could not find your usual",
};

// "Searched restaurants: 5 found", "Could not add to cart: not safe for your allergies"...
export function toolLabel(item: ToolItem): string {
  if (item.status === "running") return RUNNING[item.name] ?? `Running ${item.name}`;
  if (item.status === "blocked") {
    if (item.error?.code === "USER_NOT_CONFIRMED") return "Waiting for your yes before placing the order";
    const why: Record<string, string> = {
      ALLERGEN_BLOCKED: "not safe for your allergies",
      DIET_BLOCKED: "not in your diet",
      RESTAURANT_CLOSED: "the restaurant is closed",
      CART_HAS_OTHER_RESTAURANT: "the cart has another restaurant's dishes",
      EXTRA_CONFIRMATION_REQUIRED: "needs a second yes",
      OVER_MAX_TOTAL: "the total is above your limit",
    };
    const reason = item.error ? why[item.error.code] : undefined;
    const failed = FAILED[item.name] ?? `${item.name} failed`;
    return reason ? `${failed}: ${reason}` : failed;
  }

  const result = item.result ?? {};
  const dishName = (items: unknown) =>
    (Array.isArray(items) ? items : []).find((line: LineLike) => line.dish_id === item.input.dish_id)?.name ??
    String(item.input.dish_id ?? "a dish");
  switch (item.name) {
    case "search_restaurants":
      return `Searched restaurants: ${searchSummary(result)}`;
    case "get_menu":
      return `Opened the menu: ${(result.restaurant as { name?: string })?.name ?? "restaurant"}`;
    case "add_to_cart":
      return `Added to cart: ${dishName(result.items)}`;
    case "view_cart":
      return `Checked the cart: ${(result.items as unknown[] | undefined)?.length ?? 0} items`;
    case "update_cart_item":
      return item.input.quantity === 0
        ? "Removed a dish from the cart"
        : `Changed quantity: ${dishName(result.items)} x ${String(item.input.quantity)}`;
    case "preview_order":
      return `Prepared the order preview: Rs ${Number(result.total ?? 0)}`;
    case "place_order":
      return "Placed the order";
    case "track_order":
      return `Checked the order: ${statusWord(String(result.status ?? ""))}`;
    case "cancel_order":
      return "Cancelled the order";
    case "get_profile":
      return "Read your profile";
    case "suggest_dishes":
      return `Found ${(result.suggestions as unknown[] | undefined)?.length ?? 0} ideas for right now`;
    case "get_my_usual":
      if (result.kind === "usual") return `Found your usual: ordered ${Number(result.times_ordered)} times`;
      return result.kind === "last_order" ? "Found your last order" : "No past orders yet";
    default:
      return `Used ${item.name}`;
  }
}

type LineLike = { dish_id?: string; name?: string };

type SearchResult = {
  total_restaurants?: number;
  rules_applied?: { diet?: string | null };
  hidden_unsafe_dishes?: { total?: number; because_of_diet?: number; allergens?: string[] };
};

// "5 found". Only when nothing was shown does it say what was hidden and why:
// "0 shown, 7 hidden for peanut allergy". A broad search hiding dishes is no news.
function searchSummary(result: SearchResult): string {
  const hidden = result.hidden_unsafe_dishes ?? {};
  const hiddenCount = hidden.total ?? 0;
  const found = result.total_restaurants ?? 0;
  if (found > 0) return `${found} found`;
  if (hiddenCount === 0) return "nothing matched";

  const allergens = (hidden.allergens ?? []).map((allergen) => allergen.replace(/_/g, " "));
  const allergy = allergens.length > 0 ? `${allergens.join(" and ")} allergy` : null;
  const diet = (hidden.because_of_diet ?? 0) > 0 ? `${result.rules_applied?.diet ?? "your"} diet` : null;
  return `0 shown, ${hiddenCount} hidden for ${[allergy, diet].filter(Boolean).join(" and ")}`;
}

// ---------- Grouping for the screen ----------

// Tool steps that come one after another (one reply's work) are shown as one quiet block.
export type ShownItem = Exclude<ChatItem, ToolItem> | { kind: "steps"; id: string; tools: ToolItem[] };

export function groupItems(items: ChatItem[]): ShownItem[] {
  const shown: ShownItem[] = [];
  for (const item of items) {
    const last = shown.at(-1);
    if (item.kind !== "tool") shown.push(item);
    else if (last?.kind === "steps") last.tools.push(item);
    else shown.push({ kind: "steps", id: `steps-${item.id}`, tools: [item] });
  }
  return shown;
}

// Genie's text in the newest turn (after the last user message), and the id
// of its last text bubble. null when that turn has no text (yet).
export function latestReply(items: ChatItem[]): { id: string; text: string } | null {
  let start = 0;
  items.forEach((item, i) => {
    if (item.kind === "user") start = i + 1;
  });
  const texts = items.slice(start).filter((item) => item.kind === "assistant");
  const last = texts.at(-1);
  return last ? { id: last.id, text: texts.map((item) => item.text).join("\n") } : null;
}
