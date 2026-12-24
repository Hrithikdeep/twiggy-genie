import path from "node:path";
import express from "express";

// The React build lives here after "npm run build".
// "npm start" runs from the project root, so this path is relative to the root.
const webBuildDir = path.resolve("dist/web");

// createApp builds the Express app without starting it.
// index.ts starts it; the test uses it directly, without opening a port.
export function createApp() {
  const app = express();

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  // Serves index.html and the JS/CSS files made by Vite.
  app.use(express.static(webBuildDir));

  return app;
}
