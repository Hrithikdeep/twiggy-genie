// The main screen: chat in the centre, live cart on the right.
// On small screens the cart opens from a bar at the bottom.
import { useEffect, useRef, useState } from "react";
import type { Profile } from "../api.js";
import { CartPanel } from "../components/CartPanel.js";
import { ChatThread } from "../components/ChatThread.js";
import { Composer } from "../components/Composer.js";
import { Loading } from "../components/States.js";
import { cartRuleHint, rulesInForce } from "../lib/rules.js";
import { useChat } from "../lib/use-chat.js";

export function ChatPage({ profile }: { profile: Profile }) {
  const chat = useChat();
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
          <button type="button" className="button button-secondary button-small" onClick={chat.newChat} disabled={chat.streaming}>
            New chat
          </button>
        </div>
        <div className="chat-scroll">
          {chat.restoring ? (
            <Loading label="Loading your chat" />
          ) : (
            <ChatThread items={chat.items} cart={chat.cart} streaming={chat.streaming} onSend={chat.send} onRetry={chat.retry} />
          )}
        </div>
        <Composer streaming={chat.streaming} onSend={chat.send} onStop={chat.stop} />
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
