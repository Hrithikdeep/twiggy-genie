// Turns a service call into an MCP tool result. Every tool goes through runTool.
import { safeErrorMessage } from "../db/pool.js";
import { HttpError } from "../http/errors.js";

function asText(value: unknown) {
  return [{ type: "text" as const, text: JSON.stringify(value) }];
}

function errorResult(code: string, message: string, details: Record<string, unknown> = {}) {
  return { isError: true as const, content: asText({ code, message, details }) };
}

export async function runTool(work: () => Promise<object>) {
  try {
    // JSON round trip: Dates become ISO text, exactly like the REST API sends them.
    // The SDK then checks this value against the tool's outputSchema.
    const data = JSON.parse(JSON.stringify(await work()));
    // structuredContent for clients that read it, the same JSON as text for the rest.
    return { structuredContent: data, content: asText(data) };
  } catch (error) {
    // A business error (cart empty, allergen, expired preview...): the AI should
    // read the code and act on it, so send everything the service said.
    if (error instanceof HttpError) {
      return errorResult(error.code ?? "REQUEST_FAILED", error.message, error.details);
    }
    // A bug or a database problem: log a safe message, send nothing internal.
    console.error(safeErrorMessage(error));
    return errorResult("INTERNAL_ERROR", "Something went wrong on our side. Please try again.");
  }
}
