// Live updates for a group page. The stream only says "changed" (the page then
// fetches its own view) or "removed" (this friend was removed).
// The browser's EventSource reconnects by itself after a network break. If the
// server refuses the stream (too many open pages), we ask every 15 seconds.
import { useEffect, useRef } from "react";

const FALLBACK_POLL_MS = 15_000;

export function useGroupLive(url: string | null, onChanged: () => void, onRemoved?: () => void) {
  // Refs, so a new callback on every render does not reopen the stream.
  const changed = useRef(onChanged);
  const removed = useRef(onRemoved);
  changed.current = onChanged;
  removed.current = onRemoved;

  useEffect(() => {
    if (!url) return; // nothing can change any more: no stream, no asking
    const source = new EventSource(url, { withCredentials: true });
    let poll: ReturnType<typeof setInterval> | null = null;
    source.addEventListener("changed", () => changed.current());
    source.addEventListener("removed", () => {
      source.close();
      removed.current?.();
    });
    source.addEventListener("error", () => {
      if (source.readyState === EventSource.CLOSED && !poll) poll = setInterval(() => changed.current(), FALLBACK_POLL_MS);
    });
    return () => {
      source.close();
      if (poll) clearInterval(poll);
    };
  }, [url]);
}
