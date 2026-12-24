import { createApp } from "./app.js";

// Render gives the port in the PORT variable. Locally we fall back to 3000.
const port = Number(process.env.PORT) || 3000;

createApp().listen(port, () => {
  console.log(`Twiggy Genie server running on http://localhost:${port}`);
});
