// Text to speech with Sarvam AI (Bulbul), over plain fetch.
// Docs: https://docs.sarvam.ai/api-reference-docs/text-to-speech/convert
// The key comes from SARVAM_API_KEY and only ever goes into the request header.
// Sarvam's own error messages are never passed on: only our clean codes.
import { HttpError } from "../http/errors.js";
import type { SpeechLang } from "./speech-text.js";

export const SARVAM_URL = "https://api.sarvam.ai/text-to-speech";
export const SARVAM_MODEL = "bulbul:v4-flash"; // the newest model; without "model" the API uses v3
export const SARVAM_SPEAKER = "ishita_enhi_customer"; // English-Hindi mixed persona: one voice for both
export const RUPEES_PER_1000_CHARS = 2; // bulbul:v4-flash, pay as you go, without GST

// Turns text into mp3 bytes. Tests pass a fake one.
export type TextToSpeech = (text: string, lang: SpeechLang, signal: AbortSignal) => Promise<Buffer>;

export function voiceError(code: string): HttpError {
  switch (code) {
    case "VOICE_NOT_CONFIGURED":
      return new HttpError(503, "Voice replies are not set up on this server.", code);
    case "VOICE_CREDIT_USED_UP":
      return new HttpError(503, "Voice replies are not available right now.", code);
    case "VOICE_TIMEOUT":
      return new HttpError(504, "The voice service took too long.", code);
    default:
      return new HttpError(502, "The voice service had a problem.", "VOICE_PROVIDER_ERROR");
  }
}

// Sarvam text to speech. The key is read on every call, so a server started
// without it answers VOICE_NOT_CONFIGURED instead of crashing.
export function sarvamSpeech(speaker: string = SARVAM_SPEAKER): TextToSpeech {
  return async (text, lang, signal) => {
    const apiKey = process.env.SARVAM_API_KEY;
    if (!apiKey) throw voiceError("VOICE_NOT_CONFIGURED");

    let response: Response;
    try {
      response = await fetch(SARVAM_URL, {
        method: "POST",
        headers: { "api-subscription-key": apiKey, "content-type": "application/json" },
        body: JSON.stringify({ text, language_code: lang, model: SARVAM_MODEL, speaker, output_audio_codec: "mp3" }),
        signal,
      });
    } catch {
      throw voiceError(signal.aborted ? "VOICE_TIMEOUT" : "VOICE_PROVIDER_ERROR"); // timeout or no network
    }

    if (response.status === 402) throw voiceError("VOICE_CREDIT_USED_UP"); // insufficient_quota_error
    if (response.status === 401 || response.status === 403) throw voiceError("VOICE_NOT_CONFIGURED"); // bad key
    if (!response.ok) throw voiceError("VOICE_PROVIDER_ERROR");

    // { request_id, audios: ["<base64 mp3>"] }
    const body = (await response.json().catch(() => null)) as { audios?: unknown } | null;
    const audio = Array.isArray(body?.audios) ? body.audios[0] : undefined;
    if (typeof audio !== "string" || audio === "") throw voiceError("VOICE_PROVIDER_ERROR");
    return Buffer.from(audio, "base64");
  };
}
