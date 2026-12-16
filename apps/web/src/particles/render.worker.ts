import { createRenderer } from "./renderer";
import type { RenderRequest } from "./surface";

let renderer: ReturnType<typeof createRenderer>;

self.onmessage = ({ data }: MessageEvent<RenderRequest>) => {
  switch (data.type) {
    case "init":
      data.canvas.addEventListener("webglcontextlost", () => self.postMessage("lost"));
      renderer = createRenderer(data.canvas, data.geometry);
      self.postMessage("ready");
      break;
    case "resize":
      renderer.resize(data.width, data.height, data.ratio);
      break;
    case "lower":
      renderer.lowerLoad();
      break;
    case "frame":
      renderer.draw(...data.args);
      self.postMessage("drawn");
      break;
  }
};
