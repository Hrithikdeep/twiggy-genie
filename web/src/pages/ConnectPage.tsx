// Connect an AI assistant: create an MCP token (shown once) and copy the setup.
import { useState } from "react";
import { api, friendlyMessage } from "../api.js";
import { CopyBlock } from "../components/CopyBlock.js";

export function ConnectPage() {
  const [token, setToken] = useState<{ token: string; expires_at: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  // From the page's own address, so it is right on localhost and after deploying.
  const mcpUrl = `${window.location.origin}/mcp`;
  const shownToken = token?.token ?? "<your token>";

  async function create() {
    setCreating(true);
    setError(null);
    try {
      setToken(await api.createToken());
    } catch (failure) {
      setError(friendlyMessage(failure));
    } finally {
      setCreating(false);
    }
  }

  const cursorConfig = JSON.stringify(
    { mcpServers: { "twiggy-genie": { url: mcpUrl, headers: { Authorization: `Bearer ${shownToken}` } } } },
    null,
    2,
  );

  return (
    <main className="page" id="main" tabIndex={-1}>
      <div className="page-head">
        <h1>Connect an AI assistant</h1>
        <p className="muted">
          Any MCP client can order for you with these tools. The same safety rules and confirmation steps apply.
        </p>
      </div>

      <section className="card">
        <h2 className="step-title"><span className="step-number" aria-hidden="true">1</span>Create a token</h2>
        {token ? (
          <>
            <p className="notice notice-warning">Copy this token now. It will not be shown again. It works until {new Date(token.expires_at).toLocaleDateString()}.</p>
            <CopyBlock label="Your token" text={token.token} />
          </>
        ) : (
          <button type="button" className="button" onClick={create} disabled={creating}>
            {creating ? "Creating..." : "Create MCP token"}
          </button>
        )}
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
      </section>

      <section className="card">
        <h2 className="step-title"><span className="step-number" aria-hidden="true">2</span>Cursor</h2>
        <p>
          Add this to <code>~/.cursor/mcp.json</code> (or <code>.cursor/mcp.json</code> in a project), then reload Cursor.
        </p>
        <CopyBlock label="mcp.json" text={cursorConfig} />
      </section>

      <section className="card">
        <h2 className="step-title"><span className="step-number" aria-hidden="true">3</span>MCP Inspector</h2>
        <CopyBlock label="Start the Inspector" text="npx @modelcontextprotocol/inspector" />
        <ol className="plain-steps">
          <li>Transport type: Streamable HTTP</li>
          <li>URL: <code>{mcpUrl}</code></li>
          <li>Authentication: header <code>Authorization</code>, value <code>Bearer {shownToken}</code></li>
          <li>Connect, then open Tools and List Tools.</li>
        </ol>
      </section>
    </main>
  );
}
