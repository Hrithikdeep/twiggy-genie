// The message box. Enter sends, Shift+Enter adds a new line. Stop while Genie replies.
// The mic: tap to speak, the words show live, it sends when you stop talking.
// Tap again to send now, Cancel or Escape to throw the words away.
import { type FormEvent, type KeyboardEvent, useState } from "react";
import type { Voice } from "../lib/use-voice.js";
import { VOICE_LANGS, type VoiceLang } from "../lib/voice.js";

const MAX_LENGTH = 1000; // same limit as the server

type Props = { streaming: boolean; onSend: (text: string) => void; onStop: () => void; voice: Voice };

export function Composer({ streaming, onSend, onStop, voice }: Props) {
  const [text, setText] = useState("");
  const [aboutOpen, setAboutOpen] = useState(false); // the privacy text behind "About voice"

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (streaming || voice.listening || text.trim() === "") return;
    onSend(text);
    setText("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === "Escape" && voice.listening) {
      event.preventDefault();
      voice.cancel();
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && event.target instanceof HTMLTextAreaElement) submit(event);
  }

  function onMic() {
    if (voice.listening) voice.finish();
    else voice.start();
  }

  // One short status line, read out by screen readers.
  const status = voice.listening
    ? "Listening… speak now. Tap the mic again to send, or Cancel."
    : streaming
      ? "Genie is thinking. The mic is off until the reply ends."
      : voice.speaking
        ? "Genie is speaking."
        : (voice.error ?? "");

  return (
    <form className="composer" onSubmit={submit} onKeyDown={onKeyDown}>
      <label htmlFor="message" className="visually-hidden">
        Message Genie
      </label>
      <textarea
        id="message"
        rows={1}
        value={voice.listening ? voice.heard : text}
        readOnly={voice.listening}
        maxLength={MAX_LENGTH}
        placeholder={voice.listening ? "Listening…" : "Message Genie..."}
        aria-describedby="voice-status"
        onChange={(event) => setText(event.target.value)}
      />
      {voice.supported && (
        <button
          type="button"
          className={`button button-secondary mic-button${voice.listening ? " mic-listening" : ""}`}
          onClick={onMic}
          disabled={streaming}
          aria-label={voice.listening ? "Stop listening and send" : "Speak a message"}
        >
          <MicIcon />
        </button>
      )}
      {voice.listening ? (
        <button type="button" className="button button-secondary" onClick={voice.cancel}>
          Cancel
        </button>
      ) : streaming ? (
        <button type="button" className="button button-secondary" onClick={onStop}>
          Stop
        </button>
      ) : (
        <button type="submit" className="button" disabled={text.trim() === ""}>
          Send
        </button>
      )}
      {text.length > MAX_LENGTH - 100 && (
        <p className="muted small composer-count">
          {text.length} / {MAX_LENGTH}
        </p>
      )}

      <div className="voice-bar">
        <p id="voice-status" className={`voice-status small${voice.error && !voice.listening ? " voice-error" : ""}`} role="status">
          {status}
        </p>
        {voice.speaking && (
          <button type="button" className="button button-secondary button-small" onClick={voice.stopSpeaking}>
            Stop speaking
          </button>
        )}
        {/* One compact row: language, "Speak replies", and "About voice". */}
        <div className="voice-settings">
        {voice.supported && (
          <label className="voice-option small">
            Language
            <select value={voice.lang} onChange={(event) => voice.setLang(event.target.value as VoiceLang)}>
              {VOICE_LANGS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {voice.canSpeak && (
          <label className="voice-option small">
            <input type="checkbox" checked={voice.speakReplies} onChange={(event) => voice.setSpeakReplies(event.target.checked)} />
            Speak replies
          </label>
        )}
        {/* A real button, so Enter and Space work, and screen readers hear "expanded". */}
        <button
          type="button"
          className="link-button small"
          aria-expanded={aboutOpen}
          aria-controls="voice-about"
          onClick={() => setAboutOpen((open) => !open)}
        >
          About voice
        </button>
        </div>
        <p id="voice-about" className="muted small voice-note" hidden={!aboutOpen}>
          {voice.supported
            ? "Some browsers send your speech to their own service to turn it into text. Genie's replies are sent to a speech service to be read aloud. We never store audio."
            : "Voice input is not supported in this browser. Typing works as usual. Genie's replies are sent to a speech service to be read aloud."}
        </p>
      </div>
    </form>
  );
}

function MicIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"
      />
    </svg>
  );
}
