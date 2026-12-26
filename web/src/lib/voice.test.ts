// Voice logic with fake SpeechRecognition and speechSynthesis objects. No browser needed.
import { describe, expect, it } from "vitest";
import { speakableText } from "../../../server/src/voice/speech-text.js";
import {
  BROWSER_SPEECH_RATE,
  createVoice,
  findRecognition,
  type PlayingAudio,
  pickVoice,
  type RecognitionEvent,
  type RecognitionLike,
  shouldSpeakReply,
  speakSettingAfterVoiceMessage,
  type SynthLike,
  type UtteranceLike,
  type VoiceSnapshot,
  voiceErrorMessage,
} from "./voice.js";

// ---------- Fakes ----------

class FakeRecognition implements RecognitionLike {
  static last: FakeRecognition | null = null;
  lang = "";
  interimResults = false;
  continuous = true;
  onresult: ((event: RecognitionEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  constructor() {
    FakeRecognition.last = this;
  }
  start() {
    this.started = true;
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onerror?.({ error: "aborted" });
    this.onend?.();
  }
  // Test helpers: the browser hears words, or fails.
  hear(parts: [string, boolean][]) {
    const results = parts.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } }));
    this.onresult?.({ resultIndex: 0, results });
  }
  fail(error: string) {
    this.onerror?.({ error });
    this.onend?.();
  }
}

class FakeSynth implements SynthLike {
  speaking = false;
  spoken: UtteranceLike[] = [];
  cancels = 0;
  stuck = false; // a browser that keeps speaking for a moment after cancel()
  voices = [
    { lang: "en-US", name: "Samantha" },
    { lang: "en-IN", name: "Rishi" },
    { lang: "hi-IN", name: "Lekha" },
  ];
  speak(utterance: UtteranceLike) {
    this.speaking = true;
    this.spoken.push(utterance);
  }
  cancel() {
    this.cancels++;
    if (!this.stuck) this.speaking = false;
  }
  getVoices() {
    return this.voices;
  }
  finishSpeaking() {
    this.speaking = false;
    this.spoken.at(-1)?.onend?.();
  }
}

type Utterance = UtteranceLike & { text: string };

// The server's audio, as the browser would play it.
class FakeAudio implements PlayingAudio {
  onended: (() => void) | null = null;
  playing = false;
  freed = false;
  constructor(
    public blob: Blob,
    private blocked: boolean,
  ) {}
  play() {
    if (this.blocked) return Promise.reject(new Error("NotAllowedError: play() was blocked"));
    this.playing = true;
    return Promise.resolve();
  }
  stop() {
    this.playing = false;
    this.freed = true;
  }
  end() {
    this.playing = false;
    this.onended?.();
  }
}

function setup(options: { recognition?: boolean; synth?: boolean; audio?: boolean; blockPlay?: boolean } = {}) {
  const synth = new FakeSynth();
  const sent: string[] = [];
  const snapshots: VoiceSnapshot[] = [];
  const audios: FakeAudio[] = [];
  const voice = createVoice({
    Recognition: options.recognition === false ? null : FakeRecognition,
    synth: options.synth === false ? null : synth,
    makeUtterance: (text) => ({ text, lang: "", voice: null, rate: 1, onend: null, onerror: null }) as Utterance,
    onChange: (snapshot) => snapshots.push(snapshot),
    onFinal: (text) => sent.push(text),
    ...(options.audio
      ? {
          makeAudio: (blob: Blob) => {
            const audio = new FakeAudio(blob, options.blockPlay ?? false);
            audios.push(audio);
            return audio;
          },
          audioWaitMs: 30,
        }
      : {}),
  });
  FakeRecognition.last = null;
  return { voice, synth, sent, snapshots, audios, rec: () => FakeRecognition.last! };
}

// A download we finish by hand, to test late audio.
function deferredAudio() {
  let resolve: (blob: Blob) => void = () => {};
  let signal: AbortSignal | null = null;
  const fetchAudio = (s: AbortSignal) => {
    signal = s;
    return new Promise<Blob>((r) => (resolve = r));
  };
  return { fetchAudio, arrive: () => resolve(new Blob(["mp3"])), signal: () => signal };
}
const audioOk = async () => new Blob(["mp3"]);

// ---------- Clean text for speech ----------

