import http from "node:http";
import type { AddressInfo } from "node:net";

export interface CapturedAiRequest {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: any;
}

export interface MockAiState {
  openAiMode: "ok" | "failAlways" | "failOnce" | "empty" | "custom";
  openAiContent: string;
  anthropicMode: "ok" | "failAlways";
  anthropicContent: string;
  geminiMode: "ok" | "failAlways";
  openAiHits: number;
  anthropicHits: number;
  geminiHits: number;
  requests: CapturedAiRequest[];
}

export interface MockAiServer {
  baseUrl: string;
  openAiBaseUrl: string;
  slowOpenAiBaseUrl: string;
  anthropicBaseUrl: string;
  geminiBaseUrl: string;
  state: MockAiState;
  reset(): void;
  close(): Promise<void>;
}

/**
 * Local HTTP server that emulates the OpenAI-compatible, Anthropic, and
 * Gemini HTTP contracts so provider adapters can be tested without network
 * access or real credentials.
 */
export async function startMockAiServer(): Promise<MockAiServer> {
  const state: MockAiState = {
    openAiMode: "ok",
    openAiContent: "",
    anthropicMode: "ok",
    anthropicContent: "",
    geminiMode: "ok",
    openAiHits: 0,
    anthropicHits: 0,
    geminiHits: 0,
    requests: [],
  };

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const rawBody = Buffer.concat(chunks).toString("utf8");
      let body: any = null;
      try {
        body = rawBody ? JSON.parse(rawBody) : null;
      } catch {
        body = null;
      }
      const url = req.url ?? "/";
      state.requests.push({
        path: url,
        headers: req.headers,
        body,
      });

      const sendJson = (status: number, payload: unknown): void => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(payload));
      };

      // Simulated slow upstream used for timeout tests.
      if (url.includes("/slow/")) {
        const timer = setTimeout(() => {
          if (!res.writableEnded) {
            sendJson(200, {
              choices: [{ message: { content: "Late reply" } }],
              usage: {
                prompt_tokens: 1,
                completion_tokens: 1,
                total_tokens: 2,
              },
            });
          }
        }, 150);
        res.on("close", () => clearTimeout(timer));
        return;
      }

      if (url.endsWith("/chat/completions")) {
        if (state.openAiMode === "failOnce") {
          state.openAiMode = "ok";
          sendJson(500, { error: "temporary upstream failure" });
          return;
        }
        if (state.openAiMode === "failAlways") {
          sendJson(503, { error: "upstream unavailable" });
          return;
        }
        if (state.openAiMode === "empty") {
          sendJson(200, {
            choices: [{ message: { content: "" } }],
            usage: { prompt_tokens: 4, completion_tokens: 0, total_tokens: 4 },
          });
          return;
        }
        if (body?.stream === true) {
          state.openAiHits += 1;
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          const pieces = state.openAiContent
            ? [state.openAiContent]
            : ["Hello ", "world"];
          for (const piece of pieces) {
            res.write(
              `data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`,
            );
          }
          res.write(
            `data: ${JSON.stringify({
              choices: [],
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                total_tokens: 15,
              },
            })}\n\n`,
          );
          res.write("data: [DONE]\n\n");
          res.end();
          return;
        }
        state.openAiHits += 1;
        sendJson(200, {
          choices: [
            { message: { content: state.openAiContent || "OpenAI reply" } },
          ],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 8,
            total_tokens: 20,
          },
        });
        return;
      }

      if (url.endsWith("/v1/messages")) {
        state.anthropicHits += 1;
        if (state.anthropicMode === "failAlways") {
          sendJson(500, { error: "upstream unavailable" });
          return;
        }
        sendJson(200, {
          content: [
            {
              type: "text",
              text: state.anthropicContent || "Anthropic reply",
            },
            { type: "tool_use", text: "ignored non-text block" },
          ],
          usage: { input_tokens: 7, output_tokens: 3 },
        });
        return;
      }

      if (url.includes(":generateContent")) {
        state.geminiHits += 1;
        if (state.geminiMode === "failAlways") {
          sendJson(500, { error: "upstream unavailable" });
          return;
        }
        sendJson(200, {
          candidates: [
            {
              content: {
                parts: [{ text: "Gemini reply" }, { text: "!" }],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 9,
            candidatesTokenCount: 4,
            totalTokenCount: 13,
          },
        });
        return;
      }

      sendJson(404, { error: "not found" });
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    openAiBaseUrl: `${baseUrl}/openai`,
    slowOpenAiBaseUrl: `${baseUrl}/slow`,
    anthropicBaseUrl: `${baseUrl}/anthropic`,
    geminiBaseUrl: `${baseUrl}/gemini`,
    state,
    reset() {
      state.openAiMode = "ok";
      state.openAiContent = "";
      state.anthropicMode = "ok";
      state.anthropicContent = "";
      state.geminiMode = "ok";
      state.openAiHits = 0;
      state.anthropicHits = 0;
      state.geminiHits = 0;
      state.requests = [];
    },
    close() {
      return new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
