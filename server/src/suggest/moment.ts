// "What should I eat now?" in plain rules: the meal from the time in India,
// the weather kind, and a small table that turns both into cuisines and a
// spice preference. Pure functions, so they are easy to test.

export type Meal = "breakfast" | "lunch" | "evening snack" | "dinner" | "late night";
export type WeatherKind = "rain" | "hot" | "cold" | "normal";
export type Spice = "spicy" | "mild" | "any";

// India has one time zone, UTC+5:30, and no daylight saving.
const INDIA_OFFSET_MINUTES = 5 * 60 + 30;

// Minutes since midnight in India: 0 to 1439.
export function indiaMinutes(now: Date): number {
  return (now.getUTCHours() * 60 + now.getUTCMinutes() + INDIA_OFFSET_MINUTES) % (24 * 60);
}

// "19:05"
export function indiaClock(now: Date): string {
  const minutes = indiaMinutes(now);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

// breakfast 06:00-10:59, lunch 11:00-15:59, evening snack 16:00-18:59,
// dinner 19:00-22:59, late night 23:00-05:59.
export function mealAt(now: Date): Meal {
  const hour = Math.floor(indiaMinutes(now) / 60);
  if (hour >= 6 && hour < 11) return "breakfast";
  if (hour >= 11 && hour < 16) return "lunch";
  if (hour >= 16 && hour < 19) return "evening snack";
  if (hour >= 19 && hour < 23) return "dinner";
  return "late night";
}

// WMO weather codes (Open-Meteo docs): 51-67 drizzle and rain, 80-82 rain
// showers, 95-99 thunderstorm. The first match wins: rain, hot, cold, normal.
export const HOT_FEELS_LIKE_C = 33;
export const COLD_FEELS_LIKE_C = 18;

export function weatherKind(weatherCode: number, precipitationMm: number, feelsLikeC: number): WeatherKind {
  const rainyCode = (weatherCode >= 51 && weatherCode <= 67) || (weatherCode >= 80 && weatherCode <= 82) || weatherCode >= 95;
  if (rainyCode || precipitationMm > 0) return "rain";
  if (feelsLikeC >= HOT_FEELS_LIKE_C) return "hot";
  if (feelsLikeC <= COLD_FEELS_LIKE_C) return "cold";
  return "normal";
}

export type Rule = { cuisines: string[]; spice: Spice };

// The rule table. Cuisines in order of preference. spicy = spice 3 or more,
// mild = spice 2 or less. "normal" is also used when the weather is unknown.
export const RULES: Record<Meal, Record<WeatherKind, Rule>> = {
  breakfast: {
    normal: { cuisines: ["South Indian", "Healthy"], spice: "any" },
    rain: { cuisines: ["South Indian", "Street Food"], spice: "spicy" },
    hot: { cuisines: ["Healthy", "South Indian"], spice: "mild" },
    cold: { cuisines: ["South Indian", "North Indian"], spice: "any" },
  },
  lunch: {
    normal: { cuisines: ["North Indian", "Biryani", "South Indian"], spice: "any" },
    rain: { cuisines: ["Biryani", "North Indian", "Chinese"], spice: "spicy" },
    hot: { cuisines: ["Healthy", "South Indian", "Desserts"], spice: "mild" },
    cold: { cuisines: ["North Indian", "Biryani"], spice: "spicy" },
  },
  "evening snack": {
    normal: { cuisines: ["Street Food", "Chinese", "Desserts"], spice: "any" },
    rain: { cuisines: ["Street Food", "Chinese"], spice: "spicy" },
    hot: { cuisines: ["Desserts", "Healthy", "Street Food"], spice: "mild" },
    cold: { cuisines: ["Street Food", "Chinese"], spice: "spicy" },
  },
  dinner: {
    normal: { cuisines: ["North Indian", "Biryani", "Chinese"], spice: "any" },
    rain: { cuisines: ["Chinese", "Biryani", "North Indian"], spice: "spicy" },
    hot: { cuisines: ["Healthy", "South Indian", "Seafood"], spice: "mild" },
    cold: { cuisines: ["North Indian", "Biryani"], spice: "spicy" },
  },
  "late night": {
    normal: { cuisines: ["Biryani", "Chinese", "Desserts"], spice: "any" },
    rain: { cuisines: ["Chinese", "Street Food"], spice: "spicy" },
    hot: { cuisines: ["Desserts", "Healthy"], spice: "mild" },
    cold: { cuisines: ["Biryani", "North Indian"], spice: "any" },
  },
};

export function spiceFits(spice: Spice, level: number): boolean {
  if (spice === "spicy") return level >= 3;
  if (spice === "mild") return level <= 2;
  return true;
}

// The part of the day, for the reason: "Rainy evening in Mumbai".
const DAY_PART: Record<Meal, string> = {
  breakfast: "morning",
  lunch: "afternoon",
  "evening snack": "evening",
  dinner: "night",
  "late night": "late night",
};

// For normal or unknown weather we only talk about the time.
const MEAL_TIME: Record<Meal, string> = {
  breakfast: "Breakfast time",
  lunch: "Lunch time",
  "evening snack": "Evening snack time",
  dinner: "Dinner time",
  "late night": "Late night",
};

const WEATHER_WORD: Record<Exclude<WeatherKind, "normal">, string> = { rain: "Rainy", hot: "Hot", cold: "Cool" };

// One short, true reason for a dish that fits the rule:
// "Rainy evening in Mumbai, so something spicy", "Breakfast time in Pune".
export function reasonFor(meal: Meal, kind: WeatherKind, city: string): string {
  const start = kind === "normal" ? MEAL_TIME[meal] : `${WEATHER_WORD[kind]} ${DAY_PART[meal]}`;
  const spice = RULES[meal][kind].spice;
  const end = spice === "spicy" ? ", so something spicy" : spice === "mild" ? ", so something light" : "";
  return `${start} in ${city}${end}`;
}
