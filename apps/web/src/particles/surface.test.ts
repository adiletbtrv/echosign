import { afterEach, expect, it, vi } from "vitest";
import { prepareSurface } from "./surface";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("coalesces busy frames without losing the final pose and stops on abort", async () => {
  const sent = vi.fn();
  const terminate = vi.fn();
  let reply: (data: string) => void;
  vi.stubGlobal("Worker", class {
    postMessage = sent;
    terminate = terminate;
    onmessage?: (event: { data: string }) => void;
    constructor() { reply = (data) => this.onmessage?.({ data }); }
  });
  const canvas = document.createElement("canvas");
  canvas.transferControlToOffscreen = vi.fn();
  const stop = new AbortController();
  const lost = vi.fn();
  const firstFrame = vi.fn();
  const pending = prepareSurface(canvas, new ArrayBuffer(22), false, stop.signal, lost, firstFrame);
  reply!("ready");
  const renderer = await pending;
  const bends = new Float32Array(4);
  for (const t of [1, 2, 3]) renderer.draw(t, bends, 0, 1, 0, 0);
  expect(sent).toHaveBeenCalledTimes(2);
  expect(firstFrame).not.toHaveBeenCalled();
  reply!("drawn");
  expect(sent).toHaveBeenCalledTimes(3);
  expect(sent.mock.lastCall?.[0].args[0]).toBe(3);
  reply!("drawn");
  expect(firstFrame).toHaveBeenCalledOnce();
  stop.abort();
  expect(terminate).toHaveBeenCalledOnce();
  reply!("lost");
  expect(lost).not.toHaveBeenCalled();
});

it("reduces cost only when a pending frame waits beyond the frame budget", async () => {
  let now = 0, reductions = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  let reply: (data: string) => void;
  vi.stubGlobal("Worker", class {
    onmessage?: (event: { data: string }) => void;
    constructor() { reply = (data) => this.onmessage?.({ data }); }
    postMessage(message: { type: string }) {
      if (message.type === "lower") reductions++;
    }
    terminate = vi.fn();
  });
  const canvas = document.createElement("canvas");
  canvas.transferControlToOffscreen = vi.fn();
  const pending = prepareSurface(canvas, new ArrayBuffer(22), false, new AbortController().signal, vi.fn());
  reply!("ready");
  const renderer = await pending;
  const draw = () => renderer.draw(now, new Float32Array(4), 0, 1, 0, 0);
  draw();
  for (const latency of [10, 25]) {
    for (let i = 0; i < 30; i++) {
      draw();
      now += latency;
      reply!("drawn");
    }
    expect(reductions).toBe(latency === 10 ? 0 : 1);
  }
  renderer.dispose();
});
