// The message box. Enter sends, Shift+Enter adds a new line. Stop while Genie replies.
import { type FormEvent, type KeyboardEvent, useState } from "react";

const MAX_LENGTH = 1000; // same limit as the server

export function Composer({ streaming, onSend, onStop }: { streaming: boolean; onSend: (text: string) => void; onStop: () => void }) {
  const [text, setText] = useState("");

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (streaming || text.trim() === "") return;
    onSend(text);
    setText("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) submit(event);
  }

  return (
    <form className="composer" onSubmit={submit}>
      <label htmlFor="message" className="visually-hidden">
        Message Genie
      </label>
      <textarea
        id="message"
        rows={1}
        value={text}
        maxLength={MAX_LENGTH}
        placeholder="Message Genie..."
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {streaming ? (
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
    </form>
  );
}
