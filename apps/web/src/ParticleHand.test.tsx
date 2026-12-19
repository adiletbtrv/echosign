import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ParticleHand } from "./ParticleHand";
import { createRenderer } from "./particles/renderer";

vi.mock("./particles/renderer", () => ({ createRenderer: vi.fn() }));

const renderer = { draw: vi.fn(), resize: vi.fn(), lowerLoad: vi.fn(), dispose: vi.fn() };
const surface = () => screen.findByRole("button", { name: "Собрать частицы" });
let frame: FrameRequestCallback | undefined;
let now: number;

function elapse(ms: number) {
  act(() => {
    for (let i = 0; i < ms; i += 16) {
      now += 16;
      frame?.(now);
    }
  });
}

beforeEach(() => {
  now = 0;
  frame = undefined;
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
      callback([{ isIntersecting: true }]);
    }
    observe = vi.fn();
    disconnect = vi.fn();
  });
  vi.stubGlobal("ResizeObserver", class { observe = vi.fn(); disconnect = vi.fn(); });
  vi.stubGlobal("requestAnimationFrame", (tick: FrameRequestCallback) => { frame = tick; return 1; });
  vi.stubGlobal("cancelAnimationFrame", () => { frame = undefined; });
  vi.stubGlobal("matchMedia", undefined);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ArrayBuffer(22))));
  vi.mocked(createRenderer).mockReturnValue(renderer);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("keeps only the static poster without visibility tracking", () => {
  vi.stubGlobal("IntersectionObserver", undefined);
  const { container } = render(<ParticleHand />);
  expect(container.querySelector("img")).toHaveAttribute("src", "/motion/flight.webp");
  expect(screen.getByRole("button")).toBeDisabled();
  expect(screen.getByRole("button")).not.toHaveAttribute("aria-describedby");
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps flying until a tap, then disperses without advancing the gesture", async () => {
  const view = render(<ParticleHand />);
  const hand = await surface();
  elapse(18000);
  expect(renderer.draw.mock.calls.every(call => call[3] === 0)).toBe(true);
  expect(renderer.draw.mock.lastCall?.[0]).toBeGreaterThan(12);
  expect(renderer.draw.mock.lastCall?.[0]).toBeLessThan(15);
  fireEvent.click(hand);
  elapse(200);
  expect(renderer.draw.mock.lastCall?.[3]).toBeGreaterThan(0);
  expect(renderer.draw.mock.lastCall?.[3]).toBeLessThan(1);
  elapse(100);
  expect(renderer.draw.mock.lastCall?.[3]).toBeGreaterThan(.4);
  expect(renderer.draw.mock.lastCall?.[3]).toBeLessThan(.65);
  elapse(300);
  expect(hand).toHaveAccessibleDescription(/^Ладонь\./);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
  elapse(1800);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(0);
  fireEvent.click(hand);
  expect(hand).toHaveAccessibleDescription(/^Один\./);
  fireEvent.keyDown(hand, { code: "KeyP" });
  const count = renderer.draw.mock.calls.length;
  elapse(7000);
  expect(renderer.draw).toHaveBeenCalledTimes(count);
  fireEvent.keyDown(hand, { code: "KeyP" });
  elapse(3000);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(0);
  view.unmount();
  expect(renderer.dispose).toHaveBeenCalledOnce();
  expect(frame).toBeUndefined();
});

it("pauses and resumes animation through the visible control", async () => {
  render(<ParticleHand />);
  const pause = await screen.findByRole("button", { name: "Пауза анимации" });
  elapse(1000);
  fireEvent.click(pause);
  const count = renderer.draw.mock.calls.length;
  elapse(1000);
  expect(renderer.draw).toHaveBeenCalledTimes(count);
  fireEvent.click(screen.getByRole("button", { name: "Продолжить анимацию" }));
  elapse(1000);
  expect(renderer.draw.mock.calls.length).toBeGreaterThan(count);
  expect(pause).toHaveAccessibleName("Пауза анимации");
});

it("gathers on pointer down, stays assembled while dragging and releases on cancel", async () => {
  render(<ParticleHand />);
  const hand = await surface();
  hand.setPointerCapture = vi.fn();
  Object.defineProperty(hand, "clientWidth", { value: 500 });
  const pointer = (type: string, clientX: number, clientY = 0) => {
    const event = new MouseEvent(type, { clientX, clientY, bubbles: true });
    Object.assign(event, { pointerId: 1, isPrimary: true, pointerType: "touch" });
    fireEvent(hand, event);
  };
  pointer("pointerdown", 100);
  elapse(1000);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
  pointer("pointermove", 102, 2);
  elapse(48);
  expect(renderer.draw.mock.lastCall?.slice(6)).toEqual([0, 0]);
  pointer("pointermove", 245, -90);
  elapse(64);
  const drag = renderer.draw.mock.lastCall;
  expect(drag?.[6]).toBeGreaterThan(.25);
  expect(drag?.[6]).toBeLessThan(.4);
  expect(drag?.[7]).toBeGreaterThan(.18);
  expect(drag?.[7]).toBeLessThan(.3);
  elapse(4800);
  expect(renderer.draw.mock.lastCall?.[4]).toBeLessThan(-.6);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
  pointer("pointercancel", 245);
  elapse(1100);
  expect(renderer.draw.mock.lastCall?.[6]).toBeCloseTo(0);
  expect(renderer.draw.mock.lastCall?.[7]).toBeCloseTo(0);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(0);
  pointer("pointerdown", 100);
  expect(hand).toHaveAccessibleDescription(/^Ладонь\./);
  pointer("pointermove", 130);
  elapse(2000);
  pointer("pointerup", 130);
  elapse(1100);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(0);
  fireEvent.click(hand);
  expect(hand).toHaveAccessibleDescription(/^Один\./);
});

