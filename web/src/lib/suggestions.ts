// Small pure helpers for the suggestion cards on the empty chat.
import { indiaMinutes } from "../../../server/src/suggest/moment.js";
import type { DishIdea, Usual } from "../api.js";

// A greeting for the time of day in India (the app is for Indian cities).
export function greetingFor(now: Date): string {
  const hour = Math.floor(indiaMinutes(now) / 60);
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 23) return "Good evening";
  return "Up late?";
}

// The chat message a card sends. Full name, restaurant AND price, because the
// same name can have several prices in one restaurant. It is a normal message,
// so Genie still shows a preview and waits for a yes.
export function orderMessage(idea: DishIdea): string {
  return `Order ${idea.name} from ${idea.restaurant.name} for Rs ${idea.price}`;
}

// The message the "Your usual" card sends (a normal message, so the preview
// and the yes still come). A usual names its one dish exactly. A last order can
// have several items, so it asks for the whole order again; Genie adds all of
// them with their quantities. null when there is nothing to offer right now.
export function usualMessage(usual: Usual): string | null {
  if (usual.kind === "none" || !usual.available) return null;
  if (usual.kind === "last_order") return "Order my last order again";
  const dish = usual.items[0];
  return `Order my usual: ${dish.name} from ${usual.restaurant.name} for Rs ${dish.price}`;
}
