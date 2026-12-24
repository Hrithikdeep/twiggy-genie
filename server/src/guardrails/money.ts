// Money rules. Pure functions: no database, no Express.
import { HttpError } from "../http/errors.js";

// Orders ABOVE this need a second confirmation. Exactly 2000 does not.
export const HIGH_VALUE_LIMIT = 2000;

// Why this total needs the user to confirm a second time. Empty list = no need.
export function extraConfirmationReasons(total: number, defaultBudget: number | null): string[] {
  const reasons: string[] = [];
  if (total > HIGH_VALUE_LIMIT) {
    reasons.push(`The total Rs ${total} is above Rs ${HIGH_VALUE_LIMIT}.`);
  }
  if (defaultBudget !== null && total > defaultBudget) {
    reasons.push(`The total Rs ${total} is above your usual budget of Rs ${defaultBudget}.`);
  }
  return reasons;
}

// For requests like "under 300": refuse if the cart costs more.
export function assertWithinMaxTotal(total: number, maxTotal: number | undefined): void {
  if (maxTotal !== undefined && total > maxTotal) {
    throw new HttpError(
      409,
      `The cart costs Rs ${total}, which is more than the limit of Rs ${maxTotal}. Remove something or choose cheaper dishes.`,
      "OVER_MAX_TOTAL",
      { total, max_total: maxTotal },
    );
  }
}
