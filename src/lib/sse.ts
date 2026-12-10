import { ApiError } from "./api";

export interface SseEvent { type: string; [key: string]: unknown }

function parseBlock(block: string): SseEvent | null {
  const data = block.split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!data) return null;

  let event: unknown;
  try {
    event = JSON.parse(data);
  } catch {
    throw new ApiError("The response stream contained invalid event data. Please retry.", 502, "INVALID_STREAM_EVENT");
  }
  if (!event || typeof event !== "object" || Array.isArray(event) || typeof (event as { type?: unknown }).type !== "string") {
    throw new ApiError("The response stream contained an invalid event. Please retry.", 502, "INVALID_STREAM_EVENT");
  }
  return event as SseEvent;
}

/** Reads a text/event-stream body and yields each event's parsed JSON payload. */
export async function* readSse(response: Response): AsyncGenerator<SseEvent> {
  if (!response.body) throw new Error("This browser does not support streamed responses.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        const event = parseBlock(buffer);
        if (event) yield event;
        completed = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = parseBlock(block);
        if (event) yield event;
        boundary = buffer.indexOf("\n\n");
      }
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
