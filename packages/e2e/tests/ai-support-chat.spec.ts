import { test, expect, type APIRequestContext } from "@playwright/test";

const GATEWAY_BASE_URL =
  process.env.GATEWAY_BASE_URL || "http://localhost:8090";
const SUPPORT_SERVICE_URL =
  process.env.E2E_SUPPORT_SERVICE_URL || "http://localhost:8025";

const STREAM_ENDPOINT = "/api/v1/support/ai/chat/stream";

async function isAiSupportStackReady(
  request: APIRequestContext,
): Promise<boolean> {
  try {
    const [gateway, support] = await Promise.all([
      request.get(`${GATEWAY_BASE_URL}/health`, { timeout: 5_000 }),
      request.get(`${SUPPORT_SERVICE_URL}/health`, { timeout: 5_000 }),
    ]);
    return gateway.ok() && support.ok();
  } catch {
    return false;
  }
}

test.describe("AI Support Chat", () => {
  test("streams a knowledge-base answer from the quick-suggestion flow", async ({
    page,
    request,
  }) => {
    const stackReady = await isAiSupportStackReady(request);
    test.skip(
      !stackReady,
      `AI support stack is unavailable (${GATEWAY_BASE_URL} / ${SUPPORT_SERVICE_URL}). Start api-gateway and support-service first.`,
    );

    await page.goto("/support");
    await page.waitForLoadState("domcontentloaded");

    const launcher = page.getByRole("button", {
      name: "Open AI Customer Support Chat",
    });
    await expect(launcher).toBeVisible({ timeout: 15_000 });
    await launcher.click();

    await expect(page.getByText("Larek AI Assistant")).toBeVisible();

    const streamResponsePromise = page.waitForResponse(
      (response) =>
        response.url().includes(STREAM_ENDPOINT) &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "How do returns work?" }).click();

    const streamResponse = await streamResponsePromise;
    expect(streamResponse.status()).toBe(200);
    expect(streamResponse.headers()["content-type"]).toContain(
      "text/event-stream",
    );

    const chatLog = page.getByRole("log", { name: "Support chat messages" });
    await expect(chatLog).toContainText("How do returns work?");
    await expect(chatLog).toContainText(/14-day|return window/i, {
      timeout: 15_000,
    });
    await expect(chatLog).toHaveAttribute("aria-busy", "false", {
      timeout: 15_000,
    });
  });

  test("sends a typed question and renders the streamed assistant reply", async ({
    page,
    request,
  }) => {
    const stackReady = await isAiSupportStackReady(request);
    test.skip(
      !stackReady,
      `AI support stack is unavailable (${GATEWAY_BASE_URL} / ${SUPPORT_SERVICE_URL}). Start api-gateway and support-service first.`,
    );

    await page.goto("/support");
    await page.waitForLoadState("domcontentloaded");

    await page
      .getByRole("button", { name: "Open AI Customer Support Chat" })
      .click();

    const input = page.getByPlaceholder(
      "Ask about orders, tracking, returns...",
    );
    await input.fill("What are shipping times?");

    const streamResponsePromise = page.waitForResponse(
      (response) =>
        response.url().includes(STREAM_ENDPOINT) &&
        response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Send Message" }).click();

    const streamResponse = await streamResponsePromise;
    expect(streamResponse.status()).toBe(200);

    const chatLog = page.getByRole("log", { name: "Support chat messages" });
    await expect(chatLog).toContainText("What are shipping times?");
    await expect(chatLog).toContainText(/shipping|delivery/i, {
      timeout: 15_000,
    });
    await expect(chatLog).toHaveAttribute("aria-busy", "false", {
      timeout: 15_000,
    });
  });
});
