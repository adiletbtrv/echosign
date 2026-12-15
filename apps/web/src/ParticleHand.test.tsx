import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ParticleHand } from "./ParticleHand";
import { runParticles } from "./particles/scene";

vi.mock("./particles/scene", () => ({ runParticles: vi.fn() }));

const controls = { pose: vi.fn(), pause: vi.fn(), dispose: vi.fn() };
const surface = () => screen.getByRole("button", { name: "Зафиксировать ладонь" });

beforeEach(() => {
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.stubGlobal("IntersectionObserver", class {});
  vi.stubGlobal("ResizeObserver", class {});
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new ArrayBuffer(10))));
  vi.mocked(runParticles).mockReturnValue(controls);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("keeps the palm image without advertising controls when graphics are unavailable", () => {
  vi.stubGlobal("WebGL2RenderingContext", undefined);
  const { container } = render(<ParticleHand />);
  expect(container.querySelector("img")).toHaveAttribute("src", "/motion/poster.webp");
  expect(surface()).toBeDisabled();
  expect(fetch).not.toHaveBeenCalled();
});

it("supports keyboard pinning, rotation, release and pause", async () => {
  const view = render(<ParticleHand />);
  const pause = await screen.findByRole("button", { name: "Приостановить анимацию" });
  fireEvent.click(surface());
  expect(surface()).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(surface(), { key: "ArrowRight" });
  expect(controls.pose).toHaveBeenLastCalledWith(true, -.22, 0);
  fireEvent.keyDown(surface(), { key: "Escape" });
  expect(controls.pose).toHaveBeenLastCalledWith(false, 0, 0);
  fireEvent.click(pause);
  expect(controls.pause).toHaveBeenLastCalledWith(true);
  view.unmount();
  expect(controls.dispose).toHaveBeenCalledOnce();
});

it("starts with a stationary palm when reduced motion is requested", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  render(<ParticleHand />);
  const play = await screen.findByRole("button", { name: "Воспроизвести анимацию" });
  expect(runParticles).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), expect.any(ArrayBuffer), true);
  fireEvent.click(play);
  expect(controls.pause).toHaveBeenCalledWith(false);
});
