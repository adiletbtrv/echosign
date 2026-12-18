import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { api } from "./api";
import type { Session } from "./contracts";

vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn(async () => "data:image/png;base64,AAAA") } }));

const sessionId = "11111111-1111-4111-8111-111111111111";
const path = `/v1/sessions/${sessionId}`;
const operator = {
  id: "22222222-2222-4222-8222-222222222222",
  tenantId: "33333333-3333-4333-8333-333333333333",
  role: "operator",
};
const stamp = (ms: number) => new Date(Date.now() + ms).toISOString();
const access = (token: string) => ({ accessToken: token.repeat(32), expiresAt: stamp(300_000), user: operator });
const fail = (status: number, code: string) => Response.json({
  error: { code, message: code, requestId: crypto.randomUUID() },
}, { status });
const credentials = { email: "operator@example.test", password: "test-password" };

class MockSocket {
  static OPEN = 1;
  static CLOSING = 2;
  static instances: MockSocket[] = [];

  readyState = MockSocket.OPEN;
  onmessage: ((event: MessageEvent<string>) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  sent: { type: string; payload: Record<string, unknown> }[] = [];

  constructor(readonly url: URL, readonly protocol: string) {
    MockSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  close() {
    this.readyState = 3;
    this.onclose?.(new CloseEvent("close", { code: 1000 }));
  }

  emit(type: string, payload: unknown) {
    this.onmessage?.(new MessageEvent("message", {
      data: JSON.stringify({ v: 1, type, id: crypto.randomUUID(), sessionId, payload }),
    }));
  }
}

let session: Session;
let rotations: number;
let authRestored: boolean;
let accessRejected: boolean;
let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(() => {
  window.history.replaceState(null, "", "/");
  localStorage.clear();
  MockSocket.instances = [];
  vi.stubGlobal("WebSocket", MockSocket);
  const lockQueues = new Map<string, Promise<void>>();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request<T>(name: string, callback: () => Promise<T>): Promise<T> {
        const previous = lockQueues.get(name) ?? Promise.resolve();
        const next = previous.then(callback, callback);
        lockQueues.set(name, next.then(() => undefined, () => undefined));
        return next;
      },
    },
  });
  rotations = 0;
  authRestored = false;
  accessRejected = false;
  session = {
    id: sessionId,
    sector: "public_service",
    status: "waiting",
    operatorLocale: "ru",
    mobileLocale: null,
    historyEnabled: false,
    createdAt: stamp(0),
    expiresAt: stamp(1_800_000),
    endedAt: null,
  };
  const qr = () => ({
    session,
    qr: { expiresAt: stamp(60_000), payload: { v: 1, joinCode: String(rotations).repeat(22) } },
  });

