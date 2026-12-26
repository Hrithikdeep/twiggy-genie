// Voice in and out with the browser's own SpeechRecognition and speechSynthesis.
// No package, and we never store audio. The browser objects come in as
// arguments, so tests can pass fake ones.
//
// The most important rule: never listen while Genie is speaking, so the mic
// can't hear Genie ask "Shall I place the order?" and send that as a yes.
// (Even then, a spoken yes is a normal chat message: the server gate decides.)
import { speakableText } from "../../../server/src/voice/speech-text.js";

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
  rate: number;
  onend: (() => void) | null;
  onerror: (() => void) | null;
}
export interface SynthLike {
  speaking: boolean;
  speak(utterance: UtteranceLike): void;
  cancel(): void;
  getVoices(): VoiceLike[];
}

// Genie's reply as audio from our server (Sarvam). stop() pauses it AND frees its memory.
export interface PlayingAudio {
  play(): Promise<void>; // rejected when the browser blocks or can't play it
  stop(): void;
  onended: (() => void) | null;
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

// The browser voice (the fallback): a matching Indian voice, the best quality
// one first. Voices named "Natural", "Neural", "Premium", "Enhanced" or
// "Google" usually sound much less robotic. null = let the browser choose.
const GOOD_VOICE = /natural|neural|premium|enhanced|google/i;

export function pickVoice(voices: VoiceLike[], lang: VoiceLang): VoiceLike | null {
  const clean = (value: string) => value.replace("_", "-").toLowerCase();
  const base = lang.split("-")[0]; // "en" or "hi"
  const exact = voices.filter((voice) => clean(voice.lang) === lang.toLowerCase());
  // No exact match: any Hindi voice, or an English voice made for India.
  // (An American English voice is not "Indian", so then the browser chooses.)
  const near = voices.filter(
    (voice) => clean(voice.lang).split("-")[0] === base && (base === "hi" || /india/i.test(voice.name)),
  );
  const candidates = exact.length > 0 ? exact : near;
  return candidates.find((voice) => GOOD_VOICE.test(voice.name)) ?? candidates[0] ?? null;
}

export const BROWSER_SPEECH_RATE = 0.95; // a little slower than normal sounds more natural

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
  makeAudio?: (audio: Blob) => PlayingAudio; // missing = only the browser voice
  audioWaitMs?: number; // how long to wait for the server's audio (default AUDIO_WAIT_MS)
};

export const AUDIO_WAIT_MS = 6000; // the server gives up at 5 s; then the browser voice speaks

// How a reply was read: our audio, the browser voice, not at all (mic on or
// nothing to say), or dropped because it was stopped or a newer reply came.
export type SpokenWith = "audio" | "browser" | "skipped" | "dropped";

export function createVoice(deps: VoiceDeps) {
  let state: VoiceSnapshot = { listening: false, speaking: false, heard: "", error: null };
  let recognition: RecognitionLike | null = null;
  let cancelled = false;
  let busy = false; // Genie is thinking: the mic is off, so two messages never overlap
  // Every stop adds 1. A reply that was waiting for its audio checks this
  // number afterwards: if it changed, the audio is late and must never play.
  let replyNumber = 0;
  let audio: PlayingAudio | null = null; // the audio playing right now
  let waiting: AbortController | null = null; // the audio download we are waiting for

  const set = (change: Partial<VoiceSnapshot>) => {
    state = { ...state, ...change };
    deps.onChange(state);
  };

  // Stops everything that speaks: our audio (and frees it), a download in
  // progress, and the browser voice.
  function stopSpeaking() {
    replyNumber++;
    waiting?.abort();
    waiting = null;
    audio?.stop();
    audio = null;
    deps.synth?.cancel();
    if (state.speaking) set({ speaking: false });
  }

  // Starts the mic. false = not started (no support, Genie busy, or still speaking).
  function start(lang: VoiceLang): boolean {
    if (!deps.Recognition || busy || state.listening) return false;
    stopSpeaking();
    if (deps.synth?.speaking || audio !== null) return false; // never listen while speaking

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
    utterance.rate = BROWSER_SPEECH_RATE;
    utterance.onend = () => set({ speaking: false });
    utterance.onerror = () => set({ speaking: false });
    set({ speaking: true });
    synth.speak(utterance);
    return true;
  }

  // Reads a finished reply: the server's audio if it comes in time and plays,
  // otherwise the browser voice, silently. fetchAudio gets a signal that is
  // aborted when we stop waiting.
  async function speakReply(fetchAudio: (signal: AbortSignal) => Promise<Blob>, text: string, lang: VoiceLang): Promise<SpokenWith> {
    if (state.listening || speakableText(text, lang) === "") return "skipped";
    stopSpeaking(); // one reply at a time
    const mine = replyNumber;
    const isOld = () => mine !== replyNumber;

    if (deps.makeAudio) {
      const controller = new AbortController();
      waiting = controller;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tooSlow = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), deps.audioWaitMs ?? AUDIO_WAIT_MS);
      });
      const blob = await Promise.race([fetchAudio(controller.signal).catch(() => null), tooSlow]);
      clearTimeout(timer);
      controller.abort(); // stop a download that is still running
      if (waiting === controller) waiting = null;
      if (isOld()) return "dropped"; // stopped, or a newer reply, while we waited

      if (blob) {
        const playing = deps.makeAudio(blob);
        audio = playing;
        playing.onended = () => {
          if (audio !== playing) return;
          playing.stop(); // frees the memory
          audio = null;
          set({ speaking: false });
        };
        set({ speaking: true });
        try {
          await playing.play();
          return "audio";
        } catch {
          // The browser blocked it or can't play it: free it, then use the browser voice.
          playing.stop();
          if (audio === playing) audio = null;
          set({ speaking: false });
          if (isOld()) return "dropped";
        }
      }
    }
    return speak(text, lang) ? "browser" : "skipped";
  }

  // While Genie thinks, the mic is off. A mic that is on now is cancelled.
  function setBusy(value: boolean) {
    busy = value;
    if (value) cancel();
  }

  function clearError() {
    if (state.error) set({ error: null });
  }

  return { start, finish, cancel, speak, speakReply, stopSpeaking, setBusy, clearError, snapshot: () => state };
}

export type VoiceController = ReturnType<typeof createVoice>;
