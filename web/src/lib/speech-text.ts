// Genie's reply as plain words for speechSynthesis: no markdown signs, and
// "Rs 272" read as "272 rupees" (or "272 रुपये" in Hindi). Pure, so it is easy to test.

export function speakableText(text: string, lang: string = "en-IN"): string {
  const rupees = lang.startsWith("hi") ? "रुपये" : "rupees";
  return (
    text
      .replace(/\r\n/g, "\n")
      .replace(/```[\s\S]*?```/g, " ") // code blocks are not read out
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1") // [text](link) -> text
      .replace(/https?:\/\/\S+/g, " ") // bare links
      .replace(/^\s*#+\s*/gm, "") // headings
      .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, "") // list markers
      .replace(/\*\*|__|[*`_~]/g, "") // bold, italic, code, strike
      // "Rs 272", "Rs. 1,250", "₹272", "INR 99" -> "272 rupees"
      .replace(/(?:₹|\bRs\.?|\bINR)\s?(\d+(?:,\d+)*(?:\.\d+)?)/gi, (_match, amount: string) => `${amount.replace(/,/g, "")} ${rupees}`)
      // Each line is its own sentence, so the voice pauses between them.
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .map((line) => (/[.!?।:]$/.test(line) ? line : `${line}.`))
      .join(" ")
      .replace(/\s+/g, " ")
      .trim()
  );
}
