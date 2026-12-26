// The chat: user bubbles, Genie's plain text, one block of tool steps per reply,
// and cards for previews, orders and notices. Example prompts when it is empty.
import { useEffect, useRef } from "react";
import type { Cart } from "../api.js";
import { type ChatItem, groupItems, latestPreviewInfo, latestReply } from "../lib/chat-items.js";
import { renderText } from "../lib/render-text.js";
import { greetingFor } from "../lib/suggestions.js";
import { Notice } from "./Notice.js";
import { OrderCard } from "./OrderCard.js";
import { PreviewCard } from "./PreviewCard.js";
import { SuggestionCards } from "./SuggestionCards.js";
import { ToolSteps } from "./ToolStep.js";
import { UsualCard } from "./UsualCard.js";

const EXAMPLE_PROMPTS = [
  { text: "Order something spicy and veg under 300" },
  { text: "Get me a light jain lunch" },
  { text: "Show me Chinese options that arrive in 30 minutes" },
  { text: "Bhai kuch paneer wala bhej do, 400 ke andar", note: "Hinglish works too" },
];

const HOW_IT_WORKS = [
  { title: "Ask", text: "A dish, a mood, a budget or a time." },
  { title: "Checked", text: "Every dish is checked against your rules, in code." },
  { title: "Say yes", text: "Nothing is ordered until you confirm." },
];

type Props = {
  items: ChatItem[];
  cart: Cart | null;
  streaming: boolean;
  onSend: (message: string) => void;
  onRetry: () => void;
  onPlayAgain?: () => void; // read Genie's latest reply aloud again
};

export function ChatThread({ items, cart, streaming, onSend, onRetry, onPlayAgain }: Props) {
  const endRef = useRef<HTMLDivElement>(null);

  // Keep the newest message in view.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [items]);

  if (items.length === 0) {
    return (
      <div className="chat-empty">
        <h2>{greetingFor(new Date())}. What would you like to eat?</h2>
        <p className="muted">Say it the way you would tell a friend. Genie finds it and fills your cart.</p>
        <ol className="how-steps">
          {HOW_IT_WORKS.map((step, index) => (
            <li key={step.title}>
              <span className="how-number" aria-hidden="true">
                {index + 1}
              </span>
              <span>
                <strong>{step.title}</strong>
                <span className="muted">{step.text}</span>
              </span>
            </li>
          ))}
        </ol>
        <UsualCard onSend={onSend} disabled={streaming} />
        <SuggestionCards onSend={onSend} disabled={streaming} />
        <section aria-labelledby="examples-label">
        <h3 className="section-label" id="examples-label">Try one</h3>
        <ul className="example-prompts">
          {EXAMPLE_PROMPTS.map((prompt) => (
            <li key={prompt.text}>
              <button type="button" className="example-prompt" onClick={() => onSend(prompt.text)} disabled={streaming}>
                <span>{prompt.text}</span>
                {prompt.note && <span className="example-note">{prompt.note}</span>}
              </button>
            </li>
          ))}
        </ul>
        </section>
      </div>
    );
  }

  const latest = latestPreviewInfo(items);
  const lastItem = items.at(-1);
  // "Play again" goes on the last text bubble of Genie's newest reply.
  const playAgainId = onPlayAgain && !streaming ? (latestReply(items)?.id ?? null) : null;

  return (
    <div className="chat-items">
      {groupItems(items).map((item) => {
        switch (item.kind) {
          case "user":
            return (
              <div key={item.id} className="bubble-user">
                {/* A voice message is shown exactly as heard, so the user can spot a mistake before saying yes. */}
                {item.spoken && <span className="bubble-heard">Heard by voice</span>}
                <span className="visually-hidden">You said: </span>
                {item.text}
              </div>
            );
          case "assistant":
            return (
              <div key={item.id} className="genie-text">
                <span className="visually-hidden">Genie said: </span>
                {renderText(item.text)}
                {item.id === playAgainId && (
                  <button type="button" className="button button-secondary button-small play-again" onClick={onPlayAgain}>
                    Play again<span className="visually-hidden"> Genie's reply</span>
                  </button>
                )}
              </div>
            );
          case "steps":
            return <ToolSteps key={item.id} tools={item.tools} />;
          case "preview":
            return (
              <PreviewCard
                key={item.id}
                preview={item.preview}
                isLatest={item.id === latest.id}
                usedForOrder={latest.usedForOrder}
                cart={cart}
                busy={streaming}
                onAnswer={onSend}
              />
            );
          case "order":
            return <OrderCard key={item.id} order={item.order} />;
          case "notice":
            return (
              <Notice key={item.id} tone={item.tone} title={item.title}>
                {item.text && <p>{item.text}</p>}
                {item.reasons.length > 0 && (
                  <ul>
                    {item.reasons.map((reason) => (
                      <li key={reason}>{reason}</li>
                    ))}
                  </ul>
                )}
              </Notice>
            );
          case "status":
            // Shown only: never read aloud and never sent to Genie.
            return (
              <p key={item.id} className="status-line" role="status">
                {item.text}
              </p>
            );
          case "error":
            return (
              <Notice key={item.id} tone="danger" title={item.message}>
                {item.canRetry && item === lastItem && !streaming && (
                  <button type="button" className="button button-secondary button-small" onClick={onRetry}>
                    Try again
                  </button>
                )}
              </Notice>
            );
        }
      })}
      {streaming && lastItem?.kind === "user" && (
        <p className="muted thinking" role="status">
          <span className="thinking-dots" aria-hidden="true" />
          Genie is thinking
        </p>
      )}
      <div ref={endRef} />
    </div>
  );
}
