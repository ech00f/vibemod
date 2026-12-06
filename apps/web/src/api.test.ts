import assert from "node:assert/strict";
import test from "node:test";
import { ApiError, api } from "./api.ts";

test("API sends only same-origin cookie credentials and CAS JSON payload", async () => {
  const previous = globalThis.fetch;
  let recorded: { url: string; init?: RequestInit } | undefined;
  globalThis.fetch = async (input, init) => {
    recorded = { url: String(input), init };
    return Response.json({ task: { version: 3 } });
  };
  try {
    const result = await api("/tasks/task-id/messages", {
      body: { content: "Уточнение", expected_version: 2 },
    });
    assert.deepEqual(result, { task: { version: 3 } });
    assert.equal(recorded?.url, "/api/tasks/task-id/messages");
    assert.equal(recorded?.init?.credentials, "same-origin");
    assert.equal(recorded?.init?.method, "POST");
    assert.deepEqual(JSON.parse(String(recorded?.init?.body)), {
      content: "Уточнение",
      expected_version: 2,
    });
    assert.equal(
      new Headers(recorded?.init?.headers).has("Authorization"),
      false,
    );
  } finally {
    globalThis.fetch = previous;
  }
});

test("409 keeps server status and code for reload recovery", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () =>
    Response.json(
      { error: { code: "STALE_VERSION", message: "Task changed" } },
      { status: 409 },
    );
  try {
    await assert.rejects(
      api("/tasks/task-id/actions", {
        body: { action: "queue", expected_version: 1 },
      }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === "STALE_VERSION",
    );
  } finally {
    globalThis.fetch = previous;
  }
});

test("HTML from an unavailable control proxy becomes useful API error", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response("<html>Vite</html>", {
      headers: { "Content-Type": "text/html" },
    });
  try {
    await assert.rejects(
      api("/projects"),
      (error: unknown) =>
        error instanceof ApiError && error.code === "INVALID_RESPONSE",
    );
  } finally {
    globalThis.fetch = previous;
  }
});

test("caller cancellation aborts the fetch", async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
    });
  const controller = new AbortController();
  try {
    const result = api("/projects", { signal: controller.signal });
    controller.abort();
    await assert.rejects(
      result,
      (error: unknown) =>
        error instanceof DOMException && error.name === "AbortError",
    );
  } finally {
    globalThis.fetch = previous;
  }
});
