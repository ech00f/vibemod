export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403)
      return "Локальная сессия недоступна. Перезагрузите страницу, чтобы подключиться снова.";
    if (error.status === 404)
      return "Запись больше не доступна. Обновите список задач.";
    if (error.status === 409)
      return "Состояние изменилось в другой вкладке или действие уже недоступно.";
    return `${error.message} (${error.code || error.status})`;
  }
  return error instanceof Error
    ? error.message
    : "Не удалось выполнить запрос.";
}

export function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

export async function api<T>(
  path: string,
  options: { signal?: AbortSignal; body?: unknown } = {},
): Promise<T> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  options.signal?.addEventListener("abort", cancel, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 15000);
  try {
    const response = await fetch(`/api${path}`, {
      method: options.body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        ...(options.body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: controller.signal,
    });
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("application/json")) {
      throw new ApiError(
        response.status,
        "INVALID_RESPONSE",
        "Control API вернул неожиданный ответ. Проверьте, что он запущен на порту 4310.",
      );
    }
    const result = await response.json();
    if (!response.ok) {
      throw new ApiError(
        response.status,
        result?.error?.code ?? "HTTP_ERROR",
        result?.error?.message ?? `Ошибка HTTP ${response.status}`,
      );
    }
    return result as T;
  } catch (error) {
    if (timedOut)
      throw new Error(
        "Сервер не ответил за 15 секунд. Проверьте control и повторите запрос.",
      );
    if (error instanceof TypeError)
      throw new Error(
        "Нет связи с локальным API. Проверьте, что control запущен на порту 4310.",
      );
    throw error;
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", cancel);
  }
}
