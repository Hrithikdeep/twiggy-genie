// The main screen: chat in the centre, live cart on the right.
// On small screens the cart opens from a bar at the bottom.
import { useEffect, useRef, useState } from "react";
import type { Profile } from "../api.js";
import { CartPanel } from "../components/CartPanel.js";
import { ChatThread } from "../components/ChatThread.js";
import { Composer } from "../components/Composer.js";
import { Loading } from "../components/States.js";
import { cartRuleHint, rulesInForce } from "../lib/rules.js";
import { latestReply } from "../lib/chat-items.js";
import { useChat } from "../lib/use-chat.js";
import { useVoice } from "../lib/use-voice.js";

export function ChatPage({ profile }: { profile: Profile }) {
  const chat = useChat();
  const voice = useVoice((heard) => void sendMessage(heard, true));
  const { setBusy, stopSpeaking } = voice;

  // Every message goes through here, typed or spoken. A spoken one is a normal
  // chat message: the server gate decides about orders, never a voice shortcut.
  async function sendMessage(text: string, spoken = false) {
    stopSpeaking();
    if (spoken) voice.afterVoiceMessage();
    const result = await chat.send(text, { spoken });
    voice.speakReply(result); // only if it finished, the switch is on and the page is in view
  }

  // While Genie thinks, the mic is off, so two messages never overlap.
  useEffect(() => setBusy(chat.streaming), [setBusy, chat.streaming]);

  const stop = () => {
    stopSpeaking();
    chat.stop();
  };
  const playAgain = () => {
    const id = chat.currentConversationId();
    const reply = latestReply(chat.items);
    if (id && reply) voice.playAgain(id, reply.text);
  };
  const retry = () => {
    stopSpeaking();
    chat.retry();
  };
  const newChat = () => {
    stopSpeaking();
    chat.newChat();
  };
  const [cartOpen, setCartOpen] = useState(false); // the mobile sheet
  const sheetRef = useRef<HTMLDivElement>(null);

  // The mobile sheet: focus it when it opens, close it with Escape.
  useEffect(() => {
    if (!cartOpen) return;
    sheetRef.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setCartOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cartOpen]);

  const rules = rulesInForce(profile, chat.chatRules);
  const itemCount = chat.cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  const cartPanel = (
    <CartPanel
      cart={chat.cart}
      error={chat.cartError}
      busy={chat.streaming}
      onChange={chat.setCart}
      onReload={chat.loadCart}
      ruleHint={cartRuleHint(profile, chat.chatRules)}
    />
  );

  return (
    <div className="chat-layout">
      <main className="chat-main" id="main" tabIndex={-1}>
        <div className="chat-toolbar">
          <div className="rules">
            <span className="rules-label" id="rules-label">
              Rules in force
            </span>
            <ul className="chips" aria-labelledby="rules-label">
              {rules.map((rule) => (
                <li key={rule} className="chip">
                  {rule}
                </li>
              ))}
            </ul>
            <a className="rules-edit" href="#/profile">
              Edit<span className="visually-hidden"> your rules in the profile</span>
            </a>
          </div>
          <button type="button" className="button button-secondary button-small" onClick={newChat} disabled={chat.streaming}>
            New chat
          </button>
        </div>
        <div className="chat-scroll">
          {chat.restoring ? (
            <Loading label="Loading your chat" />
          ) : (
            <ChatThread
              items={chat.items}
              cart={chat.cart}
              streaming={chat.streaming}
              onSend={(text) => void sendMessage(text)}
              onRetry={retry}
              onPlayAgain={voice.canSpeak ? playAgain : undefined}
            />
          )}
        </div>
        <Composer streaming={chat.streaming} onSend={(text) => void sendMessage(text)} onStop={stop} voice={voice} />
      </main>

      <aside className="cart-side" aria-label="Cart">
        {cartPanel}
      </aside>

      {/* Mobile: a bar that opens the cart as a bottom sheet. */}
      <button type="button" className="cart-bar" onClick={() => setCartOpen(true)} aria-haspopup="dialog">
        <span>
          Cart: {itemCount} {itemCount === 1 ? "item" : "items"}
          {chat.cart && itemCount > 0 ? `, Rs ${chat.cart.subtotal}` : ""}
        </span>
        <span className="cart-bar-open">Open</span>
      </button>
      {cartOpen && (
        <div className="sheet-backdrop" onClick={() => setCartOpen(false)}>
          <div
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Cart"
            tabIndex={-1}
            ref={sheetRef}
            onClick={(event) => event.stopPropagation()}
          >
            <button type="button" className="link-button sheet-close" onClick={() => setCartOpen(false)}>
              Close
            </button>
            {cartPanel}
          </div>
        </div>
      )}
    </div>
  );
}
