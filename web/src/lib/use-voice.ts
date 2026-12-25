// The React side of voice.ts: the real browser objects, the saved settings
// (on this device only) and stopping the voice when the user leaves the page.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SendResult } from "./use-chat.js";
import {
  createVoice,
  findRecognition,
  type RecognitionCtor,
  shouldSpeakReply,
  speakSettingAfterVoiceMessage,
  type SynthLike,
  type UtteranceLike,
  type VoiceLang,
  type VoiceSnapshot,
} from "./voice.js";

const LANG_KEY = "tg_voice_lang";
const SPEAK_KEY = "tg_speak_replies"; // "on", "off", or missing (never chosen)

const readLang = (): VoiceLang => (localStorage.getItem(LANG_KEY) === "hi-IN" ? "hi-IN" : "en-IN");

export function useVoice(onHeard: (text: string) => void) {
  const onHeardRef = useRef(onHeard);
  onHeardRef.current = onHeard;
  const [snapshot, setSnapshot] = useState<VoiceSnapshot>({ listening: false, speaking: false, heard: "", error: null });
  const [lang, setLangState] = useState<VoiceLang>(readLang);
  const [speakReplies, setSpeakState] = useState(() => localStorage.getItem(SPEAK_KEY) === "on");

  // The browser objects, once. Either may be missing: then that half is off.
  const { Recognition, synth } = useMemo(
    () => ({
      Recognition: findRecognition(window) as RecognitionCtor | null,
      synth: "speechSynthesis" in window ? (window.speechSynthesis as unknown as SynthLike) : null,
    }),
    [],
  );
  const voice = useMemo(
    () =>
      createVoice({
        Recognition,
        synth,
        makeUtterance: (text) => new SpeechSynthesisUtterance(text) as unknown as UtteranceLike,
        onChange: setSnapshot,
        onFinal: (text) => onHeardRef.current(text),
      }),
    [Recognition, synth],
  );

  // Leaving the page or hiding it: stop speaking and stop the mic.
  useEffect(() => {
    const leave = () => {
      voice.stopSpeaking();
      voice.cancel();
    };
    const onVisibility = () => document.visibilityState === "hidden" && leave();
    window.addEventListener("pagehide", leave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", leave);
      document.removeEventListener("visibilitychange", onVisibility);
      leave(); // leaving the chat page inside the app
    };
  }, [voice]);

  const setLang = useCallback((value: VoiceLang) => {
    localStorage.setItem(LANG_KEY, value);
    setLangState(value);
  }, []);

  const setSpeakReplies = useCallback(
    (on: boolean) => {
      localStorage.setItem(SPEAK_KEY, on ? "on" : "off");
      setSpeakState(on);
      if (!on) voice.stopSpeaking();
    },
    [voice],
  );

  // After a voice message: "Speak replies" turns on, unless the user turned it off before.
  const afterVoiceMessage = useCallback(() => {
    const next = speakSettingAfterVoiceMessage(localStorage.getItem(SPEAK_KEY));
    localStorage.setItem(SPEAK_KEY, next);
    setSpeakState(next === "on");
  }, []);

  // Reads the saved settings (not React state), so a reply right after the
  // first voice message is already spoken.
  const speakReply = useCallback(
    (result: SendResult) => {
      const enabled = localStorage.getItem(SPEAK_KEY) === "on";
      const pageHidden = document.visibilityState === "hidden";
      if (shouldSpeakReply({ enabled, outcome: result.outcome, pageHidden, text: result.reply })) {
        voice.speak(result.reply, readLang());
      }
    },
    [voice],
  );

  return {
    supported: Recognition !== null, // speech input
    canSpeak: synth !== null, // speech output
    ...snapshot,
    lang,
    setLang,
    speakReplies,
    setSpeakReplies,
    start: () => voice.start(lang),
    finish: voice.finish,
    cancel: voice.cancel,
    stopSpeaking: voice.stopSpeaking,
    setBusy: voice.setBusy,
    clearError: voice.clearError,
    afterVoiceMessage,
    speakReply,
  };
}

export type Voice = ReturnType<typeof useVoice>;
