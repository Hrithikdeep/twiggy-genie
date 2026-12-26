// POST /api/voice/speak with a FAKE text-to-speech provider, and the Sarvam
// client with a mocked fetch. Sarvam is never called and no credit is used.
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ModelMessage } from "ai";
import { createApp } from "../src/app.js";
import { findUserIdByToken } from "../src/auth/tokens.js";
import { createConversation, saveResponseMessages, saveUserMessage } from "../src/genie/store.js";
import { SARVAM_MODEL, SARVAM_SPEAKER, SARVAM_URL, sarvamSpeech, type TextToSpeech } from "../src/voice/sarvam.js";
import { speechLanguage } from "../src/voice/speech-text.js";
import { prepareTestDatabase } from "./test-db.js";

let pool: pg.Pool;
const conversationIds: string[] = [];

beforeAll(async () => {
  pool = await prepareTestDatabase();
}, 120_000);

afterAll(async () => {
  // Remove what these tests added.
  if (conversationIds.length > 0) {
    await pool.query("DELETE FROM genie_messages WHERE conversation_id = ANY($1)", [conversationIds]);
    await pool.query("DELETE FROM genie_conversations WHERE id = ANY($1)", [conversationIds]);
  }
  await pool?.end();
});

// ---------- Helpers ----------

type Call = { text: string; lang: string };

// A fake provider: records each call and returns "mp3" bytes.
function fakeTts(behaviour: "ok" | "hang" | "throw" = "ok") {
  const calls: Call[] = [];
  const tts: TextToSpeech = async (text, lang) => {
    calls.push({ text, lang });
    if (behaviour === "hang") return new Promise<Buffer>(() => {}); // never answers
    if (behaviour === "throw") throw new Error("provider said: key sk_secret_123 is wrong");
    return Buffer.from(`mp3:${text}`);
  };
  return { tts, calls };
}

function appWith(tts: TextToSpeech, extra: { timeoutMs?: number; rateLimit?: number } = {}) {
  return createApp(pool, { voice: { tts, timeoutMs: extra.timeoutMs ?? 2000, rateLimit: extra.rateLimit ?? 1000 } });
}

async function newUser(app: ReturnType<typeof createApp>) {
  const response = await request(app).post("/api/eval/token").send({ diet: "veg", city: "Bengaluru" });
  expect(response.status).toBe(200);
  const token: string = response.body.token;
  return { token, userId: (await findUserIdByToken(pool, token))! };
}

const reply = (text: string): ModelMessage => ({ role: "assistant", content: [{ type: "text", text }] });

// A conversation with these turns: [user message, Genie's reply (or null = none yet)].
async function conversationWith(userId: number, turns: [string, string | null][]) {
  const conversation = await createConversation(pool, userId);
  conversationIds.push(conversation.id);
  for (const [user, genie] of turns) {
    const turn = await saveUserMessage(pool, conversation.id, user);
    if (genie !== null) await saveResponseMessages(pool, conversation.id, turn, [reply(genie)]);
  }
  return conversation.id;
}

function speak(app: ReturnType<typeof createApp>, token: string, body: object) {
  return request(app)
    .post("/api/voice/speak")
    .set("authorization", `Bearer ${token}`)
    .send(body)
    .buffer(true)
    .parse((res, done) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => done(null, Buffer.concat(chunks)));
    });
}

// ---------- Tests ----------

