// Input and output schemas for the MCP tools.
//
// Input: z.object drops unknown fields instead of failing, so a field the tool
// doesn't know (like a delivery_address) never reaches a service.
// Ids are plain strings: a badly formed id gets our own error from the
// service (PREVIEW_NOT_FOUND, ORDER_NOT_FOUND...), not a schema error.
//
// Output: z.looseObject. It checks the fields we promise but allows extra ones,
// and tells clients so (additionalProperties: {}). With z.object the published
// JSON Schema says additionalProperties: false, and a client could reject a
// place_order result for a new field AFTER the order was already created.
// The tests check strictly, so an unexpected field is still caught there.
import { z } from "zod";
import { DIETS } from "../guardrails/diet.js";
import { MAX_QUANTITY } from "../commerce/schemas.js";

// The cuisines in our data (data/restaurants.json). A test checks this list.
export const CUISINES = [
  "Biryani",
  "Chinese",
  "Desserts",
  "Healthy",
  "North Indian",
  "Seafood",
  "South Indian",
  "Street Food",
] as const;

const SPICE = "Spice goes from 0 (not spicy) to 5 (very spicy).";

// ---------- Inputs ----------

// Diet and allergies the user said in chat. Search, menu and cart tools take
// them. They can only make the profile rules stricter, never looser.
const chatRules = {
  diet: z
    .enum(DIETS)
    .optional()
    .describe("A diet the user said in chat. It can only be stricter than the profile diet, never looser."),
  avoid_allergens: z
    .array(z.string().max(50))
    .max(30)
    .optional()
    .describe('Extra allergens the user said in chat, e.g. ["peanut"]. Added to the profile allergens.'),
};

export const searchInput = z.object({
  text: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe(
      'Words in the DISH NAME only, e.g. "paneer biryani" or "dosa". Every word must match. ' +
        'It does not search cuisines: for "Chinese food" use cuisine instead. Never put a taste, mood or meal here ' +
        '("light", "spicy", "lunch", "dinner"): use max_spice, min_spice, veg, max_price or sort instead. ' +
        'Write dish names in English, even when the user wrote Hindi ("पाव भाजी" -> "pav bhaji").',
    ),
  restaurant_name: z.string().trim().max(100).optional().describe("Words in the restaurant name, e.g. \"dosa junction\"."),
  cuisine: z
    .string()
    .trim()
    .max(50)
    .optional()
    .describe(`One of: ${CUISINES.join(", ")}. Use it for requests like "Chinese food" or "something South Indian".`),
  veg: z.boolean().optional().describe("true = only vegetarian dishes."),
  max_price: z.number().int().positive().optional().describe("Highest price of one dish, in rupees."),
  min_rating: z.number().min(0).max(5).optional().describe("Lowest restaurant rating, from 0 to 5."),
  min_spice: z.number().int().min(0).max(5).optional().describe(`Lowest spice level. ${SPICE}`),
  max_spice: z.number().int().min(0).max(5).optional().describe(`Highest spice level. ${SPICE}`),
  max_eta: z.number().int().positive().optional().describe("Longest delivery time in minutes (cooking + travel)."),
  include_closed: z.boolean().optional().describe("true = also list closed restaurants. They can't take orders."),
  sort: z.enum(["rating", "price", "eta"]).default("rating").describe("Best rating first, cheapest first or fastest first."),
  ...chatRules,
});

export const menuInput = z.object({
  restaurant_id: z.string().describe('Restaurant id from search_restaurants, e.g. "R001".'),
  ...chatRules,
});

export const addToCartInput = z.object({
  dish_id: z.string().describe('Dish id from search_restaurants or get_menu, e.g. "D0001".'),
  quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1).describe(`How many to add, 1 to ${MAX_QUANTITY}.`),
  replace_cart: z
    .boolean()
    .default(false)
    .describe("true = empty a cart from another restaurant first. Only after the user agrees."),
  ...chatRules,
});

export const updateCartItemInput = z.object({
  dish_id: z.string().describe("Dish id of an item already in the cart."),
  quantity: z.number().int().min(0).max(MAX_QUANTITY).describe(`New quantity, 0 to ${MAX_QUANTITY}. 0 removes the dish.`),
  ...chatRules,
});

export const previewInput = z.object({
  max_total: z
    .number()
    .int()
    .positive()
    .optional()
    .describe('The user\'s limit in rupees, e.g. 300 for "under 300". The preview fails if the total is higher.'),
});

export const placeOrderInput = z.object({
  confirmation_id: z.string().describe("confirmation_id from preview_order. Works once, for 10 minutes."),
  confirm_again: z
    .boolean()
    .default(false)
    .describe("true only after EXTRA_CONFIRMATION_REQUIRED, when the user said yes to the total a second time."),
});

export const trackOrderInput = z.object({
  order_id: z.string().optional().describe("Order id. Leave it out to track the newest order."),
});

export const cancelOrderInput = z.object({
  order_id: z.string().describe("Order id from place_order or track_order."),
});

export const noInput = z.object({});

export const suggestInput = z.object({ ...chatRules });

export const usualInput = z.object({ ...chatRules });

// ---------- Outputs ----------

const strings = z.array(z.string());

const searchDish = z.looseObject({
  id: z.string(),
  name: z.string(),
  veg_type: z.string(),
  jain_friendly: z.boolean(),
  spice_level: z.number(),
  allergens: strings,
  price: z.number(),
  prep_minutes: z.number(),
  rating: z.number(),
  eta_minutes: z.number(),
});