describe("speakableText", () => {
  it("drops markdown and reads rupees as words", () => {
    expect(speakableText("I picked **Kadai Paneer**. Total `Rs 272`, ETA 24 min.")).toBe(
      "I picked Kadai Paneer. Total 272 rupees, ETA 24 min.",
    );
    expect(speakableText("- Masala Dosa: Rs. 1,250\n- Idli: ₹99")).toBe("Masala Dosa: 1250 rupees. Idli: 99 rupees.");
    expect(speakableText("See [your orders](https://x.example/orders) or https://x.example")).toBe("See your orders or.");
  });

  it("uses रुपये for Hindi", () => {
    expect(speakableText("कुल Rs 272 है।", "hi-IN")).toBe("कुल 272 रुपये है।");
  });

  it("gives an empty string for an empty reply", () => {
    expect(speakableText("  **  ")).toBe("");
  });
});

// ---------- Small helpers ----------

describe("voice helpers", () => {
  it("finds SpeechRecognition or webkitSpeechRecognition, else null", () => {
    expect(findRecognition({ SpeechRecognition: FakeRecognition })).toBe(FakeRecognition);
    expect(findRecognition({ webkitSpeechRecognition: FakeRecognition })).toBe(FakeRecognition);
    expect(findRecognition({})).toBeNull();
  });

  it("friendly words for each error; nothing for our own cancel", () => {
    expect(voiceErrorMessage("not-allowed")).toContain("permission was denied");
    expect(voiceErrorMessage("no-speech")).toContain("didn't hear anything");
    expect(voiceErrorMessage("audio-capture")).toContain("No microphone");
    expect(voiceErrorMessage("network")).toContain("internet");
    expect(voiceErrorMessage("aborted")).toBeNull();
  });

  it("picks a matching Indian voice, or lets the browser choose", () => {
    const voices = [
      { lang: "en-US", name: "Samantha" },
      { lang: "en_IN", name: "Rishi" },
      { lang: "hi-IN", name: "Lekha" },
    ];
    expect(pickVoice(voices, "en-IN")?.name).toBe("Rishi");
    expect(pickVoice(voices, "hi-IN")?.name).toBe("Lekha");
    expect(pickVoice([{ lang: "en-GB", name: "Google English India" }], "en-IN")?.name).toBe("Google English India");
    expect(pickVoice([{ lang: "en-US", name: "Samantha" }], "en-IN")).toBeNull();
  });

  it('"Speak replies" turns on after the first voice message, unless the user turned it off', () => {
    expect(speakSettingAfterVoiceMessage(null)).toBe("on");
    expect(speakSettingAfterVoiceMessage("on")).toBe("on");
    expect(speakSettingAfterVoiceMessage("off")).toBe("off");
  });

  it("speaks a reply only if it finished, the switch is on and the page is in view", () => {
    const base = { enabled: true, outcome: "done" as const, pageHidden: false, text: "Order placed." };
    expect(shouldSpeakReply(base)).toBe(true);
    expect(shouldSpeakReply({ ...base, enabled: false })).toBe(false);
    expect(shouldSpeakReply({ ...base, pageHidden: true })).toBe(false);
    expect(shouldSpeakReply({ ...base, outcome: "stopped" })).toBe(false);
    expect(shouldSpeakReply({ ...base, outcome: "failed" })).toBe(false);
    expect(shouldSpeakReply({ ...base, text: " " })).toBe(false);
  });
});

// ---------- The controller ----------

describe("createVoice: listening", () => {
  it("shows the words live, then sends them as heard when the user finishes", () => {
    const { voice, sent, snapshots, rec } = setup();
    expect(voice.start("hi-IN")).toBe(true);
    expect(rec().lang).toBe("hi-IN");
    expect(rec().interimResults).toBe(true);
    expect(voice.snapshot().listening).toBe(true);

    rec().hear([["दो चिकन", false]]);
    expect(voice.snapshot().heard).toBe("दो चिकन");
    rec().hear([["दो चिकन बिरयानी भेज दो", true]]);
    voice.finish();

    expect(sent).toEqual(["दो चिकन बिरयानी भेज दो"]); // exactly as heard
    expect(voice.snapshot()).toEqual({ listening: false, speaking: false, heard: "", error: null });
    expect(snapshots.some((s) => s.heard === "दो चिकन")).toBe(true);
  });

  it("cancel throws the words away and sends nothing", () => {
    const { voice, sent, rec } = setup();
    voice.start("en-IN");
    rec().hear([["order a masala dosa", false]]);
    voice.cancel();
    expect(sent).toEqual([]);
    expect(voice.snapshot().listening).toBe(false);
    expect(voice.snapshot().error).toBeNull();
  });

  it("turns errors into friendly words and sends nothing", () => {
    for (const [code, words] of [
      ["not-allowed", "permission was denied"],
      ["no-speech", "didn't hear"],
      ["audio-capture", "No microphone"],
      ["network", "internet"],
    ]) {
      const { voice, sent, rec } = setup();
      voice.start("en-IN");
      rec().hear([["half a sent", false]]);
      rec().fail(code);
      expect(sent).toEqual([]);
      expect(voice.snapshot().error).toContain(words);
    }
  });

  it("does nothing when the browser has no speech input", () => {
    const { voice, rec } = setup({ recognition: false });
    expect(voice.start("en-IN")).toBe(false);
    expect(rec()).toBeNull();
  });

  it("the mic is off while Genie is thinking, so two messages never overlap", () => {
    const { voice, sent, rec } = setup();
    voice.start("en-IN");
    rec().hear([["yes", false]]);
    voice.setBusy(true); // a message was sent another way (typed, or an example button)
    expect(voice.snapshot().listening).toBe(false);
    expect(sent).toEqual([]);
    expect(voice.start("en-IN")).toBe(false);
    voice.setBusy(false);
    expect(voice.start("en-IN")).toBe(true);
  });
});

