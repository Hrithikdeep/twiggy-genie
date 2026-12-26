// Every open live stream (Server-Sent Events) of this process, so a shutdown
// can close them first. Without this, server.close() would wait for streams
// that never end on their own.
import type { Response } from "express";

const open = new Set<Response>();

// Call once a stream has started. It leaves the list by itself when it closes.
export function trackStream(res: Response): void {
  open.add(res);
  res.on("close", () => open.delete(res));
}

export function openStreamCount(): number {
  return open.size;
}

// Ends every open stream. The pages reconnect to another server by themselves.
// Returns how many were closed.
export function closeAllStreams(): number {
  const count = open.size;
  for (const res of [...open]) res.end();
  return count;
}
