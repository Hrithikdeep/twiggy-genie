// The one file that talks to the server. Every request uses the session cookie.

// ---------- Types (the shapes the server sends) ----------

export type Diet = "jain" | "veg" | "eggetarian" | "nonveg";
export const DIETS: { value: Diet; label: string }[] = [
  { value: "veg", label: "Veg" },
  { value: "jain", label: "Jain" },
  { value: "eggetarian", label: "Eggetarian" },
  { value: "nonveg", label: "Non-veg" },
];
// Same list as the server (server/src/profile/normalise.ts).
export const CITIES = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];

// GET /api/suggestions: dish ideas for right now.
export type DishIdea = {
  id: string;
  name: string;
  veg_type: string;
  restaurant: { id: string; name: string };
  cuisine: string;
  price: number;
  eta_minutes: number;
  reason: string;
  fits_the_moment: boolean;
};
export type Suggestions = {
  city: string;
  local_time: string;
  meal: string;
  weather: { kind: string; temperature_c: number; feels_like_c: number; source: string } | null;
  suggestions: DishIdea[];
};

// ---------- Group orders ----------

export type GroupStatus = "OPEN" | "ORDERED" | "CANCELLED";
export type GroupItem = {
  id: number;
  member_id: number;
  member_name: string;
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
};
// What the host sees: everyone's rules too.
export type HostGroup = {
  id: string;
  status: GroupStatus;
  expired: boolean;
  expires_at: string;
  version: number;
  restaurant: { id: string; name: string };
  max_people: number;
  members: { id: number; name: string; is_host: boolean; diet: Diet | null; allergens: string[] }[];
  items: (GroupItem & { safe: boolean; problems: string[] })[];
  total: number;
  order: Order | null;
};
// What a friend sees: names, items and totals only.
export type GuestGroup = {
  group_id: string;
  status: GroupStatus;
  expired: boolean;
  expires_at: string;
  version: number;
  restaurant: { id: string; name: string };
  max_people: number;
  me: { id: number; name: string; diet: Diet; allergens: string[] };
  members: { id: number; name: string; is_host: boolean }[];
  items: (GroupItem & { mine: boolean; problems?: string[] })[];
  total: number;
  order: { status: OrderStatus; history: Order["history"]; eta_minutes: number; estimated_delivery_at: string } | null;
};
export type GroupMenu = {
  dishes: { id: string; name: string; veg_type: string; spice_level: number; price: number; allowed: boolean; reasons: string[] }[];
};
export type GroupLink = {
  group_id: string;
  restaurant: { id: string; name: string };
  host_name: string;
  people: number;
  max_people: number;
  full: boolean;
  expires_at: string;
};
export type GroupPreview = {
  preview_id: string;
  expires_at: string;
  restaurant: { id: string; name: string };
  items: { person: string; dish_id: string; name: string; quantity: number; unit_price: number; line_total: number }[];
  total: number;
  delivery_address: string | null;
  eta_minutes: number;
  needs_extra_confirmation: boolean;
  extra_confirmation_reasons: string[];
  budget_note: string;
};

// GET /api/usual: the user's usual (a dish ordered at least twice) or last order.
export type UsualItem = { dish_id: string; name: string; quantity: number; price: number; line_total: number };
export type Usual =
  | { kind: "none"; message: string }
  | {
      kind: "usual" | "last_order";
      times_ordered: number | null;
      note: string;
      last_ordered_at: string;
      restaurant: { id: string; name: string };
      items: UsualItem[];
      total: number;
      available: boolean;
      problems: string[];
    };

export type Profile = {
  email: string;
  address: string | null;
  city: string | null;
  diet: Diet | null;
  allergens: string[];
  default_budget: number | null;
};

export type LineItem = { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number };

export type Cart = {
  restaurant: { id: string; name: string; city: string; is_open: boolean } | null;
  items: LineItem[];
  subtotal: number;
  eta_minutes: number | null;
  version: number;
  warnings: string[];
};

