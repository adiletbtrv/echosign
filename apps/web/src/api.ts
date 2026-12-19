import type { ZodType } from "zod";
import { authVersionKey } from "./auth-version";
import { apiOrigin } from "./api-origin";
import { serverNow, syncClock } from "./server-clock";
import {
  errorEnvelopeSchema,
  sessionQrSchema,
  sessionSchema,
  staffAccessSchema,
  streamTicketSchema,
  type ErrorCode,
  type Locale,
  type Sector,
  type StaffAccess,
} from "./contracts";

const authLock = "echosign:auth-cookie";
const refreshMarginMs = 5_000;

const errorText: Record<ErrorCode, string> = {
  INVALID_REQUEST: "Проверьте введенные данные.",
  UNAUTHENTICATED: "Не удалось подтвердить вход.",
  FORBIDDEN: "Для этого действия нужен доступ оператора.",
  NOT_FOUND: "Сессия недоступна.",
  CONFLICT: "Состояние сессии изменилось. Повторите действие.",
  SESSION_ENDED: "Сессия завершена.",
  QR_UNAVAILABLE: "QR-код больше не действует.",
  PAYLOAD_TOO_LARGE: "Превышен допустимый размер запроса.",
  UNSUPPORTED_MEDIA_TYPE: "Сервис не принял формат запроса.",
  RATE_LIMITED: "Слишком много запросов. Подождите и повторите.",
  SERVICE_UNAVAILABLE: "Сервис временно недоступен. Повторите позже.",
  INTERNAL_ERROR: "Сервис не смог обработать запрос. Повторите позже.",
};

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: ErrorCode | null,
    public readonly retryAfterMs?: number,
    message = code ? errorText[code] : "Не удалось выполнить запрос. Проверьте связь и повторите.",
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request(path: string, init: RequestInit = {}, bearer?: string) {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("Content-Type", "application/json");
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);

  let response: Response;
  try {
    const url = apiOrigin ? new URL(path, apiOrigin) : path;
    response = await fetch(url, {
      ...init, signal: init.signal ?? AbortSignal.timeout(15_000), headers, credentials: apiOrigin ? "include" : "same-origin", cache: "no-store",
    });
  } catch {
    throw new ApiError(0, null);
  }

  syncClock(response.headers.get("Date"));
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const parsed = errorEnvelopeSchema.safeParse(body);
    const retryAfter = response.headers.get("Retry-After");
    const delaySeconds = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined;
    const retryAfterMs = delaySeconds !== undefined && delaySeconds >= 1 && Number.isSafeInteger(delaySeconds * 1000)
      ? delaySeconds * 1000 : undefined;
    const code = parsed.success ? parsed.data.error.code : null;
    throw new ApiError(response.status, code, retryAfterMs);
  }
  return response;
}

async function readJson<T>(response: Response, schema: ZodType<T>, expectedStatus = 200): Promise<T> {
  const body: unknown = await response.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (response.status !== expectedStatus || !parsed.success) {
    throw new ApiError(502, null, undefined, "Сервис вернул неожиданный ответ.");
  }
  return parsed.data;
}

function version() {
  try {
    return localStorage.getItem(authVersionKey);
  } catch {
    throw new ApiError(0, null, undefined, "Разрешите браузеру хранить настройки сайта для входа.");
  }
}

async function serializeCookie<T>(operation: () => Promise<T>): Promise<T> {
  if (!navigator.locks) {
    return Promise.reject(new ApiError(0, null, undefined,
      "Для безопасного входа откройте консоль по HTTPS в браузере с поддержкой Web Locks."));
  }
  return navigator.locks.request(authLock, operation);
}

function isUnauthorized(error: unknown) {
  return error instanceof ApiError && error.status === 401;
}

function usable(access: StaffAccess) {
  return Date.parse(access.expiresAt) > serverNow() + refreshMarginMs;
}

class OperatorApi {
  #access: StaffAccess | null = null;
  #accessVersion: string | null = null;
  #listeners = new Set<() => void>();

  constructor() {
    window.addEventListener("storage", (event) => {
      if ((event.key === authVersionKey || event.key === null) && this.#access &&
        this.#accessVersion !== version()) this.#setAccess(null);
    });
  }

  getAccess = () => this.#access;

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  #setAccess(access: StaffAccess | null, accessVersion: string | null = null) {
    if (this.#access === access && this.#accessVersion === accessVersion) return;
    this.#access = access;
    this.#accessVersion = accessVersion;
    for (const listener of this.#listeners) listener();
  }

  #changeLoginVersion() {
    const next = crypto.randomUUID();
    try {
      localStorage.setItem(authVersionKey, next);
    } catch {
      throw new ApiError(0, null, undefined, "Разрешите браузеру хранить настройки сайта для входа.");
    }
    return next;
  }

  #assertLogin(expectedVersion: string | null) {
    if (version() === expectedVersion) return;
    if (this.#accessVersion === expectedVersion) this.#setAccess(null);
    throw new ApiError(401, "UNAUTHENTICATED");
  }

  async #revoke(access: StaffAccess) {
    const response = await request("/v1/auth/logout", { method: "POST" }, access.accessToken);
    if (response.status !== 204) {
      throw new ApiError(502, null, undefined, "Сервис вернул неожиданный ответ.");
    }
  }

