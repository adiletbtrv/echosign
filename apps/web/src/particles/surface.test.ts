import { afterEach, expect, it, vi } from "vitest";
import { prepareSurface } from "./surface";

afterEach(() => vi.unstubAllGlobals());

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