describe("createVoice: never listen while speaking", () => {
  it("starting the mic stops Genie's voice first", () => {
    const { voice, synth } = setup();
    voice.speak("Shall I place the order?", "en-IN");
    expect(synth.speaking).toBe(true);
    expect(voice.start("en-IN")).toBe(true);
    expect(synth.speaking).toBe(false);
    expect(voice.snapshot().speaking).toBe(false);
  });

  it("if the voice cannot be stopped, the mic does not start", () => {
    const { voice, synth, rec } = setup();
    voice.speak("Shall I place the order?", "en-IN");
    synth.stuck = true;
    expect(voice.start("en-IN")).toBe(false);
    expect(rec()).toBeNull(); // no recognition was even created
  });

  it("does not speak while the mic is on", () => {
    const { voice, synth } = setup();
    voice.start("en-IN");
    expect(voice.speak("Order placed.", "en-IN")).toBe(false);
    expect(synth.spoken).toEqual([]);
  });

  it("speaks clean text with a matching Indian voice, and knows when it is done", () => {
    const { voice, synth } = setup();
    voice.speak("Total **Rs 272**.", "hi-IN");
    const utterance = synth.spoken[0] as Utterance;
    expect(utterance.text).toBe("Total 272 रुपये.");
    expect(utterance.lang).toBe("hi-IN");
    expect(utterance.voice?.name).toBe("Lekha");
    expect(voice.snapshot().speaking).toBe(true);
    synth.finishSpeaking();
    expect(voice.snapshot().speaking).toBe(false);
  });

  it("stopSpeaking cancels the voice (used on send, Stop, new chat and leaving the page)", () => {
    const { voice, synth } = setup();
    voice.speak("A long reply.", "en-IN");
    voice.stopSpeaking();
    expect(synth.speaking).toBe(false);
    expect(voice.snapshot().speaking).toBe(false);
  });

  it("works without speechSynthesis", () => {
    const { voice } = setup({ synth: false });
    expect(voice.speak("Hello.", "en-IN")).toBe(false);
    expect(voice.start("en-IN")).toBe(true);
  });
});

