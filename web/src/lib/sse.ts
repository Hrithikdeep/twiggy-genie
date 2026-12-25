// A small Server-Sent Events parser for POST /api/chat.
// The server sends blocks like "event: text\ndata: {...}\n\n". Network chunks
// can end in the middle of a block, so unfinished text waits for the next chunk.

export type SseEvent = { event: string; data: unknown };

export function createSseParser() {
  let buffer = "";

  // Adds a chunk of text and returns every block that is now complete.
  function feed(chunk: string): SseEvent[] {
    buffer += chunk.replace(/\r\n/g, "\n");
    const events: SseEvent[] = [];
    let end = buffer.indexOf("\n\n");
    while (end !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = parseBlock(block);
      if (event) events.push(event);
      end = buffer.indexOf("\n\n");
    }
    return events;
  }

  return { feed };
}

// One block -> one event. Blocks without data, or with broken JSON, are skipped.
function parseBlock(block: string): SseEvent | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) event = line.slice("event:".length).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice("data:".length).trimStart());
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join("\n")) };
  } catch {
    return null;
  }
}
