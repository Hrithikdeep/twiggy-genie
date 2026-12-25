// The "Example" on the landing page. Every value comes from a real run on our
// data: Genie, for a veg user with a peanut allergy in Bengaluru, was asked
// "something spicy and veg under 300, no peanuts". Its search found 12
// restaurants (60 dishes), it added D2114, and the preview below is what
// preview_order returned. The reply text is Genie's reply from that run.
import type { Cart, Preview } from "../api.js";
import type { ToolItem } from "./chat-items.js";

export const EXAMPLE_MESSAGE = "something spicy and veg under 300, no peanuts";

const dosa = { dish_id: "D2114", name: "Mysore Masala Dosa (Regular)", quantity: 1, unit_price: 272, line_total: 272 };

export const EXAMPLE_TOOLS: ToolItem[] = [
  {
    kind: "tool",
    id: "example-search",
    name: "search_restaurants",
    input: { veg: true, min_spice: 3, max_price: 300, avoid_allergens: ["peanut"] },
    status: "done",
    result: { total_restaurants: 12, total_dishes: 60 },
  },
  {
    kind: "tool",
    id: "example-add",
    name: "add_to_cart",
    input: { dish_id: "D2114", quantity: 1 },
    status: "done",
    result: { items: [dosa] },
  },
  {
    kind: "tool",
    id: "example-preview",
    name: "preview_order",
    input: { max_total: 300 },
    status: "done",
    result: { total: 272 },
  },
];

export const EXAMPLE_REPLY =
  "Picked spicy Mysore Masala Dosa from Sweet Corner 85. Total is Rs 272 (ETA 17 mins). " +
  "Alternative: Kadai Paneer from Tadka Cafe 73. Should I place the order?";

export const EXAMPLE_PREVIEW: Preview = {
  confirmation_id: "example",
  expires_at: "2999-01-01T00:00:00Z", // never expires, so the card looks as it did live
  restaurant: { id: "R085", name: "Sweet Corner 85" },
  items: [dosa],
  subtotal: 272,
  delivery_fee: 0,
  total: 272,
  delivery_address: "Demo address, Indiranagar, Bengaluru",
  eta_minutes: 17,
  needs_extra_confirmation: false,
  extra_confirmation_reasons: [],
  warnings: [],
};

// The cart at that moment, so the preview card shows its buttons.
export const EXAMPLE_CART: Cart = {
  restaurant: { id: "R085", name: "Sweet Corner 85", city: "Bengaluru", is_open: true },
  items: [dosa],
  subtotal: 272,
  eta_minutes: 17,
  version: 1,
  warnings: [],
};
