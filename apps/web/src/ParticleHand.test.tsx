import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ParticleHand } from "./ParticleHand";
import { createRenderer } from "./particles/renderer";

vi.mock("./particles/renderer", () => ({ createRenderer: vi.fn() }));

const renderer = { draw: vi.fn(), resize: vi.fn(), lowerLoad: vi.fn(), dispose: vi.fn() };
const surface = () => screen.findByRole("button", { name: "Следующий жест" });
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
  expect(container.querySelector("img")).toHaveAttribute("src", "/motion/poster.webp");
  expect(screen.getByRole("button")).toBeDisabled();
  expect(fetch).not.toHaveBeenCalled();
});

it("counts automatically, then gives manual selections time before resuming", async () => {
  const view = render(<ParticleHand />);
  const hand = await surface();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  elapse(3600);
  expect(hand).toHaveAccessibleDescription(/^Один\./);
  expect(Array.from(renderer.draw.mock.lastCall?.[1])).toEqual([1, 1, 1, 1]);
  fireEvent.click(hand);
  fireEvent.click(hand);
  elapse(4500);
  expect(hand).toHaveAccessibleDescription(/^Три\./);
  expect(Array.from(renderer.draw.mock.lastCall?.[1])).toEqual([0, 0, 1, 1]);
  elapse(1800);
  expect(hand).toHaveAccessibleDescription(/^Четыре\./);
  fireEvent.keyDown(hand, { code: "KeyP" });
  const count = renderer.draw.mock.calls.length;
  elapse(7000);
  expect(renderer.draw).toHaveBeenCalledTimes(count);
  fireEvent.keyDown(hand, { code: "KeyP" });
  elapse(2500);
  expect(hand).toHaveAccessibleDescription(/^Пять\./);
  view.unmount();
  expect(renderer.dispose).toHaveBeenCalledOnce();
  expect(frame).toBeUndefined();
});

it("steps through all five gestures, mark and palm without animation in reduced motion", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  render(<ParticleHand />);
  const hand = await surface();
  for (const label of ["Один", "Два", "Три", "Четыре", "Пять", "Логотип EchoSign", "Ладонь", "Один"]) {
    fireEvent.click(hand);
    expect(hand).toHaveAccessibleDescription(new RegExp("^" + label));
    expect(renderer.draw.mock.lastCall?.[2]).toBe(label === "Логотип EchoSign" ? 1 : 0);
    expect(frame).toBeUndefined();
  }
  fireEvent.keyDown(hand, { key: "ArrowRight" });
  expect(renderer.draw.mock.lastCall?.[3]).toBe(-.22);
  fireEvent.keyDown(hand, { key: "Escape" });
  expect(hand).toHaveAccessibleDescription(/^Ладонь\./);
});
