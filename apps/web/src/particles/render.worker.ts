import { createRenderer } from "./renderer";
import type { RenderRequest } from "./surface";

let renderer: ReturnType<typeof createRenderer>;
let size: Extract<RenderRequest, { type: "resize" }> | undefined;
let lowerLoad = false;

self.onmessage = ({ data }: MessageEvent<RenderRequest>) => {
  switch (data.type) {
    case "init":
      data.canvas.addEventListener("webglcontextlost", () => self.postMessage("lost"));
      renderer = createRenderer(data.canvas, data.geometry);
      self.postMessage("ready");
      break;
    case "resize":
      size = data;
      break;
    case "lower":
      lowerLoad = true;
      break;
    case "frame":
      // Apply changes to the backing buffer in the same task as the repaint.
      if (size) {
        renderer.resize(size.width, size.height, size.ratio);
        size = undefined;
      }
      if (lowerLoad) {
        renderer.lowerLoad();
        lowerLoad = false;
      }
      renderer.draw(...data.args);
      self.postMessage("drawn");
      break;
  }
};
