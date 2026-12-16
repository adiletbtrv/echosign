import { createRenderer } from "./renderer";

type Renderer = ReturnType<typeof createRenderer>;
type Frame = Parameters<Renderer["draw"]>;
export type RenderRequest =
  | { type: "init"; canvas: OffscreenCanvas; geometry: ArrayBuffer }
  | { type: "resize"; width: number; height: number; ratio: number }
  | { type: "lower" }
  | { type: "frame"; args: Frame };

export function prepareSurface(canvas: HTMLCanvasElement, geometry: ArrayBuffer, software: boolean,
  signal: AbortSignal, onLost: () => void): Promise<Renderer> {
  if (software || !canvas.transferControlToOffscreen || typeof Worker === "undefined") {
    return Promise.resolve(createRenderer(canvas, geometry, software));
  }

  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./render.worker.ts", import.meta.url), { type: "module" });
    const send = (message: RenderRequest, transfer: Transferable[] = []) => worker.postMessage(message, transfer);
    let busy = false;
    let pending: Frame | undefined;
    function dispose() {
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
        busy = false;
        if (pending) draw(...pending);
        pending = undefined;
      }
    };
    const offscreen = canvas.transferControlToOffscreen();
    send({ type: "init", canvas: offscreen, geometry }, [offscreen]);
  });
}
