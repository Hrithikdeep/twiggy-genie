// Restaurant and dish names come from a dataset we don't fully trust.
// Every name passes through safeName() before it goes into any response.

export const MAX_NAME_LENGTH = 60;

// Removes control characters (\p{Cc}: newlines, tabs, bell...) and invisible
// format characters (\p{Cf}: zero-width spaces, right-to-left overrides...),
// squeezes spaces, and cuts long names.
export function safeName(text: string, maxLength = MAX_NAME_LENGTH): string {
  const cleaned = text
    .replace(/[\p{Cc}\p{Cf}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

  // Array.from splits by real characters, so an emoji is never cut in half.
  const characters = Array.from(cleaned);
  if (characters.length <= maxLength) return cleaned;
  return `${characters.slice(0, maxLength - 1).join("")}…`;
}