export type Preview = {
  confirmation_id: string;
  expires_at: string;
  restaurant: { id: string; name: string };
  items: LineItem[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  delivery_address: string | null;
  eta_minutes: number;
  needs_extra_confirmation: boolean;
  extra_confirmation_reasons: string[];
  warnings: string[];
};

export type OrderStatus = "PLACED" | "ACCEPTED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";

export type Order = {
  id: string;
  status: OrderStatus;
  can_cancel: boolean;
  restaurant: { id: string; name: string };
  items: { dish_id: string; dish_name: string; unit_price: number; quantity: number; line_total: number }[];
  total: number;
  delivery_address: string | null;
  eta_minutes: number;
  created_at: string;
  estimated_delivery_at: string;
  history: { status: OrderStatus; changed_at: string }[];
};

export type OrderSummary = {
  id: string;
  status: OrderStatus;
  restaurant_name: string;
  total: number;
  created_at: string;
};

// A stored chat message (an AI SDK model message).
export type StoredMessage = { turn: number; role: string; content: unknown; created_at: string };

export type Conversation = {
  id: string;
  diet: Diet | null;
  avoid_allergens: string[];
  messages: StoredMessage[];
};

// ---------- Errors ----------

export class ApiError extends Error {
  status: number; // 0 = no network
  code?: string;
  retryAfterSeconds?: number;

  constructor(status: number, message: string, code?: string, retryAfterSeconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// App.tsx sets this, so any 401 sends the user back to the login page.
let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

// Words for people, not codes.
export function friendlyMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Please try again.";
  if (error.status === 0) return "You seem to be offline. Check your connection and try again.";
  if (error.status === 401) return "Please log in again.";
  if (error.code === "CHAT_BUSY") return "Genie is still answering your last message. Please wait a moment.";
  // The server's message names the raw status ("This order is CANCELLED ..."): say it plainly.
  if (error.code === "CANNOT_CANCEL") return "This order can no longer be cancelled.";
  if (error.status === 429) {
    const minutes = Math.max(1, Math.ceil((error.retryAfterSeconds ?? 60) / 60));
    return `Too many requests. Please wait about ${minutes} minute${minutes === 1 ? "" : "s"} and try again.`;
  }
  if (error.status >= 500) return "The server had a problem. Please try again.";
  return error.message;
}

// Turns a failed response into an ApiError. Reads { error, code } or zod's { issues }.
// logoutOn401: false for a friend's group calls. Their 401 ("you were removed")
// must never log out a Twiggy account open in the same browser.
export async function errorFromResponse(response: Response, logoutOn401 = true): Promise<ApiError> {
  let message = `Request failed (${response.status}).`;
  let code: string | undefined;
  try {
    const body = await response.json();
    message = body.issues?.[0]?.message ?? body.error ?? message;
    code = body.code;
  } catch {
    // not JSON
  }
  const retryAfter = Number(response.headers.get("retry-after")) || undefined;
  if (response.status === 401 && logoutOn401) onUnauthorized();
  return new ApiError(response.status, message, code, retryAfter);
}

// fetch, but a network failure becomes ApiError(0) instead of a TypeError.
export async function send(path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(path, { credentials: "same-origin", ...init });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error; // Stop button
    throw new ApiError(0, "No network");
  }
}

async function request<T>(method: string, path: string, body?: unknown, logoutOn401 = true): Promise<T> {
  const response = await send(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw await errorFromResponse(response, logoutOn401);
  return (await response.json()) as T;
}

// ---------- Endpoints ----------

export const api = {
  signup: (email: string, password: string) => request("POST", "/api/auth/signup", { email, password }),
  login: (email: string, password: string) => request("POST", "/api/auth/login", { email, password }),
  demo: () => request("POST", "/api/auth/demo"),
  logout: () => request("POST", "/api/auth/logout"),

  profile: () => request<Profile>("GET", "/api/profile"),
  saveProfile: (profile: {
    address?: string;
    city: string;
    diet: Diet;
    allergens: string[];
    default_budget?: number;
  }) => request<Profile>("PUT", "/api/profile", profile),

  cart: () => request<Cart>("GET", "/api/cart"),
  setQuantity: (dishId: string, quantity: number) =>
    request<Cart>("PUT", `/api/cart/items/${encodeURIComponent(dishId)}`, { quantity }),

  orders: () => request<{ orders: OrderSummary[] }>("GET", "/api/orders"),
  order: (id: string) => request<Order>("GET", `/api/orders/${encodeURIComponent(id)}`),
  cancelOrder: (id: string) => request<Order>("POST", `/api/orders/${encodeURIComponent(id)}/cancel`),

  conversation: (id: string) => request<Conversation>("GET", `/api/chat/${encodeURIComponent(id)}`),
  suggestions: () => request<Suggestions>("GET", "/api/suggestions"),
  usual: () => request<Usual>("GET", "/api/usual"),
  // Group orders, the host's side (logged in).
  groupRestaurants: () =>
    request<{ city: string; restaurants: { id: string; name: string; cuisine: string; rating: number }[] }>("GET", "/api/groups/restaurants"),
  currentGroup: () => request<{ group: HostGroup | null }>("GET", "/api/groups/current"),
  hostGroup: (id: string) => request<HostGroup>("GET", `/api/groups/${encodeURIComponent(id)}`),
  startGroup: (restaurantId: string, name: string) =>
    request<{ link_token: string; group: HostGroup }>("POST", "/api/groups", { restaurant_id: restaurantId, name }),
  newGroupLink: (id: string) => request<{ link_token: string; group: HostGroup }>("POST", `/api/groups/${encodeURIComponent(id)}/link`),
  hostMenu: (id: string) => request<GroupMenu>("GET", `/api/groups/${encodeURIComponent(id)}/menu`),
  hostAddItem: (id: string, dishId: string) =>
    request<HostGroup>("POST", `/api/groups/${encodeURIComponent(id)}/items`, { dish_id: dishId, quantity: 1 }),
  hostSetItem: (id: string, itemId: number, quantity: number) =>
    request<HostGroup>("PATCH", `/api/groups/${encodeURIComponent(id)}/items/${itemId}`, { quantity }),
  removePerson: (id: string, memberId: number) =>
    request<HostGroup>("DELETE", `/api/groups/${encodeURIComponent(id)}/members/${memberId}`),
  previewGroup: (id: string) => request<GroupPreview>("POST", `/api/groups/${encodeURIComponent(id)}/preview`),
  placeGroup: (id: string, previewId: string, confirmAgain: boolean) =>
    request<HostGroup>("POST", `/api/groups/${encodeURIComponent(id)}/order`, { preview_id: previewId, confirm_again: confirmAgain }),
  cancelGroup: (id: string) => request<HostGroup>("POST", `/api/groups/${encodeURIComponent(id)}/cancel`),

  // Group orders, a friend's side: no account, their own group cookie. The link
  // token goes in the body, never in a path. A 401 here never logs anyone out.
  lookupGroupLink: (token: string) => request<GroupLink>("POST", "/api/join/lookup", { token }, false),
  joinGroup: (body: { token: string; name: string; diet: Diet; allergens: string[] }) =>
    request<{ group_id: string; member_id: number }>("POST", "/api/join", body, false),
  guestState: () => request<GuestGroup>("GET", "/api/guest/state", undefined, false),
  guestMenu: () => request<GroupMenu>("GET", "/api/guest/menu", undefined, false),
  guestAddItem: (dishId: string) => request<GuestGroup>("POST", "/api/guest/items", { dish_id: dishId, quantity: 1 }, false),
  guestSetItem: (itemId: number, quantity: number) =>
    request<GuestGroup>("PATCH", `/api/guest/items/${itemId}`, { quantity }, false),

  createToken: () => request<{ token: string; expires_at: string }>("POST", "/api/tokens"),

  // Genie's latest reply of this conversation as mp3 (read by Sarvam). We send
  // only the conversation id: the server picks the text, so this is no free speech service.
  speak: async (conversationId: string, signal: AbortSignal) => {
    const response = await send("/api/voice/speak", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ conversation_id: conversationId }),
      signal,
    });
    if (!response.ok) throw await errorFromResponse(response);
    return response.blob();
  },

  // The chat answer is a stream, so this returns the raw response (see use-chat.ts).
  chat: async (body: { conversation_id?: string; message: string }, signal: AbortSignal) => {
    const response = await send("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) throw await errorFromResponse(response);
    return response;
  },
};