it("allows direct pose selection while manually paused", async () => {
  render(<ParticleHand />);
  const hand = await surface();
  fireEvent.keyDown(hand, { code: "KeyP" });
  for (const label of ["Ладонь", "Один", "Два", "Три", "Четыре", "Пять", "Логотип EchoSign", "Ладонь", "Один"]) {
    fireEvent.click(hand);
    expect(hand).toHaveAccessibleDescription(new RegExp("^" + label));
    expect(renderer.draw.mock.lastCall?.[2]).toBe(label === "Логотип EchoSign" ? 1 : 0);
    expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
  }
  fireEvent.keyDown(hand, { key: "ArrowRight" });
  expect(renderer.draw.mock.lastCall?.[4]).toBe(-.22);
  expect(frame).toBeUndefined();
  fireEvent.keyDown(hand, { key: "Escape" });
  expect(hand).toHaveAccessibleDescription(/^Свободный полет\./);
});

it("releases the previous pose into flight before a rapid second tap assembles the next", async () => {
  render(<ParticleHand />);
  const hand = await surface();
  fireEvent.click(hand);
  elapse(530);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
  renderer.draw.mockClear();
  fireEvent.click(hand);
  elapse(150);
  expect(renderer.draw.mock.lastCall?.[3]).toBeGreaterThan(.4);
  expect(renderer.draw.mock.lastCall?.[3]).toBeLessThan(.75);
  elapse(670);
  expect(renderer.draw.mock.calls.some(call => call[3] === 0)).toBe(true);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
  expect(Array.from(renderer.draw.mock.lastCall?.[1])).toEqual([1, 1, 1, 1]);
});

it("changes the logo only in free flight and gives each completed pose time to settle", async () => {
  render(<ParticleHand />);
  const hand = await surface();
  for (let i = 0; i < 8; i++) {
    renderer.draw.mockClear();
    fireEvent.click(hand);
    elapse(i === 0 ? 580 : 880);
    const calls = renderer.draw.mock.calls;
    expect(calls.at(-1)?.[3]).toBe(1);
    expect(calls.at(-1)?.[2]).toBe(i === 6 ? 1 : 0);
    if (i >= 6) {
      const changed = calls.find(call => call[2] !== calls[0][2]);
      expect(changed?.[3]).toBe(0);
    }
    for (let j = 1; j < calls.length; j++) {
      expect(Math.abs(calls[j][3] - calls[j - 1][3])).toBeLessThan(.065);
    }
  }
});

it("brakes before reversing a partially gathered hand", async () => {
  render(<ParticleHand />);
  const hand = await surface();
  fireEvent.click(hand);
  elapse(400);
  const previous = renderer.draw.mock.lastCall?.[3];
  fireEvent.click(hand);
  elapse(16);
  expect(renderer.draw.mock.lastCall?.[3]).toBeGreaterThan(previous);
  elapse(250);
  expect(renderer.draw.mock.lastCall?.[3]).toBeLessThan(previous);
  elapse(530);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
});

it("requests the smaller point budget on narrow screens", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(max-width: 760px)", addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  render(<ParticleHand />);
  await surface();
  expect(fetch).toHaveBeenCalledWith("/motion/count.bin", expect.objectContaining({
    headers: { Range: "bytes=0-483999" },
  }));
});

it("uses a fresh canvas with the same geometry if WebGL cannot start", async () => {
  vi.mocked(createRenderer).mockImplementationOnce(() => { throw new Error("No WebGL"); });
  render(<ParticleHand />);
  await surface();
  const [first, second] = vi.mocked(createRenderer).mock.calls;
  expect(second[0]).not.toBe(first[0]);
  expect(second[1]).toBe(first[1]);
  expect(second[2]).toBe(true);
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([false, true])("animates idle flight and gathering when reduced motion is %s", async (reduce) => {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: reduce && query.includes("reduced-motion") }));
  render(<ParticleHand />);
  const hand = await surface();
  elapse(500);
  expect(renderer.draw.mock.lastCall?.[0]).toBeCloseTo(.37, 2);
  fireEvent.click(hand);
  elapse(240);
  expect(renderer.draw.mock.lastCall?.[3]).toBeGreaterThan(.3);
  expect(renderer.draw.mock.lastCall?.[3]).toBeLessThan(.6);
  elapse(320);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
});
