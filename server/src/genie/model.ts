// The only file that knows which AI provider Genie uses. To switch provider,
// change this file (and the package), nothing else.
import { createGoogle } from "@ai-sdk/google";
import type { LanguageModel } from "ai";
import { HttpError } from "../http/errors.js";

// Called on each chat, so the server and the tests run fine without a key.
export function genieModel(): LanguageModel {
  const apiKey = process.env.GEMINI_API_KEY;
  const modelId = process.env.LLM_MODEL;
  if (!apiKey || !modelId) {
    throw new HttpError(503, "Genie is not set up on this server yet.", "GENIE_NOT_CONFIGURED");
  }
  return createGoogle({ apiKey })(modelId);
}
