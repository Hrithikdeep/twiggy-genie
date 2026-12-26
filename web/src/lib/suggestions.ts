// Small pure helpers for the suggestion cards on the empty chat.
import { indiaMinutes } from "../../../server/src/suggest/moment.js";
import type { DishIdea } from "../api.js";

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