export const searchOutput = z.looseObject({
  city: z.string(),
  sort: z.string(),
  rules_applied: z.looseObject({ diet: z.enum(DIETS).nullable(), allergens: strings }),
  total_restaurants: z.number(),
  total_dishes: z.number(),
  hidden_unsafe_dishes: z.looseObject({
    total: z.number(),
    because_of_diet: z.number(),
    because_of_allergens: z.number(),
    allergens: strings, // which of the user's allergens hid dishes
  }),
  hidden_message: z.string().optional(), // left out when dishes were found and none hidden
  warnings: strings,
  restaurants: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      cuisine: z.string(),
      rating: z.number(),
      is_open: z.boolean(),
      open_hours: z.string(),
      price_band: z.number(),
      distance_km: z.number(),
      travel_minutes: z.number(),
      matching_dishes: z.number(),
      cheapest_price: z.number(),
      fastest_eta_minutes: z.number(),
      dishes: z.array(searchDish),
    }),
  ),
  // Filled only when nothing was shown: real, safe dishes to offer instead.
  suggestions: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      restaurant: z.looseObject({ id: z.string(), name: z.string() }),
      price: z.number(),
      eta_minutes: z.number(),
      within_limits: z.boolean(), // false = over the asked price or max_eta
    }),
  ),
});

export const menuOutput = z.looseObject({
  restaurant: z.looseObject({
    id: z.string(),
    name: z.string(),
    city: z.string(),
    cuisine: z.string(),
    rating: z.number(),
    is_open: z.boolean(),
    open_hours: z.string(),
    price_band: z.number(),
    in_your_city: z.boolean().nullable(),
    travel_minutes: z.number().nullable(),
  }),
  warnings: strings,
  dishes: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      veg_type: z.string(),
      jain_friendly: z.boolean(),
      spice_level: z.number(),
      allergens: strings,
      price: z.number(),
      prep_minutes: z.number(),
      rating: z.number(),
      eta_minutes: z.number().nullable(),
      allowed: z.boolean(),
      reasons: strings,
    }),
  ),
});

const lineItem = z.looseObject({
  dish_id: z.string(),
  name: z.string(),
  quantity: z.number(),
  unit_price: z.number(),
  line_total: z.number(),
});

export const cartOutput = z.looseObject({
  restaurant: z.looseObject({ id: z.string(), name: z.string(), city: z.string(), is_open: z.boolean() }).nullable(),
  items: z.array(lineItem),
  subtotal: z.number(),
  eta_minutes: z.number().nullable(),
  version: z.number(),
  warnings: strings,
});

export const previewOutput = z.looseObject({
  confirmation_id: z.string(),
  expires_at: z.string(),
  restaurant: z.looseObject({ id: z.string(), name: z.string() }),
  items: z.array(lineItem),
  subtotal: z.number(),
  delivery_fee: z.number(),
  total: z.number(),
  delivery_address: z.string().nullable(),
  prep_minutes: z.number(),
  travel_minutes: z.number(),
  eta_minutes: z.number(),
  needs_extra_confirmation: z.boolean(),
  extra_confirmation_reasons: strings,
  warnings: strings,
});

export const orderOutput = z.looseObject({
  id: z.string(),
  status: z.string(),
  can_cancel: z.boolean(),
  restaurant: z.looseObject({ id: z.string(), name: z.string() }),
  items: z.array(
    z.looseObject({
      dish_id: z.string(),
      dish_name: z.string(),
      unit_price: z.number(),
      quantity: z.number(),
      line_total: z.number(),
    }),
  ),
  total: z.number(),
  delivery_address: z.string().nullable(),
  eta_minutes: z.number(),
  created_at: z.string(),
  estimated_delivery_at: z.string(),
  history: z.array(z.looseObject({ status: z.string(), changed_at: z.string() })),
});

export const profileOutput = z.looseObject({
  city: z.string().nullable(),
  address: z.string().nullable(),
  diet: z.enum(DIETS).nullable(),
  allergens: strings,
  default_budget: z.number().nullable(),
  cuisines_in_your_city: strings, // cuisines that open restaurants in the user's city really have
});

// Loose like the other outputs: a field added later never breaks a client.
// The tests check it strictly.
export const suggestOutput = z.looseObject({
  city: z.string(),
  local_time: z.string(), // "19:05", India time
  meal: z.enum(["breakfast", "lunch", "evening snack", "dinner", "late night"]),
  weather: z
    .looseObject({
      kind: z.enum(["rain", "hot", "cold", "normal"]),
      temperature_c: z.number(),
      feels_like_c: z.number(),
      source: z.string(),
    })
    .nullable(), // null = the weather service failed: the ideas use only the time
  suggestions: z.array(
    z.looseObject({
      id: z.string(),
      name: z.string(),
      veg_type: z.string(),
      restaurant: z.looseObject({ id: z.string(), name: z.string() }),
      cuisine: z.string(),
      price: z.number(),
      eta_minutes: z.number(),
      reason: z.string(),
      fits_the_moment: z.boolean(), // false = just a top-rated safe dish, not chosen for the time or weather
    }),
  ),
});

export const usualOutput = z.looseObject({
  kind: z.enum(["usual", "last_order", "none"]), // last_order is NOT a usual: say so
  message: z.string().optional(), // only for "none"
  times_ordered: z.number().nullable().optional(), // only a usual has a count
  note: z.string().optional(),
  last_ordered_at: z.string().optional(),
  restaurant: z.looseObject({ id: z.string(), name: z.string() }).optional(),
  items: z
    .array(
      z.looseObject({
        dish_id: z.string(),
        name: z.string(),
        quantity: z.number(),
        price: z.number(), // today's price
        line_total: z.number(),
      }),
    )
    .optional(),
  total: z.number().optional(),
  available: z.boolean().optional(), // false = it cannot be ordered right now
  problems: z.array(z.string()).optional(), // the true reasons when not available
});
