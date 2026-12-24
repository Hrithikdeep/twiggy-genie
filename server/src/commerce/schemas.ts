// Input schemas for the commerce services. The REST routes use them now and
// the MCP tools will use the same ones later, so the rules live in one place.
import { z } from "zod";
import { DIETS } from "../guardrails/diet.js";

// Query strings arrive as text ("300", "true"); MCP will send real numbers and
// booleans. These helpers accept both. An empty value counts as "not given".
function optionalNumber(schema: z.ZodNumber) {
  return z.preprocess(
    (value) => (value === "" ? undefined : typeof value === "string" ? Number(value) : value),
    schema.optional(),
  );
}

// "peanut, Mustard" (query string) or ["peanut", "Mustard"] (MCP) -> a list.
const optionalTextList = z.preprocess(
  (value) => (typeof value === "string" ? value.split(",").filter((part) => part.trim() !== "") : value),
  z.array(z.string().max(50)).max(30).optional(),
);

const optionalBoolean = z.preprocess(
  (value) => (value === "true" ? true : value === "false" ? false : value === "" ? undefined : value),
  z.boolean().optional(),
);

export const searchSchema = z
  .object({
    text: z.string().trim().max(100).optional(), // dish names only
    restaurant_name: z.string().trim().max(100).optional(),
    cuisine: z.string().trim().max(50).optional(),
    veg: optionalBoolean,
    max_price: optionalNumber(z.number().int().positive()),
    min_rating: optionalNumber(z.number().min(0).max(5)),
    min_spice: optionalNumber(z.number().int().min(0).max(5)),
    max_spice: optionalNumber(z.number().int().min(0).max(5)),
    max_eta: optionalNumber(z.number().int().positive()),
    include_closed: optionalBoolean,
    sort: z.enum(["rating", "price", "eta"]).default("rating"),
    // From what the user says in chat. They can only make the profile rules
    // stricter, never looser (see searchRestaurants).
    diet: z.preprocess((value) => (typeof value === "string" ? value.trim().toLowerCase() : value), z.enum(DIETS).optional()),
    avoid_allergens: optionalTextList,
  })
  .strict();
export type SearchInput = z.infer<typeof searchSchema>;

export const MAX_QUANTITY = 20;

export const addItemSchema = z
  .object({
    dish_id: z.string(),
    quantity: z.number().int().min(1).max(MAX_QUANTITY).default(1),
    replace_cart: z.boolean().default(false),
  })
  .strict();
export type AddItemInput = z.infer<typeof addItemSchema>;

export const setQuantitySchema = z
  .object({
    quantity: z.number().int().min(0).max(MAX_QUANTITY), // 0 removes the item
  })
  .strict();
export type SetQuantityInput = z.infer<typeof setQuantitySchema>;

export const previewSchema = z
  .object({
    max_total: z.number().int().positive().optional(), // for "under 300" requests
  })
  .strict();
export type PreviewInput = z.infer<typeof previewSchema>;

export const placeOrderSchema = z
  .object({
    preview_id: z.string(),
    // Only counts on a second call, after the server asked about a high total.
    confirm_again: z.boolean().default(false),
  })
  .strict();
export type PlaceOrderInput = z.infer<typeof placeOrderSchema>;

// Order and preview ids are UUIDs. A badly formed id is treated as "not found".
export function isUuid(value: string): boolean {
  return z.uuid().safeParse(value).success;
}