describe("speakReply: the server's audio, with the browser voice as a fallback", () => {
  it("plays the server's audio, and frees it when it ends", async () => {
    const { voice, synth, audios } = setup({ audio: true });
    expect(await voice.speakReply(audioOk, "Order placed.", "en-IN")).toBe("audio");
    expect(audios[0].playing).toBe(true);
    expect(voice.snapshot().speaking).toBe(true);
    expect(synth.spoken).toEqual([]); // no browser voice on top
    audios[0].end();
    expect(audios[0].freed).toBe(true);
    expect(voice.snapshot().speaking).toBe(false);
  });

  it("uses the browser voice when the server fails", async () => {
    const { voice, synth, audios } = setup({ audio: true });
    const failing = async () => {
      throw new Error("503 VOICE_CREDIT_USED_UP");
    };
    expect(await voice.speakReply(failing, "Order placed.", "en-IN")).toBe("browser");
    expect(audios).toEqual([]);
    expect((synth.spoken[0] as Utterance).text).toBe("Order placed.");
  });

  it("stops waiting after audioWaitMs, uses the browser voice, and aborts the download", async () => {
    const { voice, synth, audios } = setup({ audio: true });
    const slow = deferredAudio();
    const started = Date.now();
    expect(await voice.speakReply(slow.fetchAudio, "Order placed.", "en-IN")).toBe("browser");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(slow.signal()?.aborted).toBe(true);
    slow.arrive(); // arrives after we gave up: never played
    await Promise.resolve();
    expect(audios).toEqual([]);
    expect(synth.spoken).toHaveLength(1);
  });

  it("the real wait is 6 s in the browser (the server gives up at 5 s)", async () => {
    const { AUDIO_WAIT_MS } = await import("./voice.js");
    expect(AUDIO_WAIT_MS).toBe(6000);
  });

  it("when the browser blocks play(), frees the audio and uses the browser voice silently", async () => {
    const { voice, synth, audios } = setup({ audio: true, blockPlay: true });
    expect(await voice.speakReply(audioOk, "Order placed.", "en-IN")).toBe("browser");
    expect(audios[0].freed).toBe(true);
    expect(voice.snapshot().error).toBeNull(); // silently: no error shown
    expect((synth.spoken[0] as Utterance).text).toBe("Order placed.");
  });

  it("late audio for an old reply never starts: stopped while waiting", async () => {
    const { voice, synth, audios } = setup({ audio: true });
    const late = deferredAudio();
    const result = voice.speakReply(late.fetchAudio, "Shall I place the order?", "en-IN");
    voice.stopSpeaking(); // Send, Stop, New chat, or leaving the page
    late.arrive();
    expect(await result).toBe("dropped");
    expect(audios).toEqual([]);
    expect(synth.spoken).toEqual([]);
  });

  it("late audio for an old reply never starts: a newer reply came", async () => {
    const { voice, audios } = setup({ audio: true });
    const old = deferredAudio();
    const first = voice.speakReply(old.fetchAudio, "Old reply.", "en-IN");
    const second = voice.speakReply(audioOk, "New reply.", "en-IN");
    old.arrive();
    expect(await first).toBe("dropped");
    expect(await second).toBe("audio");
    expect(audios).toHaveLength(1);
  });

  it("never listens while audio is playing: the mic stops and frees the audio first", async () => {
    const { voice, audios, rec } = setup({ audio: true });
    await voice.speakReply(audioOk, "Shall I place the order?", "en-IN");
    expect(audios[0].playing).toBe(true);
    expect(voice.start("en-IN")).toBe(true);
    expect(audios[0].playing).toBe(false);
    expect(audios[0].freed).toBe(true);
    expect(rec().started).toBe(true);
    expect(voice.snapshot().speaking).toBe(false);
  });

  it("the mic started while the audio downloads: the audio never plays", async () => {
    const { voice, audios } = setup({ audio: true });
    const late = deferredAudio();
    const result = voice.speakReply(late.fetchAudio, "Shall I place the order?", "en-IN");
    voice.start("en-IN");
    late.arrive();
    expect(await result).toBe("dropped");
    expect(audios).toEqual([]);
    expect(voice.snapshot().listening).toBe(true);
  });

  it("does not speak while the mic is on", async () => {
    const { voice, audios } = setup({ audio: true });
    voice.start("en-IN");
    let asked = false;
    const fetchAudio = async () => {
      asked = true;
      return new Blob(["mp3"]);
    };
    expect(await voice.speakReply(fetchAudio, "Order placed.", "en-IN")).toBe("skipped");
    expect(asked).toBe(false);
    expect(audios).toEqual([]);
  });

  it("stopSpeaking stops the audio and frees its memory", async () => {
    const { voice, audios } = setup({ audio: true });
    await voice.speakReply(audioOk, "A long reply.", "en-IN");
    voice.stopSpeaking();
    expect(audios[0].playing).toBe(false);
    expect(audios[0].freed).toBe(true);
    expect(voice.snapshot().speaking).toBe(false);
  });
});

describe("the browser voice (fallback) sounds better", () => {
  it("prefers a better quality voice of the same language", () => {
    const voices = [
      { lang: "en-IN", name: "Rishi" },
      { lang: "en-IN", name: "Microsoft Neerja Online (Natural) - English (India)" },
      { lang: "hi-IN", name: "Lekha" },
      { lang: "hi-IN", name: "Google हिन्दी" },
    ];
    expect(pickVoice(voices, "en-IN")?.name).toBe("Microsoft Neerja Online (Natural) - English (India)");
    expect(pickVoice(voices, "hi-IN")?.name).toBe("Google हिन्दी");
  });

  it("speaks a little slower than normal", () => {
    const { voice, synth } = setup();
    voice.speak("Order placed.", "en-IN");
    expect(synth.spoken[0].rate).toBe(BROWSER_SPEECH_RATE);
    expect(BROWSER_SPEECH_RATE).toBeLessThan(1);
  });
});
