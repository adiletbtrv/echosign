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
  await user.type(await screen.findByLabelText("Рабочая почта"), credentials.email);
  await user.type(screen.getByLabelText("Пароль"), credentials.password);
  await user.click(screen.getByRole("button", { name: "Войти" }));
  await screen.findByRole("button", { name: "Создать QR-сессию" });
  return user;
}

describe("Operator console", () => {
  it("signs in and revokes access on logout", async () => {
    render(<App />);
    const user = await signIn();
    await user.click(screen.getByRole("button", { name: "Выйти" }));
    expect(await screen.findByLabelText("Рабочая почта")).toHaveFocus();
    const logout = fetchMock.mock.calls.find(([url]) => url === "/v1/auth/logout");
    expect(new Headers(logout?.[1]?.headers).get("Authorization")).toBe(`Bearer ${"a".repeat(32)}`);
  });

  it("restores an existing login from the refresh cookie", async () => {
    authRestored = true;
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
      payload: expect.objectContaining({ source: "typed", phase: "final", text: "Покажите паспорт.", locale: "ru", phraseId: null }),
    }));
  });

  it("supports keyboard activation and persists high contrast", async () => {
    const view = render(<App />);
    await screen.findByLabelText("Рабочая почта");
    const toggle = screen.getByRole("button", { name: "Высокий контраст" });
    toggle.focus();
    await userEvent.setup({ delay: null }).keyboard("[Space]");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle.closest("[data-contrast]")).toHaveAttribute("data-contrast", "high");
    view.unmount();
    render(<App />);
    await screen.findByLabelText("Рабочая почта");
    expect(screen.getByRole("button", { name: "Высокий контраст" })).toHaveAttribute("aria-pressed", "true");
  });
});
