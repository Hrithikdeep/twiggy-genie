// npm run voice:samples — speaks the same two lines in 4 Sarvam voices, so you
// can choose Genie's voice by ear. Saves mp3 files in voice-samples/ (git-ignored)
// and prints what it cost. Uses REAL Sarvam credit (about Rs 1 in total).
// Never prints the key. Change SARVAM_SPEAKER in server/src/voice/sarvam.ts to switch.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { RUPEES_PER_1000_CHARS, SARVAM_MODEL, sarvamSpeech } from "../voice/sarvam.js";
import { speechLanguage } from "../voice/speech-text.js";

// English-Hindi mixed ("_enhi_") voices named in Sarvam's docs.
const VOICES = ["simran_enhi_customer", "ishita_enhi_customer", "shalini_enhi_customer", "shubh_enhi_banking"];

const LINES = [
  "I picked Mysore Masala Dosa for 272 rupees. Shall I place the order?",
  "Maine aapke liye Kadai Paneer chuna hai. Kya main order kar doon?",
];

const OUT_DIR = path.resolve("voice-samples");

async function main() {
  if (!process.env.SARVAM_API_KEY) {
    console.error("SARVAM_API_KEY is not set in .env. Nothing was sent.");
    process.exit(1);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  console.log(`Model ${SARVAM_MODEL}, ${VOICES.length} voices x ${LINES.length} lines.\n`);

  let chars = 0;
  for (const voice of VOICES) {
    const speak = sarvamSpeech(voice);
    for (const [i, line] of LINES.entries()) {
      const lang = speechLanguage(line);
      const file = path.join(OUT_DIR, `${voice}_${i + 1}_${lang}.mp3`);
      try {
        const audio = await speak(line, lang, AbortSignal.timeout(15_000));
        writeFileSync(file, audio);
        chars += line.length; // Sarvam charges per character sent
        console.log(`saved  ${path.relative(process.cwd(), file)}  (${Math.round(audio.length / 1024)} KB)`);
      } catch (error) {
        // Only our clean code, never Sarvam's message or the key.
        console.log(`failed ${voice} line ${i + 1}: ${(error as { code?: string }).code ?? "unknown error"}`);
      }
    }
  }

  const rupees = (chars / 1000) * RUPEES_PER_1000_CHARS;
  console.log(`\n${chars} characters spoken. Cost: Rs ${rupees.toFixed(2)} (Rs ${RUPEES_PER_1000_CHARS} per 1,000 characters, without GST).`);
  console.log(`Listen to the files in ${path.relative(process.cwd(), OUT_DIR)}/ and pick a voice.`);
}

await main();
