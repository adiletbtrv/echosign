import { createRenderer } from "./renderer";

type Renderer = ReturnType<typeof createRenderer>;
type Frame = Parameters<Renderer["draw"]>;
export type RenderRequest =
  | { type: "init"; canvas: OffscreenCanvas; geometry: ArrayBuffer }
  | { type: "resize"; width: number; height: number; ratio: number }
  | { type: "lower" }
  | { type: "frame"; args: Frame };

export function prepareSurface(canvas: HTMLCanvasElement, geometry: ArrayBuffer, software: boolean,
  signal: AbortSignal, onLost: () => void, onFirstFrame = () => {}): Promise<Renderer> {
  if (software || !canvas.transferControlToOffscreen || typeof Worker === "undefined") {
    const renderer = createRenderer(canvas, geometry, software);
    let painted = false;
    return Promise.resolve({
      ...renderer,
      draw(...args: Frame) {
        renderer.draw(...args);
        if (!painted) {
          painted = true;
          onFirstFrame();
        }
      },
    });
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./render.worker.ts", import.meta.url), { type: "module" });
    const send = (message: RenderRequest, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
    let busy = false;
    let slow = 0, samples = 0, started = 0;
    let painted = false;
    let pending: Frame | undefined;
    const startup = window.setTimeout(onLost, 3500);
    function dispose() {
      window.clearTimeout(startup);
      signal.removeEventListener("abort", abort);
      worker.terminate();
    }
    function abort() {
      dispose();
      reject(signal.reason);
    }
    // Keep only the newest pose while the previous frame is being rendered.
    function draw(...args: Frame) {
      if (busy) {
        pending = args;
        return;
      }
      busy = true;
      started = performance.now();
      send({ type: "frame", args });
    }
    signal.addEventListener("abort", abort, { once: true });
    worker.onerror = (event) => {
      event.preventDefault();
      if (!signal.aborted) onLost();
    };
    worker.onmessage = ({ data }: MessageEvent<"ready" | "lost" | "drawn">) => {
      if (signal.aborted) return;
      if (data === "lost") return onLost();
      if (data === "ready") {
        resolve({
          draw, dispose,
          lowerLoad: () => send({ type: "lower" }),
          resize: (width, height) => send({ type: "resize", width, height, ratio: devicePixelRatio }),
        });
      } else {
        if (!painted) {
          painted = true;
          window.clearTimeout(startup);
          onFirstFrame();
        }
        // A fast display can enqueue more than 60 frames/s. Only count actual stalls.
        if (pending && performance.now() - started > 19) slow++;
        if (++samples === 30) {
          if (slow >= 6) send({ type: "lower" });
          samples = slow = 0;
        }
        busy = false;
        if (pending) draw(...pending);
        pending = undefined;
      }
    };
    try {
      const offscreen = canvas.transferControlToOffscreen();
      send({ type: "init", canvas: offscreen, geometry }, [offscreen]);
    } catch (error) {
      dispose();
      reject(error);
    }
  });
}
