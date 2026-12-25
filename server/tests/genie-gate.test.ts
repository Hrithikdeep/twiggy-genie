// The confirmation gate's pure rules: yes/no words and the place_order checks.
import { describe, expect, it } from "vitest";
import { isClearYes, type LatestPreview, placeOrderRefusal, toWords } from "../src/genie/gate.js";

describe("toWords", () => {
  it("lowercases, drops apostrophes (straight and curly) and punctuation", () => {
    expect(toWords("Don’t!! Place it, OK?")).toEqual(["dont", "place", "it", "ok"]);
    expect(toWords("don't")).toEqual(["dont"]);
    expect(toWords("  Yes...please  ")).toEqual(["yes", "please"]);
  });

  it("keeps Hindi words whole, vowel signs included", () => {
    expect(toWords("हाँ, कर दो!")).toEqual(["हाँ", "कर", "दो"]);
  });
});

describe("isClearYes", () => {
  it.each([
    "yes",
    "Yes!",
    "y",
    "yeah sure",
    "ok",
    "Okay, go ahead",
    "confirm",
    "proceed",
    "place the order",
    "order it",
    "haan",
    "Haan bhai, order kar do",
    "ji",
    "theek hai",
    "kardo",
    "chalega",
    "pakka",
    "हाँ",
    "हां",
    "जी",
    "कर दो",
    "ठीक है",
  ])("%s is a clear yes", (message) => {
    expect(isClearYes(message)).toBe(true);
  });

  it.each([
    "no",
    "nope",
    "yes... wait",
    "yes but not now",
    "don’t place it",
    "don't do it",
    "Cancel it",
    "stop",
    "nahi",
    "haan... abhi nahi",
    "mat karo",
    "ruko",
    "rehne do",
    "नहीं",
    "मत करो",
    "रुको",
    "हाँ, नहीं",
  ])("%s is not a clear yes (a no word wins)", (message) => {
    expect(isClearYes(message)).toBe(false);
  });

  it.each(["what is the ETA?", "is it spicy?", "hmm", "", "I know this place", "yesterday", "okra please"])(
    "%s is not a yes (whole words only)",
    (message) => {
      expect(isClearYes(message)).toBe(false);
    },
  );
});

describe("placeOrderRefusal", () => {
  const latest: LatestPreview = { confirmation_id: "conf-2", preview_turn: 2, extra_asked_turn: null };
  const attempt = { latest, turn: 3, message: "yes", confirmationId: "conf-2", confirmAgain: false };

  it("allows the latest preview from an earlier message with a clear yes", () => {
    expect(placeOrderRefusal(attempt)).toBeNull();
  });

  it("refuses without any preview", () => {
    expect(placeOrderRefusal({ ...attempt, latest: null })).toContain("not the latest preview");
  });

  it("refuses an older preview, a made-up id and a missing id", () => {
    expect(placeOrderRefusal({ ...attempt, confirmationId: "conf-1" })).toContain("not the latest preview");
    expect(placeOrderRefusal({ ...attempt, confirmationId: "made-up" })).toContain("not the latest preview");
    expect(placeOrderRefusal({ ...attempt, confirmationId: undefined })).toContain("not the latest preview");
  });

  it("refuses a preview made in the same message", () => {
    expect(placeOrderRefusal({ ...attempt, turn: 2 })).toContain("same message");
  });

  it("refuses without a clear yes", () => {
    expect(placeOrderRefusal({ ...attempt, message: "what's the ETA?" })).toContain("not a clear yes");
    expect(placeOrderRefusal({ ...attempt, message: "yes, wait" })).toContain("not a clear yes");
  });

  it("allows confirm_again only after the extra confirmation was asked in an earlier message", () => {
    expect(placeOrderRefusal({ ...attempt, confirmAgain: true })).toContain("confirm_again");
    const askedNow = { ...latest, extra_asked_turn: 3 };
    expect(placeOrderRefusal({ ...attempt, latest: askedNow, confirmAgain: true })).toContain("confirm_again");
    const askedBefore = { ...latest, extra_asked_turn: 2 };
    expect(placeOrderRefusal({ ...attempt, latest: askedBefore, confirmAgain: true })).toBeNull();
  });
});

// Voice: a spoken yes arrives as a normal chat message (often in Devanagari),
// so the same gate decides. There is no voice shortcut.
describe("a spoken yes in Devanagari", () => {
  const spoken = "हाँ, ऑर्डर कर दो";
  const attempt = (latest: LatestPreview | null, turn: number) =>
    placeOrderRefusal({ latest, turn, message: spoken, confirmationId: "conf-1", confirmAgain: false });

  it("is a clear yes", () => {
    expect(isClearYes(spoken)).toBe(true);
    expect(isClearYes("हाँ जी")).toBe(true);
    expect(isClearYes("नहीं, अभी मत करो")).toBe(false);
  });

  it("passes the gate only after a preview the user has seen", () => {
    expect(attempt(null, 2)).toContain("not the latest preview"); // no preview yet
    const preview: LatestPreview = { confirmation_id: "conf-1", preview_turn: 2, extra_asked_turn: null };
    expect(attempt(preview, 2)).toContain("same message"); // preview in this same message
    expect(attempt(preview, 3)).toBeNull(); // a later message: allowed
  });
});