  fetchMock = vi.fn<typeof fetch>(async (resource, init) => {
    switch (String(resource)) {
      case "/v1/auth/refresh":
        return authRestored ? Response.json(access("b")) : fail(401, "UNAUTHENTICATED");
      case "/v1/auth/login":
        expect(JSON.parse(String(init?.body))).toEqual(credentials);
        authRestored = true;
        return Response.json(access("a"));
      case "/v1/auth/logout":
        authRestored = false;
        return new Response(null, { status: 204 });
      case "/v1/sessions":
        expect(init?.method).toBe("POST");
        expect(new Headers(init?.headers).get("Idempotency-Key")).toMatch(/^[a-f\d-]{36}$/);
        if (accessRejected) {
          accessRejected = false;
          return fail(401, "UNAUTHENTICATED");
        }
        return Response.json(qr(), { status: 201 });
      case `${path}/stream-ticket`:
        return Response.json({ ticket: "t".repeat(32), expiresAt: stamp(30_000) });
      case `${path}/qr`:
        rotations++;
        return rotations === 1 ? fail(410, "QR_UNAVAILABLE") : Response.json(qr());
      case path:
        return Response.json(session);
      case `${path}/close`:
        session = { ...session, status: "closed", endedAt: stamp(0) };
        return Response.json(session);
      default:
        throw new Error("Unexpected request");
    }
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  cleanup();
  for (const socket of MockSocket.instances) {
    if (socket.readyState < MockSocket.CLOSING) socket.close();
  }
  MockSocket.instances = [];
  if (api.getAccess()) await api.logout();
  vi.unstubAllGlobals();
});

async function signIn() {
  const user = userEvent.setup({ delay: null });
  await user.click(await screen.findByRole("link", { name: "Войти" }));
  await user.type(await screen.findByLabelText("Рабочая почта"), credentials.email);
  await user.type(screen.getByLabelText("Пароль"), credentials.password);
  await user.click(screen.getByRole("button", { name: "Войти" }));
  await screen.findByRole("button", { name: "Создать QR-сессию" });
  return user;
}

describe("Public introduction", () => {
  it("shows local examples in both languages without creating a session", async () => {
    const user = userEvent.setup({ delay: null });
    render(<App />);
    expect(await screen.findByText("Возьмите талон.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Кыргызча" }));
    expect(screen.getByText("Талон алыңыз.")).toHaveAttribute("lang", "ky");
    await user.click(screen.getByRole("button", { name: "Больница" }));
    expect(screen.getByText("Жолдомоңузду көрсөтүңүз.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Банк" }));
    await user.click(screen.getByRole("button", { name: "Русский" }));
    expect(screen.getByText("Покажите паспорт.")).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows a bookmarked staff entrance and a return to the public page", async () => {
    window.history.replaceState(null, "", "#login");
    render(<App />);
    expect(await screen.findByLabelText("Рабочая почта")).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("figure", { name: "Жесты из частиц" })).toBeVisible();
    const user = userEvent.setup();
    await user.click(screen.getByRole("link", { name: "Перейти к содержимому" }));
    expect(window.location.hash).toBe("#login");
    expect(screen.getByRole("main")).toHaveAttribute("id", "login");
    await user.click(screen.getByRole("link", { name: "На главную" }));
    expect(await screen.findByRole("heading", { name: /Разговор/ })).toBeVisible();
  });
});

