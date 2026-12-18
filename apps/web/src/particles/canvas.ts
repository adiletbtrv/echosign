import { sampleMark } from "./mark";

// A smaller sample of the same geometry for browsers without a WebGL context.
const fraction = (x: number) => x - Math.floor(x);
const smooth = (x: number) => {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
};

export function createCanvasRenderer(canvas: HTMLCanvasElement, data: ArrayBuffer) {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Canvas unavailable");
  const bytes = new DataView(data);
  const mark = sampleMark(canvas.clientWidth <= 480 ? 5000 : 10000);
  const points = Array.from({ length: mark.length / 2 }, (_, i) => {
    const base = i * 22;
    const coord = (offset: number) => bytes.getInt16(base + offset, true) / 32000;
    const seed = fraction((i + 1) * .618034);
    const strand = fraction((i + 1) * .754877) * 2 - 1;
    const depth = fraction((i + 1) * .414214);
    const dust = fraction((i + 1) * .328173);
    return {
      x: coord(0), y: coord(2), z: coord(4), digit: bytes.getUint8(base + 9),
      dx: coord(10) - coord(0), dy: coord(12) - coord(2), dz: coord(14) - coord(4),
      mx: mark[i * 2], my: mark[i * 2 + 1], mz: (depth - .5) * .055,
      phase: seed * 2 * Math.PI, strand, depth, dust,
      spread: .005 + .085 * smooth((dust - .83) / .14) + .14 * smooth((-coord(2) - .37) / .48),
    };
  });

  const tones = ["#123cba", "#0061ed", "#07188f", "#164bdc"];
  let count = points.length;
  return {
    resize(width: number, height: number) {
      const ratio = Math.min(devicePixelRatio, (width <= 480 ? 480 : 850) / Math.max(1, width, height));
      canvas.width = Math.max(1, Math.round(width * ratio));
      canvas.height = Math.max(1, Math.round(height * ratio));
    },
    lowerLoad() { count = Math.max(2200, Math.floor(count * .75)); },
    dispose() { points.length = 0; },
    draw(time: number, bends: Float32Array, logo: number, gather: number, yaw: number, pitch: number, offsetX = 0, offsetY = 0) {
      const cx = canvas.width / 2, cy = canvas.height / 2, scale = Math.min(cx, cy);
      const size = Math.max(1.15, scale * .007 * Math.sqrt(10000 / count));
      const drift = time * .38;
      const tilt = .83 + .37 * Math.sin(drift * 1.4), roll = .38 + .34 * Math.cos(drift);
      const ct = Math.cos(tilt), st = Math.sin(tilt), cr = Math.cos(roll), sr = Math.sin(roll);
      const ca = Math.cos(yaw), sa = Math.sin(yaw), cb = Math.cos(pitch - .12 * (1 - logo)), sb = Math.sin(pitch - .12 * (1 - logo));
      const cc = Math.cos(.22 * (1 - logo)), sc = Math.sin(.22 * (1 - logo));
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const lift = .04 * Math.cos(.6 * time);
      const band = Math.ceil(count / tones.length);
      for (let i = 0; i < count; i++) {
        const p = points[i];
        if (i % band === 0) ctx.fillStyle = tones[i / band];
        const a = p.phase + drift * (1 + .24 * p.strand);
        const width = .61 + .12 * Math.sin(3 * a - drift * 3 + p.strand * 1.6)
          + .065 * Math.sin(5 * a - time * .57) + .14 * p.strand
          + (p.depth - .5) * (.065 + .52 * smooth((p.dust - .84) / .16));
        const u = width * Math.cos(a);
        const v = width * Math.sin(a) * ct - .42 * Math.sin(2 * a + time * .29 + p.strand * 1.9) * st;
        let x = cr * u - sr * v + .055 * Math.sin(.74 * time + a);
        let y = sr * u + cr * v + lift;
        const bend = bends[p.digit];
        const formY = logo ? p.my : p.y + p.dy * bend;
        const delay = .16 * p.depth + .07 * smooth((p.dust - .83) / .14) + .05 * (formY + 1);
        const pull = p.dust > .97 ? 0 : smooth((gather - delay) / .66);
        if (pull > 0) {
          const spread = logo ? .003 + p.spread * .12 : p.spread;
          const swirl = p.phase + time * (.84 + p.depth * .61);
          const hx = (p.x + p.dx * bend) * (1 - logo) + p.mx * logo + spread * Math.cos(swirl);
          const hy = formY + spread * Math.sin(swirl);
          const hz = (p.z + p.dz * bend) * (1 - logo) + p.mz * logo;
          const rx = ca * hx - sa * hz, ry = cb * hy - sb * (sa * hx + ca * hz);
          const arc = 4 * pull * (1 - pull) * (.25 + .12 * p.strand);
          const tangentX = -y * arc, tangentY = x * arc;
          x += tangentX + (cc * rx - sc * ry - x) * pull;
          y += tangentY + (sc * rx + cc * ry - y) * pull;
        }
        x += offsetX;
        y += offsetY;
        const fade = 1 - smooth((x * x + y * y - .86) / .14);
        ctx.globalAlpha = (.19 + .39 * p.depth) * fade * (1 - pull * (1 - logo) * Math.min(.85, p.spread * 6));
        ctx.fillRect(cx + scale * x, cy - scale * y, size, size);
      }
    },
  };
}
