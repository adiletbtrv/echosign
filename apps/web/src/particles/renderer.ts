import vertex from "./palm.vert?raw";
import fragment from "./palm.frag?raw";

// Each record stores XYZ in 1/256 mm, a normalized signed-byte normal and one pad byte.
const stride = 10;
const maxPoints = 36000;
const budgets = [12000, 22000, maxPoints];

export function createRenderer(canvas: HTMLCanvasElement, data: ArrayBuffer) {
  if (data.byteLength !== stride * maxPoints) throw new Error("Invalid palm geometry");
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
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.SHORT, false, stride, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.BYTE, true, stride, 6);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(1, 1, 1, 1);
  } catch (error) {
    dispose();
    throw error;
  }

  const clock = gl.getUniformLocation(program, "time");
  const gather = gl.getUniformLocation(program, "gather");
  const rotation = gl.getUniformLocation(program, "rotation");
  const scale = gl.getUniformLocation(program, "scale");
  let level = budgets.length - 1;
  let width = 0;
  let height = 0;

  const resize = (w: number, h: number) => {
    width = w;
    height = h;
    const dpr = Math.min(window.devicePixelRatio, 2, (640 + level * 192) / Math.max(w, h, 1));
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr));
    const side = Math.min(canvas.width, canvas.height);
    gl.viewport((canvas.width - side) / 2, (canvas.height - side) / 2, side, side);
    gl.uniform1f(scale, side / 620 * Math.sqrt(maxPoints / budgets[level]));
  };

  return {
    dispose, resize,
    lowerLoad() {
      if (level > 0) {
        level--;
        resize(width, height);
      }
    },
    draw(seconds: number, amount: number, yaw: number, pitch: number) {
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(clock, seconds);
      gl.uniform1f(gather, amount);
      gl.uniform2f(rotation, yaw, pitch);
      gl.drawArrays(gl.POINTS, 0, budgets[level]);
    },
  };
}