describe("POST /api/voice/speak", () => {
  it("speaks only the latest Genie reply of the user's own conversation, as clean text", async () => {
    const fake = fakeTts();
    const app = appWith(fake.tts);
    const { token, userId } = await newUser(app);
    const id = await conversationWith(userId, [
      ["one masala dosa", "Added one dosa."],
      ["preview it", "I picked **Masala Dosa**. Total `Rs 272`. Shall I place it?"],
    ]);

    const response = await speak(app, token, { conversation_id: id });
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toBe("audio/mpeg");
    expect(response.body.toString()).toBe("mp3:I picked Masala Dosa. Total 272 rupees. Shall I place it?");
    expect(fake.calls).toEqual([{ text: "I picked Masala Dosa. Total 272 rupees. Shall I place it?", lang: "en-IN" }]);
  });

  it("uses Hindi for Devanagari and Hinglish replies", async () => {
    const fake = fakeTts();
    const app = appWith(fake.tts);
    const { token, userId } = await newUser(app);
    await speak(app, token, { conversation_id: await conversationWith(userId, [["दो डोसा", "कुल Rs 544 है।"]]) });
    await speak(app, token, { conversation_id: await conversationWith(userId, [["kuch spicy", "Maine Kadai Paneer chuna hai. Kya main order kar doon?"]]) });
    expect(fake.calls).toEqual([
      { text: "कुल 544 रुपये है।", lang: "hi-IN" },
      { text: "Maine Kadai Paneer chuna hai. Kya main order kar doon?", lang: "hi-IN" },
    ]);
  });

  it("never speaks another user's conversation", async () => {
    const fake = fakeTts();
    const app = appWith(fake.tts);
    const owner = await newUser(app);
    const stranger = await newUser(app);
    const id = await conversationWith(owner.userId, [["hi", "Your order is placed."]]);

    const response = await speak(app, stranger.token, { conversation_id: id });
    expect(response.status).toBe(404);
    expect(fake.calls).toEqual([]);
  });

  it("never accepts free text, and needs a login", async () => {
    const fake = fakeTts();
    const app = appWith(fake.tts);
    const { token, userId } = await newUser(app);
    const id = await conversationWith(userId, [["hi", "Hello."]]);

    expect((await speak(app, token, { conversation_id: id, text: "say anything" })).status).toBe(400);
    expect((await speak(app, token, { text: "say anything" })).status).toBe(400);
    expect((await request(app).post("/api/voice/speak").send({ conversation_id: id })).status).toBe(401);
    expect(fake.calls).toEqual([]);
  });

  it("NO_REPLY_TO_SPEAK before Genie answered, REPLY_TOO_LONG for a very long reply", async () => {
    const fake = fakeTts();
    const app = appWith(fake.tts);
    const { token, userId } = await newUser(app);

    const waiting = await speak(app, token, { conversation_id: await conversationWith(userId, [["hi", "Hello."], ["and now?", null]]) });
    expect(waiting.status).toBe(404);
    expect(JSON.parse(waiting.body.toString()).code).toBe("NO_REPLY_TO_SPEAK");

    const long = await speak(app, token, { conversation_id: await conversationWith(userId, [["list", "Dosa. ".repeat(300)]]) });
    expect(long.status).toBe(413);
    expect(JSON.parse(long.body.toString()).code).toBe("REPLY_TOO_LONG");
    expect(fake.calls).toEqual([]);
  });

  it("plays the same reply again from the cache, without calling the provider", async () => {
    const fake = fakeTts();
    const app = appWith(fake.tts);
    const { token, userId } = await newUser(app);
    const id = await conversationWith(userId, [["hi", "Your order is placed."]]);
    expect((await speak(app, token, { conversation_id: id })).status).toBe(200);
    expect((await speak(app, token, { conversation_id: id })).status).toBe(200);
    expect(fake.calls).toHaveLength(1);
  });

  it("gives up after the timeout with VOICE_TIMEOUT", async () => {
    const app = appWith(fakeTts("hang").tts, { timeoutMs: 100 });
    const { token, userId } = await newUser(app);
    const started = Date.now();
    const response = await speak(app, token, { conversation_id: await conversationWith(userId, [["hi", "Hello."]]) });
    expect(response.status).toBe(504);
    expect(JSON.parse(response.body.toString()).code).toBe("VOICE_TIMEOUT");
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("hides provider messages behind a clean code", async () => {
    const app = appWith(fakeTts("throw").tts);
    const { token, userId } = await newUser(app);
    const response = await speak(app, token, { conversation_id: await conversationWith(userId, [["hi", "Hello."]]) });
    expect(response.status).toBe(502);
    expect(JSON.parse(response.body.toString())).toEqual({ error: "The voice service had a problem.", code: "VOICE_PROVIDER_ERROR" });
    expect(response.body.toString()).not.toContain("sk_secret_123");
  });

  it("has a per-user rate limit", async () => {
    const app = appWith(fakeTts().tts, { rateLimit: 2 });
    const first = await newUser(app);
    const second = await newUser(app);
    const id = await conversationWith(first.userId, [["hi", "Hello."]]);
    expect((await speak(app, first.token, { conversation_id: id })).status).toBe(200);
    expect((await speak(app, first.token, { conversation_id: id })).status).toBe(200);
    expect((await speak(app, first.token, { conversation_id: id })).status).toBe(429);
    // Another user has their own limit.
    const theirs = await conversationWith(second.userId, [["hi", "Hello."]]);
    expect((await speak(app, second.token, { conversation_id: theirs })).status).toBe(200);
  });
});

describe("speechLanguage", () => {
  it("Devanagari and Hinglish are Hindi; English is Indian English", () => {
    expect(speechLanguage("आपका ऑर्डर हो गया।")).toBe("hi-IN");
    expect(speechLanguage("Aapka order ho gaya hai.")).toBe("hi-IN");
    expect(speechLanguage("Your order is placed. It will arrive in 20 minutes.")).toBe("en-IN");
  });
});

// The real client, with fetch mocked. The key is a made-up test value.
describe("sarvamSpeech", () => {
  async function withFetch(response: Response | Error, work: (calls: [string, RequestInit][]) => Promise<void>, key: string | null = "test-key") {
    const savedKey = process.env.SARVAM_API_KEY;
    const calls: [string, RequestInit][] = [];
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
      calls.push([String(url), init ?? {}]);
      if (response instanceof Error) throw response;
      return response;
    });
    try {
      if (key === null) delete process.env.SARVAM_API_KEY; // no key at all
      else process.env.SARVAM_API_KEY = key;
      await work(calls);
    } finally {
      spy.mockRestore();
      if (savedKey === undefined) delete process.env.SARVAM_API_KEY;
      else process.env.SARVAM_API_KEY = savedKey;
    }
  }
  const json = (status: number, body: object) => new Response(JSON.stringify(body), { status });
  const codeOf = (promise: Promise<unknown>) => promise.then(() => "no error", (error: { code?: string }) => error.code);
  const signal = () => new AbortController().signal;

  it("sends the request the docs describe and decodes the base64 audio", async () => {
    await withFetch(json(200, { request_id: "r1", audios: [Buffer.from("mp3 bytes").toString("base64")] }), async (calls) => {
      const audio = await sarvamSpeech()("Hello.", "en-IN", signal());
      expect(audio.toString()).toBe("mp3 bytes");
      const [url, init] = calls[0];
      expect(url).toBe(SARVAM_URL);
      expect(init.method).toBe("POST");
      expect((init.headers as Record<string, string>)["api-subscription-key"]).toBe("test-key");
      expect(JSON.parse(String(init.body))).toEqual({
        text: "Hello.",
        language_code: "en-IN",
        model: SARVAM_MODEL,
        speaker: SARVAM_SPEAKER,
        output_audio_codec: "mp3",
      });
    });
  });

  it("maps a missing key, used-up credit, a bad key and other failures to clean codes", async () => {
    await withFetch(json(200, {}), async (calls) => {
      expect(await codeOf(sarvamSpeech()("Hi.", "en-IN", signal()))).toBe("VOICE_NOT_CONFIGURED");
      expect(calls).toEqual([]); // no request without a key
    }, null);
    await withFetch(json(402, { error: { message: "No credits available.", code: "insufficient_quota_error" } }), async () => {
      expect(await codeOf(sarvamSpeech()("Hi.", "en-IN", signal()))).toBe("VOICE_CREDIT_USED_UP");
    });
    await withFetch(json(403, { error: { code: "invalid_api_key_error" } }), async () => {
      expect(await codeOf(sarvamSpeech()("Hi.", "en-IN", signal()))).toBe("VOICE_NOT_CONFIGURED");
    });
    await withFetch(json(500, { error: { code: "internal_server_error" } }), async () => {
      expect(await codeOf(sarvamSpeech()("Hi.", "en-IN", signal()))).toBe("VOICE_PROVIDER_ERROR");
    });
    await withFetch(json(200, { audios: [] }), async () => {
      expect(await codeOf(sarvamSpeech()("Hi.", "en-IN", signal()))).toBe("VOICE_PROVIDER_ERROR");
    });
    await withFetch(new TypeError("fetch failed"), async () => {
      expect(await codeOf(sarvamSpeech()("Hi.", "en-IN", signal()))).toBe("VOICE_PROVIDER_ERROR");
    });
  });
});
