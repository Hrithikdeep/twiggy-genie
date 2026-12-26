// Renders Genie's text safely: **bold**, `code`, links to pages of this app
// only ([Group order](#/group)), "- " / "1. " lists and line breaks. Everything else stays plain text. We build React elements (never
// innerHTML), so any HTML in the text is shown as text, not run.
import { Fragment, type ReactNode } from "react";

// "**Paneer** costs `Rs 249`" -> ["", <strong>Paneer</strong>, " costs ", <code>Rs 249</code>]
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  return text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\(#\/[a-z]+\))/g).map((piece, i) => {
    const key = `${keyPrefix}-${i}`;
    // Only "#/word" targets: a page of this app, never another website.
    const link = piece.match(/^\[([^\]\n]+)\]\((#\/[a-z]+)\)$/);
    if (link) {
      return (
        <a key={key} href={link[2]}>
          {link[1]}
        </a>
      );
    }
    if (piece.startsWith("**") && piece.endsWith("**") && piece.length > 4) {
      return <strong key={key}>{piece.slice(2, -2)}</strong>;
    }
    if (piece.startsWith("`") && piece.endsWith("`") && piece.length > 2) {
      return <code key={key}>{piece.slice(1, -1)}</code>;
    }
    return piece;
  });
}

const BULLET = /^\s*[-*]\s+/;
const NUMBERED = /^\s*\d+[.)]\s+/;

type Block = { type: "ul" | "ol" | "p"; lines: string[] };

// Groups lines: list lines together, other lines into paragraphs.
// An empty line ends a paragraph.
function toBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    const type = BULLET.test(line) ? "ul" : NUMBERED.test(line) ? "ol" : line.trim() === "" ? null : "p";
    if (type === null) {
      blocks.push({ type: "p", lines: [] }); // a break between paragraphs
      continue;
    }
    const last = blocks.at(-1);
    if (last && last.type === type) last.lines.push(line);
    else blocks.push({ type, lines: [line] });
  }
  return blocks.filter((block) => block.lines.length > 0);
}

export function renderText(text: string): ReactNode {
  return toBlocks(text).map((block, b) => {
    if (block.type === "p") {
      return (
        <p key={b}>
          {block.lines.map((line, l) => (
            <Fragment key={l}>
              {l > 0 && <br />}
              {renderInline(line, `${b}-${l}`)}
            </Fragment>
          ))}
        </p>
      );
    }
    const List = block.type;
    const marker = block.type === "ul" ? BULLET : NUMBERED;
    return (
      <List key={b}>
        {block.lines.map((line, l) => (
          <li key={l}>{renderInline(line.replace(marker, ""), `${b}-${l}`)}</li>
        ))}
      </List>
    );
  });
}
