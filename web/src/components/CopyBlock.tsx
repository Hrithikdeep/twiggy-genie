// A block of text (a command or a config) with a Copy button.
import { useState } from "react";

export function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied("yes");
    } catch {
      setCopied("failed"); // for example an http page without clipboard access
    }
  }

  return (
    <div className="copy-block">
      <div className="copy-block-head">
        <span>{label}</span>
        <button type="button" className="button button-small button-secondary" onClick={copy}>
          Copy
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
      <p className="copy-status" role="status">
        {copied === "yes" ? "Copied." : copied === "failed" ? "Could not copy. Select the text and copy it by hand." : ""}
      </p>
    </div>
  );
}
