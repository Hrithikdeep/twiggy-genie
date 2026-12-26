// POST /api/voice/speak: Genie's latest reply of the user's OWN conversation,
// as mp3. The input is only a conversation id, never text, so nobody can use
// this as a free text-to-speech service.
import { Router } from "express";
import type pg from "pg";
import { z } from "zod";
import { rateLimit } from "../auth/rate-limit.js";
import { currentUserId, requireUser } from "../auth/require-user.js";
import { findConversation, latestReplyText } from "../genie/store.js";
import { HttpError } from "../http/errors.js";
import { sarvamSpeech, type TextToSpeech, voiceError } from "./sarvam.js";
import { speakableText, speechLanguage } from "./speech-text.js";

export const VOICE_RATE_LIMIT = 30; // plays per user per 10 minutes ("Play again" counts too)
export const VOICE_TIMEOUT_MS = 5000; // then the browser voice reads the reply
export const MAX_SPOKEN_CHARS = 1000; // Genie's replies are short; longer ones use the browser voice
const CACHE_SIZE = 50; // recent audio, so "Play again" does not pay twice

export type VoiceOptions = {
  tts?: TextToSpeech; // tests pass a fake provider
  timeoutMs?: number;
  rateLimit?: number;
};

const speakSchema = z.object({ conversation_id: z.string().min(1).max(100) }).strict();

export function voiceRoutes(pool: pg.Pool, options: VoiceOptions = {}): Router {
  const router = Router();
  const tts = options.tts ?? sarvamSpeech();
  const timeoutMs = options.timeoutMs ?? VOICE_TIMEOUT_MS;
  const limit = rateLimit({
    max: options.rateLimit ?? VOICE_RATE_LIMIT,
    windowMs: 10 * 60 * 1000,
    key: (_req, res) => `voice-user-${currentUserId(res)}`,
  });

  // Key: language + clean text. A Map keeps insertion order, so the first key is the oldest.
  const cache = new Map<string, Buffer>();

  router.post("/voice/speak", requireUser(pool), limit, async (req, res) => {
    const body = speakSchema.parse(req.body);
    // 404 if the conversation is not this user's.
    const conversation = await findConversation(pool, currentUserId(res), body.conversation_id);

    const reply = await latestReplyText(pool, conversation.id);
    const lang = speechLanguage(reply);
    const text = speakableText(reply, lang);
    if (text === "") throw new HttpError(404, "There is no reply to read aloud yet.", "NO_REPLY_TO_SPEAK");
    if (text.length > MAX_SPOKEN_CHARS) throw new HttpError(413, "This reply is too long to read aloud.", "REPLY_TOO_LONG");

    const key = `${lang}|${text}`;
    let audio = cache.get(key);
    if (!audio) {
      audio = await speakWithTimeout(tts, text, lang, timeoutMs);
      cache.set(key, audio);
      if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
    }
    res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store" }).send(audio);
  });

  return router;
}

// Calls the provider, but never waits longer than timeoutMs. Any error that is
// not already one of our clean codes becomes VOICE_PROVIDER_ERROR.
async function speakWithTimeout(tts: TextToSpeech, text: string, lang: "en-IN" | "hi-IN", timeoutMs: number) {
  const signal = AbortSignal.timeout(timeoutMs);
  const timedOut = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(voiceError("VOICE_TIMEOUT")), { once: true });
  });
  try {
    return await Promise.race([tts(text, lang, signal), timedOut]);
  } catch (error) {
    if (signal.aborted) throw voiceError("VOICE_TIMEOUT");
    if (error instanceof HttpError && error.code?.startsWith("VOICE_")) throw error;
    throw voiceError("VOICE_PROVIDER_ERROR");
  }
}
