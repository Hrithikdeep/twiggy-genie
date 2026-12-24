import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

// scrypt with a callback, turned into a function that returns a Promise.
const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, keyLength: number) => Promise<Buffer>;

const KEY_LENGTH = 64;

// Saved format: "scrypt$<salt in hex>$<hash in hex>". The raw password is never saved.
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scryptAsync(password, salt, KEY_LENGTH);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

// A real hash of a password nobody knows. Used when there is no real hash to
// check against, so every failed login does the same slow scrypt work.
const dummyHash = hashPassword(randomBytes(16).toString("hex"));

export async function verifyPassword(password: string, savedHash: string): Promise<boolean> {
  const parts = savedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    // Not a scrypt hash (for example an eval user): it can never match.
    return verifyDummyPassword(password);
  }

  const salt = Buffer.from(parts[1], "hex");
  const expected = Buffer.from(parts[2], "hex");
  const actual = await scryptAsync(password, salt, expected.length);

  // timingSafeEqual takes the same time whether the first or the last byte differs.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// For a login with an unknown email: do the same scrypt work, always fail.
export async function verifyDummyPassword(password: string): Promise<false> {
  await verifyPassword(password, await dummyHash);
  return false;
}
