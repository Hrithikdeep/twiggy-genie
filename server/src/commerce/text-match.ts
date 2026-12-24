// Name matching for search: ignore case, every word must be present in any
// order, and a trailing "s" on a word is ignored ("biryanis" finds "Biryani").

function dropPluralS(word: string): string {
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) {
    return word.slice(0, -1);
  }
  return word;
}

// "Chicken  Biryanis" -> ["chicken", "biryani"]
export function toSearchWords(text: string | undefined): string[] {
  if (!text) return [];
  return text.toLowerCase().split(/\s+/).filter(Boolean).map(dropPluralS);
}

// True when every word appears somewhere in the name. No words: always true.
// Because the search word has its "s" removed, "biryani" also matches "Biryanis".
export function matchesAllWords(name: string, words: string[]): boolean {
  const lowerName = name.toLowerCase();
  return words.every((word) => lowerName.includes(word));
}
