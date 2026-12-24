import type { Db } from "../db/transaction.js";
import { HttpError } from "../http/errors.js";

export type UserLocation = {
  city: string;
  lat: number;
  lng: number;
  address: string | null;
};

// The user's delivery city and point, from their profile. null if not set yet.
export async function getUserLocation(db: Db, userId: number): Promise<UserLocation | null> {
  const result = await db.query<{ city: string | null; lat: number | null; lng: number | null; address: string | null }>(
    "SELECT city, lat, lng, address FROM users WHERE id = $1",
    [userId],
  );
  const row = result.rows[0];
  if (!row || row.city === null || row.lat === null || row.lng === null) return null;
  return { city: row.city, lat: row.lat, lng: row.lng, address: row.address };
}

// Same, but stops with a clear 400 when the profile has no location.
export async function requireUserLocation(db: Db, userId: number): Promise<UserLocation> {
  const location = await getUserLocation(db, userId);
  if (!location) {
    throw new HttpError(400, "Set your delivery city in your profile first.", "PROFILE_INCOMPLETE");
  }
  return location;
}
