import { createRenderer } from "./renderer";

export const poses = ["Ладонь", "Один", "Два", "Три", "Четыре", "Пять", "Логотип EchoSign"] as const;
const logoIndex = poses.length - 1;
const holdSeconds = [2.6, 1.85, 1.65, 1.65, 1.65, 1.85, 3.1];
const ease = (t: number) => t * t * (3 - 2 * t);

export function runParticles(canvas: HTMLCanvasElement, data: ArrayBuffer, reduced: boolean,
  onChange: (index: number, paused: boolean) => void) {
  const renderer = createRenderer(canvas, data);
  let visible = false, paused = reduced, held = false;
  let yaw = 0, pitch = 0;
  let targetYaw = 0, targetPitch = 0;
  let time = 0, remaining = holdSeconds[0], index = 0;
  let frame = 0, last = 0;
  let slowFrames = 0, samples = 0;
  // Middle, ring, little finger and thumb. The index finger stays extended.
  const bends = new Float32Array(4);
  const start = new Float32Array(4);
  let progress = 1, duration = 1, mark = 0, startMark = 0;

  function draw() {
    renderer.draw(time, bends, mark, yaw + .11 * Math.sin(time * .72), pitch + .04 * Math.cos(time));
  }

  function interpolate() {
    for (let i = 0; i < bends.length; i++) {
      const target = index > 0 && index <= i + 1 ? 1 : 0;
      const t = index === 1 ? Math.min(1, Math.max(0, (progress - i * .055) / .835)) : progress;
      bends[i] = start[i] + (target - start[i]) * ease(t);
    }
    mark = startMark + ((index === logoIndex ? 1 : 0) - startMark) * ease(progress);
  }

  function select(next: number, manual: boolean) {
    start.set(bends);
    startMark = mark;
    index = next;
    duration = index === logoIndex || mark > 0 ? 1.35 : index === 1 ? .88 : .66;
    progress = paused ? 1 : 0;
    remaining = manual ? 6 : holdSeconds[index];
    targetYaw = targetPitch = 0;
    if (paused) {
      yaw = pitch = 0;
      interpolate();
      draw();
    }
    onChange(index, paused);
  }

  function tick(now: number) {
    const interval = last ? now - last : 0;
    last = now;
    if (interval > 19) slowFrames++;
    if (++samples === 60) {
      if (slowFrames > 15) renderer.lowerLoad();
      samples = slowFrames = 0;
    }
    const dt = Math.min(.05, interval / 1000);
    time += dt;
    if (!held) {
      remaining -= dt;
      if (remaining <= 0) select((index + 1) % poses.length, false);
    }
    if (progress < 1) {
      progress = Math.min(1, progress + dt / duration);
      interpolate();
    }
    const follow = 1 - Math.exp(-16 * dt);
    yaw += (targetYaw - yaw) * follow;
    pitch += (targetPitch - pitch) * follow;
    draw();
    frame = requestAnimationFrame(tick);
  }

  function update() {
    cancelAnimationFrame(frame);
    last = 0;
    if (!document.hidden && visible && !paused) frame = requestAnimationFrame(tick);
  }
  function resize() {
    renderer.resize(canvas.clientWidth, canvas.clientHeight);
    draw();
  }
  const bounds = new ResizeObserver(resize);
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    update();
  });
  resize();
  bounds.observe(canvas);
  observer.observe(canvas);
  document.addEventListener("visibilitychange", update);

  return {
    pause(value: boolean) {
      paused = value;
      if (paused) {
        progress = 1;
        interpolate();
        draw();
      }
      onChange(index, paused);
      update();
    },
    next() { select((index + 1) % poses.length, true); },
    reset() { select(0, true); },
    hold(value: boolean) {
      held = value;
      if (!held) remaining = 6;
    },
    rotation() { return { yaw: targetYaw, pitch: targetPitch }; },
    rotate(x: number, y: number) {
      targetYaw = x;
      targetPitch = y;
      remaining = 6;
      if (paused) {
        yaw = x;
        pitch = y;
        draw();
      }
    },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      bounds.disconnect();
      document.removeEventListener("visibilitychange", update);
      renderer.dispose();
    },
  };
}
