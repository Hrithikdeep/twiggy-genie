import { describe, expect, it } from "vitest";
import { createSseParser } from "./sse.js";

describe("createSseParser", () => {
  it("reads several events from one chunk", () => {
    const parser = createSseParser();
    const events = parser.feed('event: text\ndata: {"delta":"Hi"}\n\nevent: done\ndata: {"steps":1}\n\n');
    expect(events).toEqual([
      { event: "text", data: { delta: "Hi" } },
      { event: "done", data: { steps: 1 } },
    ]);
  });

  it("waits for the rest of a block that was cut in the middle", () => {
    const parser = createSseParser();
    expect(parser.feed('event: tool_call\ndata: {"id":"c1",')).toEqual([]);
    expect(parser.feed('"name":"view_cart"}\n')).toEqual([]);
    expect(parser.feed("\n")).toEqual([{ event: "tool_call", data: { id: "c1", name: "view_cart" } }]);
  });

  it("handles a chunk that ends between the two newlines", () => {
    const parser = createSseParser();
    expect(parser.feed('event: text\ndata: {"delta":"a"}\n')).toEqual([]);
    expect(parser.feed('\nevent: text\ndata: {"delta":"b"}\n\n')).toHaveLength(2);
  });

  it("accepts \\r\\n line endings and skips broken or empty blocks", () => {
    const parser = createSseParser();
    const events = parser.feed('event: text\r\ndata: {"delta":"ok"}\r\n\r\nevent: text\ndata: {broken\n\n: comment\n\n');
    expect(events).toEqual([{ event: "text", data: { delta: "ok" } }]);
  });

  it("keeps text with newlines inside the JSON string", () => {
    const parser = createSseParser();
    const events = parser.feed(`event: text\ndata: ${JSON.stringify({ delta: "line 1\nline 2" })}\n\n`);
    expect(events[0].data).toEqual({ delta: "line 1\nline 2" });
  });
});
