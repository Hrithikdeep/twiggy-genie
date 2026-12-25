// The confirmation gate: decides in code, not in the prompt, whether
// place_order may go to MCP. Pure functions, so they are easy to test.

const YES_WORDS = [
  "yes", "yeah", "yep", "yup", "y", "sure", "ok", "okay", "confirm", "confirmed", "proceed",
  "go ahead", "place it", "place the order", "order it", "do it",
  "haan", "han", "haa", "ji", "ji haan", "theek hai", "thik hai", "kar do", "kardo", "order kar do",
  "chalega", "bilkul", "pakka",
  "हाँ", "हां", "जी", "कर दो", "ठीक है",
];

const NO_WORDS = [
  "no", "nope", "nah", "not", "dont", "cancel", "stop", "wait",
  "nahi", "nahin", "mat", "ruko", "rehne do", "abhi nahi",
  "नहीं", "मत", "रुको",
];

// Lowercase words without punctuation. Curly and straight apostrophes are
// removed ("don’t" -> "dont"), every other non-letter becomes a space.
// \p{M} keeps Hindi vowel signs, so "हाँ" stays one word.
export function toWords(text: string): string[] {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/['‘’`´]/g, "")
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((word) => word !== "");
}

// True if the phrase's words appear one after another in words.
// Whole words only: "no" does not match inside "know".
function hasPhrase(words: string[], phrase: string): boolean {
  const parts = toWords(phrase);
  return words.some((_, start) => parts.every((part, i) => words[start + i] === part));
}

// A clear yes: at least one yes word and no no word. "Yes... wait" is not a yes.
export function isClearYes(message: string): boolean {
  const words = toWords(message);
  const yes = YES_WORDS.some((phrase) => hasPhrase(words, phrase));
  const no = NO_WORDS.some((phrase) => hasPhrase(words, phrase));
  return yes && !no;
}

export type LatestPreview = {
  confirmation_id: string;
  preview_turn: number;
  extra_asked_turn: number | null;
};

export type PlaceOrderAttempt = {
  latest: LatestPreview | null; // the newest preview of this conversation
  turn: number; // the current user message's turn
  message: string; // the current user message
  confirmationId: unknown;
  confirmAgain: unknown;
};

// null = allowed. Otherwise the reason, sent back to the model with USER_NOT_CONFIRMED.
export function placeOrderRefusal(attempt: PlaceOrderAttempt): string | null {
  const { latest, turn } = attempt;
  if (latest === null || attempt.confirmationId !== latest.confirmation_id) {
    return "This confirmation_id is not the latest preview of this conversation. Call preview_order, show it to the user and ask for a yes.";
  }
  if (latest.preview_turn >= turn) {
    return "The preview was made in this same message, so the user has not seen it yet. Show the preview and ask for a yes.";
  }
  if (!isClearYes(attempt.message)) {
    return "The user's latest message is not a clear yes. Ask the user if you should place the order.";
  }
  if (attempt.confirmAgain === true && (latest.extra_asked_turn === null || latest.extra_asked_turn >= turn)) {
    return "confirm_again is allowed only after you asked about EXTRA_CONFIRMATION_REQUIRED in an earlier message and the user said yes again.";
  }
  return null;
}
