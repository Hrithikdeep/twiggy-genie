import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  build: {
    // Put the build in dist/web at the project root, where Express looks for it.
    outDir: "../dist/web",
    emptyOutDir: true,
  },
  server: {
    // In dev, the page runs on Vite (port 5173) and API calls go to Express.
    proxy: {
      "/health": "http://localhost:3000",
      "/api": "http://localhost:3000",
      "/mcp": "http://localhost:3000",
    },
  },
});
