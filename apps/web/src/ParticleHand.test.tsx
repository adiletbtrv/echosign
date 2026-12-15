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
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ArrayBuffer(22))));
  vi.mocked(createRenderer).mockReturnValue(renderer);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("keeps only the static poster without graphics support", () => {
  vi.stubGlobal("WebGL2RenderingContext", undefined);
  const { container } = render(<ParticleHand />);
  expect(container.querySelector("img")).toHaveAttribute("src", "/motion/flight.webp");
  expect(screen.getByRole("button")).toBeDisabled();
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps flying until a tap, then disperses without advancing the gesture", async () => {
  const view = render(<ParticleHand />);
  const hand = await surface();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  elapse(18000);
  expect(renderer.draw.mock.calls.every(call => call[3] === 0)).toBe(true);
  expect(renderer.draw.mock.lastCall?.[0]).toBeGreaterThan(17);
  fireEvent.click(hand);
  elapse(200);
  expect(renderer.draw.mock.lastCall?.[3]).toBeGreaterThan(0);
  expect(renderer.draw.mock.lastCall?.[3]).toBeLessThan(1);
  elapse(800);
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

it("gathers on pointer down, stays assembled while dragging and releases on cancel", async () => {
  render(<ParticleHand />);
  const hand = await surface();
  hand.setPointerCapture = vi.fn();
  Object.defineProperty(hand, "clientWidth", { value: 500 });
  const pointer = (type: string, clientX: number) => {
    const event = new MouseEvent(type, { clientX, bubbles: true });
    Object.assign(event, { pointerId: 1, isPrimary: true });
    fireEvent(hand, event);
  };
  pointer("pointerdown", 100);
  elapse(600);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
  pointer("pointermove", 245);
  elapse(4800);
  expect(renderer.draw.mock.lastCall?.[4]).toBeLessThan(-.6);
  expect(renderer.draw.mock.lastCall?.[3]).toBe(1);
  pointer("pointercancel", 245);
  elapse(1100);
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

it("steps through all five gestures, mark and palm without animation in reduced motion", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  render(<ParticleHand />);
  const hand = await surface();
  for (const label of ["Ладонь", "Один", "Два", "Три", "Четыре", "Пять", "Логотип EchoSign", "Ладонь", "Один"]) {
    fireEvent.click(hand);
    expect(hand).toHaveAccessibleDescription(new RegExp("^" + label));
    expect(renderer.draw.mock.lastCall?.[2]).toBe(label === "Логотип EchoSign" ? 1 : 0);
    expect(frame).toBeUndefined();
  }
  fireEvent.keyDown(hand, { key: "ArrowRight" });
  expect(renderer.draw.mock.lastCall?.[4]).toBe(-.22);
  fireEvent.keyDown(hand, { key: "Escape" });
  expect(hand).toHaveAccessibleDescription(/^Свободный полет\./);
});
