import { sampleMark } from "./mark";
import { maxPoints, mobilePoints, stride } from "./geometry";
import { createCanvasRenderer } from "./canvas";
import vertex from "./palm.vert?raw";
import fragment from "./palm.frag?raw";

// Open XYZ (1/256 mm) and normal, digit index, curled XYZ and normal,
// then the midpoint offset (2/3 mm) that bends each particle's trajectory.
// Smaller buffers also reduce blending and compositing work on high-DPI phones.
const budgets = [6000, 10000, 15000, mobilePoints, maxPoints];
const resolution = [384, 480, 560, 680, 1024];

export function createRenderer(canvas: HTMLCanvasElement | OffscreenCanvas, data: ArrayBuffer, software = false) {
  // Hosts without byte ranges return the full file, which remains valid.
  const count = data.byteLength / stride;
  if (count !== mobilePoints && count !== maxPoints) throw new Error("Invalid palm geometry");
  if (software && "clientWidth" in canvas) return createCanvasRenderer(canvas, data);
  const gl = canvas.getContext("webgl2", {
    alpha: false, antialias: false, depth: false, stencil: false, powerPreference: "low-power",
  });
  if (!gl) throw new Error("WebGL 2 unavailable");

  const program = gl.createProgram();
  const buffer = gl.createBuffer();
  const dispose = () => {
    gl.deleteBuffer(buffer);
    gl.useProgram(null);
    gl.deleteProgram(program);
  };
  try {
    if (!program || !buffer) throw new Error("Graphics resources unavailable");
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) throw new Error("Shader unavailable");
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) ?? "Could not link particle shaders");
    }
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const mark = sampleMark(count);
    gl.bufferData(gl.ARRAY_BUFFER, data.byteLength + mark.byteLength, gl.STATIC_DRAW);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
    gl.bufferSubData(gl.ARRAY_BUFFER, data.byteLength, mark);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.SHORT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.BYTE, true, stride, 6);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.UNSIGNED_BYTE, false, stride, 9);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 3, gl.SHORT, false, stride, 10);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 3, gl.BYTE, true, stride, 16);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 2, gl.FLOAT, false, 0, data.byteLength);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(1, 1, 1, 1);
  } catch (error) {
    dispose();
    throw error;
  }

  const clock = gl.getUniformLocation(program, "time");
  const flexion = gl.getUniformLocation(program, "flexion");
  const gather = gl.getUniformLocation(program, "gather");
  const logo = gl.getUniformLocation(program, "logo");
  const rotation = gl.getUniformLocation(program, "rotation");
  const offset = gl.getUniformLocation(program, "offset");
  const scale = gl.getUniformLocation(program, "scale");
  let level = budgets.indexOf(count);
  let width = 0;
  let height = 0;

  let pixelRatio = 1;
  const resize = (w: number, h: number, ratio = window.devicePixelRatio) => {
    pixelRatio = ratio;
    width = w;
    height = h;
    if (!width || !height) return;
    // Some servers ignore the mobile range request and return desktop geometry.
    if (w <= 480) level = Math.min(level, budgets.indexOf(mobilePoints));
    const dpr = Math.min(pixelRatio, 2, resolution[level] / Math.max(w, h, 1));
    const pixelWidth = Math.max(1, Math.round(w * dpr));
    const pixelHeight = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const side = Math.min(canvas.width, canvas.height);
    gl.viewport((canvas.width - side) / 2, (canvas.height - side) / 2, side, side);
    gl.uniform1f(scale, side / 620 * Math.sqrt(maxPoints / budgets[level]));
  };

  return {
    dispose, resize,
    lowerLoad() {
      if (level > 0) {
        level--;
        resize(width, height, pixelRatio);
      }
    },
    draw(seconds: number, bends: Float32Array, mark: number, amount: number, yaw: number, pitch: number, x = 0, y = 0) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(clock, seconds);
      gl.uniform4fv(flexion, bends);
      gl.uniform1f(logo, mark);
      gl.uniform1f(gather, amount);
      gl.uniform2f(rotation, yaw, pitch);
      gl.uniform2f(offset, x, y);
      gl.drawArrays(gl.POINTS, 0, budgets[level]);
    },
  };
}
