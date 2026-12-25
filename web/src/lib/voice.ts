// Voice in and out with the browser's own SpeechRecognition and speechSynthesis.
// No package, and we never store audio. The browser objects come in as
// arguments, so tests can pass fake ones.
//
// The most important rule: never listen while Genie is speaking, so the mic
// can't hear Genie ask "Shall I place the order?" and send that as a yes.
// (Even then, a spoken yes is a normal chat message: the server gate decides.)
import { speakableText } from "./speech-text.js";

export type VoiceLang = "en-IN" | "hi-IN";
export const VOICE_LANGS: { value: VoiceLang; label: string }[] = [
  { value: "en-IN", label: "English" },
  { value: "hi-IN", label: "हिन्दी (Hindi)" },
];

// ---------- The small parts of the browser objects we use ----------

type RecognitionResult = { isFinal: boolean; 0: { transcript: string } };
export type RecognitionEvent = { resultIndex: number; results: ArrayLike<RecognitionResult> };

export interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void; // stop listening and give the final words
  abort(): void; // stop listening and throw the words away
}
export type RecognitionCtor = new () => RecognitionLike;

export type VoiceLike = { lang: string; name: string };
export interface UtteranceLike {
  lang: string;
  voice: VoiceLike | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}
export interface SynthLike {
  speaking: boolean;
  speak(utterance: UtteranceLike): void;
  cancel(): void;
  getVoices(): VoiceLike[];
}

// SpeechRecognition, or Chrome and Safari's webkitSpeechRecognition. null = not supported.
export function findRecognition(win: object): RecognitionCtor | null {
  const w = win as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

// ---------- Small pure helpers ----------

// Friendly words for the recognition error codes. null = say nothing (we stopped it).
export function voiceErrorMessage(code: string): string | null {
  switch (code) {
    case "aborted":
      return null;
    case "not-allowed":
    case "service-not-allowed":
      return "Microphone permission was denied. Allow it in your browser's site settings, or type instead.";
    case "no-speech":
      return "I didn't hear anything. Tap the mic and try again.";
    case "audio-capture":
      return "No microphone was found. Connect one, or type instead.";
    case "network":
      return "Speech-to-text needs the internet, and the connection failed. Try again, or type instead.";
    case "language-not-supported":
      return "This browser can't understand speech in this language. Try the other language, or type instead.";
    default:
      return "Voice input stopped. Try again, or type instead.";
  }
}

// A matching Indian voice: the exact language ("hi-IN"), else any voice of
// that language ("hi"). null = let the browser choose from utterance.lang.
export function pickVoice(voices: VoiceLike[], lang: VoiceLang): VoiceLike | null {
  const clean = (value: string) => value.replace("_", "-").toLowerCase();
  const exact = voices.find((voice) => clean(voice.lang) === lang.toLowerCase());
  if (exact) return exact;
  const base = lang.split("-")[0]; // "en" or "hi"
  const sameLanguage = voices.filter((voice) => clean(voice.lang).split("-")[0] === base);
  const indian = sameLanguage.find((voice) => /india/i.test(voice.name));
  if (indian) return indian;
  // Any Hindi voice is fine; an American English voice is not "Indian", so let the browser choose.
  return base === "hi" ? (sameLanguage[0] ?? null) : null;
}

// "Speak replies" turns on by itself after the first voice message, unless the
// user already chose. stored: "on", "off", or null (never chosen).
export function speakSettingAfterVoiceMessage(stored: string | null): "on" | "off" {
  return stored === "off" ? "off" : "on";
}

export type ReplyOutcome = "done" | "stopped" | "failed";

// Read a reply aloud only if it finished, the switch is on and the page is in view.
export function shouldSpeakReply(options: { enabled: boolean; outcome: ReplyOutcome; pageHidden: boolean; text: string }): boolean {
  return options.enabled && options.outcome === "done" && !options.pageHidden && options.text.trim() !== "";
}

// ---------- The voice controller ----------

export type VoiceSnapshot = {
  listening: boolean;
  speaking: boolean;
  heard: string; // the words so far, shown live while the user speaks
  error: string | null;
};

export type VoiceDeps = {
  Recognition: RecognitionCtor | null;
  synth: SynthLike | null;
  makeUtterance: (text: string) => UtteranceLike;
  onChange: (snapshot: VoiceSnapshot) => void;
  onFinal: (text: string) => void; // the user finished speaking: send this
};

export function createVoice(deps: VoiceDeps) {
  let state: VoiceSnapshot = { listening: false, speaking: false, heard: "", error: null };
  let recognition: RecognitionLike | null = null;
  let cancelled = false;
  let busy = false; // Genie is thinking: the mic is off, so two messages never overlap

  const set = (change: Partial<VoiceSnapshot>) => {
    state = { ...state, ...change };
    deps.onChange(state);
  };

  function stopSpeaking() {
    deps.synth?.cancel();
    if (state.speaking) set({ speaking: false });
  }

  // Starts the mic. false = not started (no support, Genie busy, or still speaking).
  function start(lang: VoiceLang): boolean {
    if (!deps.Recognition || busy || state.listening) return false;
    stopSpeaking();
    if (deps.synth?.speaking) return false; // never listen while speaking

    const rec = new deps.Recognition();
    rec.lang = lang;
    rec.interimResults = true; // words appear while the user speaks
    rec.continuous = false; // one message: it ends when the user stops talking
    let finalText = "";
    let errorText: string | null = null;

    rec.onresult = (event) => {
      let interim = "";
      finalText = "";
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interim += result[0].transcript;
      }
      set({ heard: `${finalText}${interim}`.trim() });
    };
    rec.onerror = (event) => {
      errorText = voiceErrorMessage(event.error);
    };
    rec.onend = () => {
      recognition = null;
      const text = (finalText || state.heard).trim();
      const send = !cancelled && errorText === null && text !== "";
      set({ listening: false, heard: "", error: errorText });
      if (send) deps.onFinal(text);
    };

    cancelled = false;
    recognition = rec;
    set({ listening: true, heard: "", error: null });
    try {
      rec.start();
    } catch {
      recognition = null;
      set({ listening: false, error: voiceErrorMessage("unknown") });
      return false;
    }
    return true;
  }

  // The user is done: stop and send what was heard.
  function finish() {
    recognition?.stop();
  }

  // Throw the words away.
  function cancel() {
    if (!recognition) return;
    cancelled = true;
    recognition.abort();
  }

  // Read a reply aloud. Never while the mic is on: the user's words come first.
  function speak(text: string, lang: VoiceLang): boolean {
    const synth = deps.synth;
    const words = speakableText(text, lang);
    if (!synth || state.listening || words === "") return false;
    synth.cancel(); // only one reply at a time
    const utterance = deps.makeUtterance(words);
    utterance.lang = lang;
    utterance.voice = pickVoice(synth.getVoices(), lang);
    utterance.onend = () => set({ speaking: false });
    utterance.onerror = () => set({ speaking: false });
    set({ speaking: true });
    synth.speak(utterance);
    return true;
  }

  // While Genie thinks, the mic is off. A mic that is on now is cancelled.
  function setBusy(value: boolean) {
    busy = value;
    if (value) cancel();
  }

  function clearError() {
    if (state.error) set({ error: null });
  }

  return { start, finish, cancel, speak, stopSpeaking, setBusy, clearError, snapshot: () => state };
}

export type VoiceController = ReturnType<typeof createVoice>;
