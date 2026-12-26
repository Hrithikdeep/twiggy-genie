// The eval requests must never leak into what the model reads: Genie's prompt
// and the MCP tool descriptions. Otherwise the eval measures memory, not skill.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SYSTEM_PROMPT } from "../src/genie/prompt.js";

// Lowercase words only, so punctuation and line breaks don't hide a copy.
const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const evalTexts: string[] = [
  ...JSON.parse(readFileSync("data/intents.json", "utf8")),
  ...JSON.parse(readFileSync("evals/extra-cases.json", "utf8")),
].map((entry: { text: string }) => words(entry.text));

// The whole text, or any 3 words in a row from it.
function copiedParts(target: string): string[] {
  const padded = ` ${words(target)} `;
  const found = new Set<string>();
  for (const text of evalTexts) {
    if (padded.includes(` ${text} `)) found.add(text);
    const list = text.split(" ");
    for (let i = 0; i + 3 <= list.length; i++) {
      const part = list.slice(i, i + 3).join(" ");
      if (padded.includes(` ${part} `)) found.add(part);
    }
  }
  return [...found];
}

describe("no eval wording where the model can read it", () => {
  it("is not in Genie's system prompt", () => {
    expect(copiedParts(SYSTEM_PROMPT)).toEqual([]);
  });

  it("is not in any MCP tool description or input field description", () => {
    // Every tool and field description is written in these two files.
    for (const file of ["server/src/mcp/tools.ts", "server/src/mcp/schemas.ts"]) {
      expect(copiedParts(readFileSync(file, "utf8"))).toEqual([]);
    }
  });

  it("would catch a copy (the check itself works)", () => {
    const anyText = evalTexts.find((text) => text.split(" ").length >= 4)!;
    expect(copiedParts(`Example: "${anyText.toUpperCase()}!"`)).toContain(anyText);
    const threeWords = anyText.split(" ").slice(1, 4).join(" ");
    expect(copiedParts(`like ${threeWords}, for example`)).toContain(threeWords);
  });
});
