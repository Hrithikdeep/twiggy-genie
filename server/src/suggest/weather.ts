// The current weather in a city, from Open-Meteo (free, no key).
// Docs: https://open-meteo.com/en/docs. Free use is for non-commercial apps,
// and the data is CC-BY 4.0, so the app shows "Weather: Open-Meteo.com".
// A good answer is cached for 30 minutes per city; a failure for 2 minutes, so
// a page load never waits 3 seconds again and again. null = unknown weather.
import { type WeatherKind, weatherKind } from "./moment.js";

export const OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast";
export const WEATHER_TIMEOUT_MS = 3000;
export const WEATHER_CACHE_MS = 30 * 60 * 1000;
export const WEATHER_FAILURE_CACHE_MS = 2 * 60 * 1000;

// One point per city (its centre), so one weather answer serves the whole city.
export const CITY_POINTS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.97, lng: 77.59 },
  Mumbai: { lat: 19.08, lng: 72.88 },
  Delhi: { lat: 28.61, lng: 77.21 },
  Hyderabad: { lat: 17.39, lng: 78.49 },
  Chennai: { lat: 13.08, lng: 80.27 },
  Pune: { lat: 18.52, lng: 73.86 },
};

export type CurrentWeather = { kind: WeatherKind; temperature_c: number; feels_like_c: number };
export type WeatherSource = (city: string) => Promise<CurrentWeather | null>;

// Open-Meteo's "current" block -> our weather. null if a number is missing.
export function weatherFrom(current: unknown): CurrentWeather | null {
  const c = (current ?? {}) as Record<string, unknown>;
  const numbers = [c.temperature_2m, c.apparent_temperature, c.precipitation, c.weather_code];
  if (!numbers.every((n) => typeof n === "number" && Number.isFinite(n))) return null;
  const [temperature, feelsLike, precipitation, code] = numbers as number[];
  return {
    kind: weatherKind(code, precipitation, feelsLike),
    temperature_c: Math.round(temperature),
    feels_like_c: Math.round(feelsLike),
  };
}

// Tests pass a fake fetch and a fake clock.
export function openMeteoWeather(
  options: { fetch?: typeof fetch; now?: () => number; timeoutMs?: number } = {},
): WeatherSource {
  const doFetch = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { value: CurrentWeather | null; until: number }>();

  return async (city) => {
    const point = CITY_POINTS[city];
    if (!point) return null;
    const cached = cache.get(city);
    if (cached && cached.until > now()) return cached.value;

    let value: CurrentWeather | null = null;
    try {
      const url =
        `${OPEN_METEO_URL}?latitude=${point.lat}&longitude=${point.lng}` +
        "&current=temperature_2m,apparent_temperature,precipitation,weather_code&timezone=Asia%2FKolkata";
      const response = await doFetch(url, { signal: AbortSignal.timeout(options.timeoutMs ?? WEATHER_TIMEOUT_MS) });
      if (response.ok) value = weatherFrom(((await response.json()) as { current?: unknown }).current);
    } catch {
      // timeout or no network: the weather stays unknown, we use only the time
    }
    cache.set(city, { value, until: now() + (value ? WEATHER_CACHE_MS : WEATHER_FAILURE_CACHE_MS) });
    return value;
  };
}
