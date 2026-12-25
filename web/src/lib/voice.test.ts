// Voice logic with fake SpeechRecognition and speechSynthesis objects. No browser needed.
import { describe, expect, it } from "vitest";
import { speakableText } from "./speech-text.js";
import {
  createVoice,
  findRecognition,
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

function setup(options: { recognition?: boolean; synth?: boolean } = {}) {
  const synth = new FakeSynth();
  const sent: string[] = [];
  const snapshots: VoiceSnapshot[] = [];
  const voice = createVoice({
    Recognition: options.recognition === false ? null : FakeRecognition,
    synth: options.synth === false ? null : synth,
    makeUtterance: (text) => ({ text, lang: "", voice: null, onend: null, onerror: null }) as Utterance,
    onChange: (snapshot) => snapshots.push(snapshot),
    onFinal: (text) => sent.push(text),
  });
  FakeRecognition.last = null;
  return { voice, synth, sent, snapshots, rec: () => FakeRecognition.last! };
}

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
