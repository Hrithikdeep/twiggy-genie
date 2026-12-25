// The list of chat items, or example prompts when the chat is empty.
import { useEffect, useRef } from "react";
import type { Cart } from "../api.js";
import { type ChatItem, latestPreviewInfo } from "../lib/chat-items.js";
import { renderText } from "../lib/render-text.js";
import { Notice } from "./Notice.js";
import { OrderCard } from "./OrderCard.js";
import { PreviewCard } from "./PreviewCard.js";
import { ToolStep } from "./ToolStep.js";

export const EXAMPLE_PROMPTS = [
  "Order something spicy and veg under 300",
  "Get me a light jain lunch",
  "Show me Chinese options that arrive in 30 minutes",
  "Bhai kuch paneer wala bhej do, 400 ke andar",
];

type Props = {
  items: ChatItem[];
  cart: Cart | null;
  streaming: boolean;
  onSend: (message: string) => void;
  onRetry: () => void;
};

export function ChatThread({ items, cart, streaming, onSend, onRetry }: Props) {
  const endRef = useRef<HTMLDivElement>(null);

  // Keep the newest message in view.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [items]);

  if (items.length === 0) {
    return (
      <div className="chat-empty">
        <h2>What would you like to eat?</h2>
        <p className="muted">Genie searches, fills your cart and shows a preview. Nothing is ordered until you say yes.</p>
        <ul className="example-prompts">
          {EXAMPLE_PROMPTS.map((prompt) => (
            <li key={prompt}>
              <button type="button" className="example-prompt" onClick={() => onSend(prompt)} disabled={streaming}>
                {prompt}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  const latest = latestPreviewInfo(items);
  const lastItem = items.at(-1);

  return (
    <div className="chat-items">
      {items.map((item) => {
        switch (item.kind) {
          case "user":
            return (
              <div key={item.id} className="bubble bubble-user">
                <span className="visually-hidden">You said: </span>
                {item.text}
              </div>
            );
          case "assistant":
            return (
              <div key={item.id} className="bubble bubble-genie">
                <span className="visually-hidden">Genie said: </span>
                {renderText(item.text)}
              </div>
            );
          case "tool":
            return <ToolStep key={item.id} item={item} />;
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
          Genie is thinking...
        </p>
      )}
      <div ref={endRef} />
    </div>
  );
}