  #acceptAccess(access: StaffAccess, accessVersion: string | null) {
    this.#setAccess(access, accessVersion);
    return access;
  }

  login(email: string, password: string) {
    return serializeCookie(async () => {
      version();
      const response = await request("/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const accessVersion = this.#changeLoginVersion();
      this.#setAccess(null);
      const access = await readJson(response, staffAccessSchema);
      return this.#acceptAccess(access, accessVersion);
    });
  }

  async #rotateAccess(expectedVersion: string | null) {
    try {
      const response = await request("/v1/auth/refresh", { method: "POST" });
      return await this.#acceptAccess(await readJson(response, staffAccessSchema), expectedVersion);
    } catch (error) {
      if (!isUnauthorized(error)) throw error;
      this.#setAccess(null);
      return null;
    }
  }

  #refresh(expectedVersion: string | null, previous: StaffAccess | null) {
    return serializeCookie(() => {
      this.#assertLogin(expectedVersion);
      if (this.#access && this.#access !== previous && usable(this.#access)) return Promise.resolve(this.#access);
      return this.#rotateAccess(expectedVersion);
    });
  }

  async restore() {
    const expectedVersion = version();
    if (this.#access && this.#accessVersion === expectedVersion && usable(this.#access)) return this.#access;
    try {
      return await this.#refresh(expectedVersion, this.#access);
    } catch (error) {
      if (isUnauthorized(error)) return null;
      throw error;
    }
  }

  logout() {
    const expectedVersion = this.#accessVersion;
    return serializeCookie(async () => {
      if (!this.#access) return;
      this.#assertLogin(expectedVersion);
      const previous = this.#access;
      const access = usable(previous) ? previous : await this.#rotateAccess(expectedVersion);
      if (access) {
        try {
          await this.#revoke(access);
        } catch (error) {
          if (!isUnauthorized(error) || access !== previous) throw error;
          const renewed = await this.#rotateAccess(expectedVersion);
          if (renewed) await this.#revoke(renewed);
        }
      }
      this.#setAccess(null);
      this.#changeLoginVersion();
    });
  }

  async #authorized<T>(path: string, init: RequestInit, schema: ZodType<T>, status = 200, forceRefresh = false) {
    const expectedVersion = this.#accessVersion;
    const previous = this.#access;
    if (!previous) throw new ApiError(401, "UNAUTHENTICATED");
    this.#assertLogin(expectedVersion);
    const refreshed = forceRefresh || !usable(previous);
    let access = refreshed ? await this.#refresh(expectedVersion, previous) : previous;
    if (!access) throw new ApiError(401, "UNAUTHENTICATED");

    try {
      let response: Response;
      try {
        response = await request(path, init, access.accessToken);
      } catch (error) {
        if (!isUnauthorized(error) || refreshed) throw error;
        const renewed = await this.#refresh(expectedVersion, access);
        if (!renewed) throw new ApiError(401, "UNAUTHENTICATED");
        access = renewed;
        response = await request(path, init, access.accessToken);
      }
      const data = await readJson(response, schema, status);
      this.#assertLogin(expectedVersion);
      return data;
    } catch (error) {
      if (isUnauthorized(error) && this.#access === access) this.#setAccess(null);
      throw error;
    }
  }

  readReport<T>(path: string, schema: ZodType<T>, signal: AbortSignal) {
    return this.#authorized(path, { signal }, schema);
  }

  submitReview<T>(path: string, input: Record<string, string | number>, schema: ZodType<T>) {
    return this.#authorized(path, { method: "PATCH", body: JSON.stringify(input) }, schema);
  }

  createSession(input: { sector: Sector; operatorLocale: Locale; historyRequested: boolean }, idempotencyKey: string) {
    return this.#authorized("/v1/sessions", {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
      body: JSON.stringify(input),
    }, sessionQrSchema, 201);
  }

  rotateQr(sessionId: string, idempotencyKey: string) {
    return this.#authorized(`/v1/sessions/${encodeURIComponent(sessionId)}/qr`, {
      method: "POST",
      headers: { "Idempotency-Key": idempotencyKey },
    }, sessionQrSchema);
  }

  closeSession(sessionId: string) {
    return this.#authorized(`/v1/sessions/${encodeURIComponent(sessionId)}/close`, { method: "POST" }, sessionSchema);
  }

  readSession(sessionId: string) {
    return this.#authorized(`/v1/sessions/${encodeURIComponent(sessionId)}`, {}, sessionSchema);
  }

  issueTicket(sessionId: string, forceRefresh = false) {
    return this.#authorized(`/v1/sessions/${encodeURIComponent(sessionId)}/stream-ticket`, { method: "POST" },
      streamTicketSchema, 200, forceRefresh);
  }
}

export const api = new OperatorApi();