describe("Operator console", () => {
  it("requires a new history choice for each visitor", async () => {
    render(<App />);
    const user = await signIn();
    const choice = () => screen.getByRole("checkbox", { name: /Сохранить текст/ });
    expect(choice()).not.toBeChecked();
    await user.click(choice());
    await user.click(screen.getByRole("button", { name: "Создать QR-сессию" }));
    await screen.findByRole("img", { name: /QR-код/ });
    const request = fetchMock.mock.calls.find(([url]) => url === "/v1/sessions");
    expect(JSON.parse(String(request?.[1]?.body))).toMatchObject({ historyRequested: true });
    await user.click(screen.getByRole("button", { name: /Завершить сессию|Закрыть сессию/ }));
    await waitFor(() => expect(choice()).not.toBeChecked());
  });

  it("never shows more than the QR lifetime when HTTP Date omits milliseconds", async () => {
    render(<App />);
    const user = await signIn();
    const issued = Math.floor(Date.now() / 1000) * 1000 + 999;
    fetchMock.mockResolvedValueOnce(Response.json({
      session: { ...session, createdAt: new Date(issued).toISOString() },
      qr: { expiresAt: new Date(issued + 60_000).toISOString(), payload: { v: 1, joinCode: "q".repeat(22) } },
    }, { status: 201, headers: { Date: new Date(issued).toUTCString() } }));
    await user.click(screen.getByRole("button", { name: "Создать QR-сессию" }));
    expect(await screen.findByRole("timer")).toHaveTextContent("Код действует еще 60 с");
  });

  it("keeps a fresh QR visible when the kiosk clock is ahead", async () => {
    render(<App />);
    const user = await signIn();
    const time = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(time + 3600000);
    try {
      // The login token also appears stale on the kiosk, so restore it first.
      fetchMock.mockResolvedValueOnce(Response.json({
        ...access("b"), expiresAt: new Date(time + 300000).toISOString(),
      }, { headers: { Date: new Date(time).toUTCString() } }));
      fetchMock.mockResolvedValueOnce(Response.json({
        session,
        qr: { expiresAt: new Date(time + 60000).toISOString(), payload: { v: 1, joinCode: "q".repeat(22) } },
      }, { status: 201, headers: { Date: new Date(time).toUTCString() } }));
      await user.click(screen.getByRole("button", { name: "Создать QR-сессию" }));
      expect(await screen.findByRole("img", { name: /QR-код/ })).toBeVisible();
      expect(screen.getByRole("timer")).toHaveTextContent(/действует еще/);
    } finally {
      clock.mockRestore();
    }
  });

  it("lets a reviewer inspect a sample before submitting a versioned decision", async () => {
    const user = userEvent.setup({ delay: null });
    const item = {
      id: sessionId, sector: "public_service", phraseId: "ps_passport_ready",
      status: "pending", version: 1, reviewReason: null, createdAt: stamp(0), expiresAt: stamp(60000),
    };
    localStorage.setItem("echosign:auth-version", crypto.randomUUID());
    const fallback = fetchMock.getMockImplementation()!;
    let submitted = false;
    fetchMock.mockImplementation(async (resource, init) => {
      const url = String(resource);
      if (url.startsWith("/v1/contributions?status=pending&")) {
        return Response.json({ items: submitted ? [] : [item], nextCursor: null });
      }
      switch (url) {
        case "/v1/auth/refresh":
          return Response.json({ ...access("r"), user: { ...operator, role: "reviewer" } });
        case "/v1/contributions/" + sessionId + "/sample":
          return Response.json({ consentVersion: "1", captureFormat: "mediapipe_hands_v1",
            frames: Array(15).fill({ left: Array(21).fill([0.1, 0.2, 0]), right: null }) });
        case "/v1/phrase-cards?locale=ru&sector=public_service":
          return Response.json({ version: 1, locale: "ru", cards: [
            { id: item.phraseId, sector: item.sector, text: "Хочу проверить готовность паспорта." },
          ] });
        case "/v1/contributions/" + sessionId + "/review":
          submitted = true;
          return Response.json({ ...item, status: "approved", version: 2, reviewReason: "valid_sample" });
        default:
          return fallback(resource, init);
      }
    });
    render(<App />);
    await user.click(await screen.findByRole("button", { name: "Посмотреть пример" }));
    expect(await screen.findByText("Хочу проверить готовность паспорта.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Создать QR-сессию" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Одобрить" }));
    expect(await screen.findByText("Нет записей для проверки.")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledWith("/v1/contributions/" + sessionId + "/review",
      expect.objectContaining({ method: "PATCH", body: JSON.stringify({ version: 1, decision: "approved", reason: "valid_sample" }) }));
  });

  it("shows empty analytics without losing the operator's station selection", async () => {
    render(<App />);
    const user = await signIn();
    await user.selectOptions(screen.getByLabelText("Стойка"), "healthcare");
    const counts = { sessionsCreated: 0, sessionsJoined: 0, inferenceWindows: 0, uncertainWindows: 0 };
    fetchMock.mockResolvedValueOnce(Response.json({
      ...counts, from: stamp(-1000), to: stamp(0), p95InferenceMs: null, bySector: [{ ...counts, sector: "healthcare" }],
    })).mockResolvedValueOnce(Response.json({ items: [], nextCursor: null }));
    await user.click(screen.getByRole("button", { name: "Аналитика" }));
    expect(await screen.findByText("Нет данных")).toBeVisible();
    expect(await screen.findByText("Нет записей для проверки.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Сессия" }));
    expect(screen.getByLabelText("Стойка")).toHaveValue("healthcare");
  });

  it("signs in and revokes access on logout", async () => {
    render(<App />);
    const user = await signIn();
    await user.click(screen.getByRole("button", { name: "Выйти" }));
    expect(await screen.findByLabelText("Рабочая почта")).toHaveFocus();
    expect(screen.getByRole("figure", { name: "Жесты из частиц" })).toBeVisible();
    const logout = fetchMock.mock.calls.find(([url]) => url === "/v1/auth/logout");
    expect(new Headers(logout?.[1]?.headers).get("Authorization")).toBe(`Bearer ${"a".repeat(32)}`);
  });

  it("restores an existing login from the refresh cookie", async () => {
    authRestored = true;
    localStorage.setItem("echosign:auth-version", crypto.randomUUID());
    render(<App />);
    expect(await screen.findByRole("button", { name: "Создать QR-сессию" })).toBeEnabled();
    expect(fetchMock).toHaveBeenCalledWith("/v1/auth/refresh", expect.objectContaining({ method: "POST", credentials: "same-origin" }));
  });

  it("refreshes and retries with the same key, rotates after 410, and closes the stream", async () => {
    render(<App />);
    const user = await signIn();
    accessRejected = true;
    await user.click(screen.getByRole("button", { name: "Создать QR-сессию" }));
    expect(await screen.findByRole("img", { name: /QR-код/ })).toBeVisible();
    expect(screen.getByRole("timer")).toHaveTextContent(/действует еще/);
    const writes = fetchMock.mock.calls.filter(([url]) => url === "/v1/sessions");
    expect(writes).toHaveLength(2);
    const first = new Headers(writes[0][1]?.headers);
    const second = new Headers(writes[1][1]?.headers);
    expect(second.get("Idempotency-Key")).toBe(first.get("Idempotency-Key"));
    expect(second.get("Authorization")).toBe(`Bearer ${"b".repeat(32)}`);
    await user.click(screen.getByRole("button", { name: "Обновить QR-код" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("QR-код недоступен");
    expect(screen.queryByRole("img", { name: /QR-код/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Обновить QR-код" }));
    expect(await screen.findByRole("img", { name: /QR-код/ })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Закрыть сессию" }));
    expect(await screen.findByText("Сессия закрыта")).toBeVisible();
    expect(MockSocket.instances[0].readyState).toBe(3);
  });

  it("sends a quick phrase in one click after the client joins", async () => {
    render(<App />);
    const user = await signIn();
    await user.click(screen.getByRole("button", { name: "Создать QR-сессию" }));
    await waitFor(() => expect(MockSocket.instances).toHaveLength(1));
    const socket = MockSocket.instances[0];
    expect(socket.protocol).toBe("echosign.v1");
    expect(socket.url.pathname).toBe(`${path}/stream`);
    act(() => {
      socket.emit("session.ready", { role: "operator", session, heartbeatIntervalMs: 20000, maxMessageBytes: 49152 });
      socket.emit("session.resume.result", { status: "ok" });
      session = { ...session, status: "active", mobileLocale: "ru" };
      socket.emit("session.state", { session });
    });
    expect(screen.getByText("Клиент подключился")).toBeVisible();
    expect(screen.getByText(/Голосовой ввод недоступен/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Покажите паспорт." }));
    expect(socket.sent).toContainEqual(expect.objectContaining({
      type: "operator.message",
      payload: expect.objectContaining({ source: "quick_phrase", phase: "final", text: null, locale: "ru", phraseId: "ps_show_passport" }),
    }));
  });

  it("supports keyboard activation and persists high contrast", async () => {
    const view = render(<App />);
    await screen.findByRole("heading", { name: /Разговор/ });
    const toggle = screen.getByRole("button", { name: "Высокий контраст" });
    toggle.focus();
    await userEvent.setup({ delay: null }).keyboard("[Space]");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle.closest("[data-contrast]")).toHaveAttribute("data-contrast", "high");
    view.unmount();
    render(<App />);
    await screen.findByRole("heading", { name: /Разговор/ });
    expect(screen.getByRole("button", { name: "Высокий контраст" })).toHaveAttribute("aria-pressed", "true");
  });
});
