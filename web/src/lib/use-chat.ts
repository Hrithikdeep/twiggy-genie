// The chat's state and actions: send, stop, try again, new chat, and restore
// after a page refresh. The cart lives here too, because chat events change it.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api, type Cart, type Diet, friendlyMessage } from "../api.js";
import {
  applyEvent,
  applyOrderUpdate,
  type ChatEvent,
  type ChatItem,
  messagesToItems,
  retryMessage,
  withSeenStatusLines,
} from "./chat-items.js";
import { liveOrders, loadSeenStatus, rememberSeenStatus } from "./live-orders.js";
import { createSseParser } from "./sse.js";
import type { ReplyOutcome } from "./voice.js";

// What send() tells the caller: how the reply ended, its text and its
// conversation (to read it aloud).
export type SendResult = { outcome: ReplyOutcome; reply: string; conversationId: string | null };
const NOT_SENT: SendResult = { outcome: "failed", reply: "", conversationId: null };

const STORAGE_KEY = "tg_conversation"; // the current conversation id, for page refreshes

export type ChatRules = { diet: Diet | null; avoid_allergens: string[] };
const NO_CHAT_RULES: ChatRules = { diet: null, avoid_allergens: [] };

export function useChat() {
  const [items, setItems] = useState<ChatItem[]>([]);
  const [cart, setCart] = useState<Cart | null>(null);
  const [cartError, setCartError] = useState<string | null>(null);
  const [chatRules, setChatRules] = useState<ChatRules>(NO_CHAT_RULES);
  const [restoring, setRestoring] = useState(true);
  const [streaming, setStreaming] = useState(false);

  const conversationId = useRef<string | null>(localStorage.getItem(STORAGE_KEY));
  const abortRef = useRef<AbortController | null>(null);
  const itemsRef = useRef<ChatItem[]>([]); // the latest items, for code outside React renders
  const lastTurn = useRef<{ start: number; message: string } | null>(null);
  const latestOrderId = useRef<string | null>(null); // to notice an order whose reply never arrived
  const seenStatus = useRef<Set<string>>(loadSeenStatus()); // status lines already shown

  const show = useCallback((next: ChatItem[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  const rememberConversation = (id: string | null) => {
    conversationId.current = id;
    if (id) localStorage.setItem(STORAGE_KEY, id);
    else localStorage.removeItem(STORAGE_KEY);
  };

  const loadCart = useCallback(async () => {
    try {
      setCart(await api.cart());
      setCartError(null);
    } catch (error) {
      setCartError(friendlyMessage(error));
    }
  }, []);

  const loadChatRules = useCallback(async () => {
    if (!conversationId.current) return;
    try {
      const conversation = await api.conversation(conversationId.current);
      setChatRules({ diet: conversation.diet, avoid_allergens: conversation.avoid_allergens });
    } catch {
      // not important enough to show an error
    }
  }, []);

  // On page load: the cart, the newest order id and the saved conversation.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await loadCart();
      try {
        latestOrderId.current = (await api.orders()).orders[0]?.id ?? null;
      } catch {
        // the order check after an error just won't find anything
      }
      if (conversationId.current) {
        try {
          const conversation = await api.conversation(conversationId.current);
          if (!cancelled) {
            show(withSeenStatusLines(messagesToItems(conversation.messages), seenStatus.current));
            setChatRules({ diet: conversation.diet, avoid_allergens: conversation.avoid_allergens });
          }
        } catch (error) {
          // Deleted or not ours (for example after logging in as someone else): start fresh.
          if (error instanceof ApiError && error.status === 404) rememberConversation(null);
        }
      }
      if (!cancelled) setRestoring(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [loadCart, show]);

  // Live order updates: the order card in this chat changes, and each new
  // status gets one short line. The line only shows here: it is not spoken
  // and not sent to Genie (send() only ever sends what the user typed or said).
  useEffect(
    () =>
      liveOrders.subscribe((order) => {
        const result = applyOrderUpdate(itemsRef.current, order, seenStatus.current);
        if (result.items === itemsRef.current) return; // not an order of this chat
        if (result.shownKey) rememberSeenStatus(seenStatus.current, result.shownKey);
        show(result.items);
      }),
    [show],
  );

  // After Stop, a lost connection or an error: the server may have done more
  // than we saw. Reload the cart, and show an order that was placed anyway.
  const recover = useCallback(async () => {
    await loadCart();
    try {
      const newest = (await api.orders()).orders[0];
      const shown = itemsRef.current.some((item) => item.kind === "order" && item.order.id === newest?.id);
      if (newest && newest.id !== latestOrderId.current && !shown) {
        const order = await api.order(newest.id);
        latestOrderId.current = order.id;
        show([...itemsRef.current, { kind: "order", id: `order-recovered-${order.id}`, order }]);
      }
    } catch {
      // the cart reload above is the important part
    }
  }, [loadCart, show]);

  const send = useCallback(
    async (message: string, options: { spoken?: boolean } = {}): Promise<SendResult> => {
      const text = message.trim();
      if (text === "" || abortRef.current) return NOT_SENT; // one reply at a time

      const userItem: ChatItem = { kind: "user", id: `user-${Date.now()}`, text, ...(options.spoken ? { spoken: true } : {}) };
      let local: ChatItem[] = [...itemsRef.current, userItem];
      show(local);
      lastTurn.current = { start: local.length, message: text };
      const abort = new AbortController();
      abortRef.current = abort;
      setStreaming(true);

      let finished = false; // a "done" event arrived
      let problem: ChatItem | null = null;
      try {
        const response = await api.chat(
          conversationId.current ? { conversation_id: conversationId.current, message: text } : { message: text },
          abort.signal,
        );
        rememberConversation(response.headers.get("x-conversation-id"));

        const parser = createSseParser();
        const decoder = new TextDecoder();
        const reader = response.body!.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          for (const event of parser.feed(decoder.decode(value, { stream: true })) as ChatEvent[]) {
            if (event.event === "cart") {
              setCart(event.data.cart);
            } else if (event.event === "done") {
              finished = true;
            } else if (event.event === "error") {
              // GENIE_BUSY or GENIE_ERROR: the server already sends friendly words.
              problem = { kind: "error", id: `error-${Date.now()}`, message: event.data.message, canRetry: true };
            } else {
              // From the newest items, so a status line that came in meanwhile stays.
              local = applyEvent(itemsRef.current, event);
              show(local);
              const placed = local.at(-1);
              if (placed?.kind === "order") latestOrderId.current = placed.order.id;
            }
          }
        }
        if (!finished && !problem) {
          problem = { kind: "error", id: `error-${Date.now()}`, message: "The connection was lost before Genie finished.", canRetry: true };
        }
      } catch (error) {
        if (abort.signal.aborted) {
          problem = { kind: "error", id: `stopped-${Date.now()}`, message: "You stopped this reply.", canRetry: true };
        } else {
          const busy = error instanceof ApiError && error.code === "CHAT_BUSY";
          problem = { kind: "error", id: `error-${Date.now()}`, message: friendlyMessage(error), canRetry: !busy };
        }
      } finally {
        abortRef.current = null;
        setStreaming(false);
      }

      // Genie's text in this reply, before any error is added.
      const reply = local
        .slice(lastTurn.current?.start ?? local.length)
        .flatMap((item) => (item.kind === "assistant" ? [item.text] : []))
        .join("\n");
      const outcome: ReplyOutcome = problem === null ? "done" : abort.signal.aborted ? "stopped" : "failed";

      if (problem) {
        show([...itemsRef.current, problem]);
        await recover();
      }
      await loadChatRules();
      return { outcome, reply, conversationId: conversationId.current };
    },
    [show, recover, loadChatRules],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  // "Try again": the same message, unless the failed reply already changed the
  // cart or an order. Then "Please continue..." so nothing is done twice.
  const retry = useCallback(() => {
    const turn = lastTurn.current;
    if (!turn) return;
    const failedReply = itemsRef.current.slice(turn.start).filter((item) => item.kind !== "error");
    void send(retryMessage(failedReply, turn.message));
  }, [send]);

  const newChat = useCallback(() => {
    if (abortRef.current) return;
    rememberConversation(null);
    lastTurn.current = null;
    setChatRules(NO_CHAT_RULES);
    show([]);
  }, [show]);

  const currentConversationId = useCallback(() => conversationId.current, []);

  return {
    items,
    cart,
    setCart,
    cartError,
    loadCart,
    chatRules,
    restoring,
    streaming,
    send,
    stop,
    retry,
    newChat,
    currentConversationId,
  };
}
