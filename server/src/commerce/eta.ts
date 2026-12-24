// Delivery time estimates: straight-line distance at a fixed rider speed.

const EARTH_RADIUS_KM = 6371;
const RIDER_SPEED_KMH = 25;

export type Point = { lat: number; lng: number };

function toRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

// Haversine formula: the distance between two points on a sphere, in km.
export function distanceKm(from: Point, to: Point): number {
  const dLat = toRadians(to.lat - from.lat);
  const dLng = toRadians(to.lng - from.lng);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(from.lat)) * Math.cos(toRadians(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(a));
}

// Minutes to ride this distance at 25 km/h, rounded UP to whole minutes.
export function travelMinutes(km: number): number {
  return Math.ceil((km / RIDER_SPEED_KMH) * 60);
}

// Travel minutes from a restaurant to the user.
export function travelMinutesBetween(restaurant: Point, user: Point): number {
  return travelMinutes(distanceKm(restaurant, user));
}
