import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { renderText } from "./render-text.js";

// The HTML React would produce for this text.
const html = (text: string) => renderToStaticMarkup(createElement(Fragment, null, renderText(text)));

describe("renderText", () => {
  it("links only to pages of this app; any other link stays plain text", () => {
    expect(html("Go to [Group order](#/group).")).toBe('<p>Go to <a href="#/group">Group order</a>.</p>');
    expect(html("[click](https://evil.example)")).toBe("<p>[click](https://evil.example)</p>");
    expect(html("[x](javascript:alert(1))")).toBe("<p>[x](javascript:alert(1))</p>");
  });

  it("renders bold and inline code", () => {
    expect(html("**Paneer Roll** costs `Rs 249`")).toBe("<p><strong>Paneer Roll</strong> costs <code>Rs 249</code></p>");
  });

  it("keeps single line breaks and splits paragraphs on an empty line", () => {
    expect(html("Line one\nLine two\n\nNew paragraph")).toBe("<p>Line one<br/>Line two</p><p>New paragraph</p>");
  });

  it("renders bullet and numbered lists", () => {
    expect(html("Options:\n- Dosa\n* Idli\n\n1. First\n2) Second")).toBe(
      "<p>Options:</p><ul><li>Dosa</li><li>Idli</li></ul><ol><li>First</li><li>Second</li></ol>",
    );
  });

  it("formats inside list items too", () => {
    expect(html("- **Dosa** Rs 120")).toBe("<ul><li><strong>Dosa</strong> Rs 120</li></ul>");
  });

  it("shows HTML as text, never as HTML", () => {
    const output = html('<script>alert("x")</script> <img src=x onerror=alert(1)> **<b>hi</b>**');
    expect(output).not.toContain("<script>");
    expect(output).not.toContain("<img");
    expect(output).toContain("&lt;script&gt;");
    expect(output).toContain("<strong>&lt;b&gt;hi&lt;/b&gt;</strong>");
  });

  it("leaves other markdown as plain text", () => {
    expect(html("# Title and [link](http://x.y) and *one star*")).toBe(
      "<p># Title and [link](http://x.y) and *one star*</p>",
    );
  });

  it("does nothing for unclosed markers or empty text", () => {
    expect(html("**not closed and `also not")).toBe("<p>**not closed and `also not</p>");
    expect(html("")).toBe("");
  });
});
