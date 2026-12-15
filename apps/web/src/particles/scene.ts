import { createRenderer } from "./renderer";

export const poses = ["Ладонь", "Один", "Два", "Три", "Четыре", "Пять", "Логотип EchoSign"] as const;
const logoIndex = poses.length - 1;
const ease = (t: number) => t * t * (3 - 2 * t);

export function runParticles(canvas: HTMLCanvasElement, data: ArrayBuffer, reduced: boolean,
  onChange: (index: number, paused: boolean) => void) {
  const renderer = createRenderer(canvas, data);
  let visible = false, paused = reduced;
  let index = 0, nextIndex = 0;
  let gather = 0, held = false, preview = 0;
  let yaw = 0, pitch = 0;
  let targetYaw = 0, targetPitch = 0;
  let time = 0;
  let frame = 0, last = 0;
  let slowFrames = 0, samples = 0;
  // Middle, ring, little finger and thumb. The index finger stays extended.
  const bends = new Float32Array(4);
  const start = new Float32Array(4);
  let progress = 1, duration = 1, mark = 0, startMark = 0;

  function draw() {
    renderer.draw(time, bends, mark, gather, yaw + .11 * Math.sin(time * .72), pitch + .04 * Math.cos(time));
  }

  function interpolate() {
    for (let i = 0; i < bends.length; i++) {
      const target = index > 0 && index <= i + 1 ? 1 : 0;
      const t = index === 1 ? Math.min(1, Math.max(0, (progress - i * .055) / .835)) : progress;
      bends[i] = start[i] + (target - start[i]) * ease(t);
    }
    mark = startMark + ((index === logoIndex ? 1 : 0) - startMark) * ease(progress);
  }

  function notify() {
    onChange(held || preview > 0 ? index : -1, paused);
  }

  function begin() {
    held = true;
    preview = 0;
    index = nextIndex;
    start.set(bends);
    startMark = mark;
    // During free flight the target is invisible. If interrupted, morph from
    // the actual pose on screen, keeping every particle on a continuous path.
    duration = index === logoIndex || mark > 0 ? .86 : .49;
    progress = paused || gather === 0 ? 1 : 0;
    targetYaw = targetPitch = 0;
    interpolate();
    if (paused) {
      gather = 1;
      yaw = pitch = 0;
      draw();
    }
    notify();
  }

  function release(kind: "tap" | "hold" | "cancel") {
    if (!held) return;
    held = false;
    if (kind !== "cancel") nextIndex = (index + 1) % poses.length;
    preview = kind === "tap" ? 1.55 : 0;
    if (paused && !preview) {
      gather = 0;
      draw();
    }
    notify();
  }

  function reset() {
    held = false;
    preview = nextIndex = 0;
    if (paused) {
      gather = 0;
      draw();
    }
    notify();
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
    if (preview > 0) {
      preview = Math.max(0, preview - dt);
      if (!preview) notify();
    }
    gather = held || preview > 0 ? Math.min(1, gather + dt / .46) : Math.max(0, gather - dt / .92);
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
        gather = held || preview > 0 ? 1 : 0;
        progress = 1;
        interpolate();
        draw();
      }
      notify();
      update();
    },
    begin, release, reset,
    tap() {
      if (held) return;
      begin();
      release("tap");
    },
    rotation() { return { yaw: targetYaw, pitch: targetPitch }; },
    rotate(x: number, y: number) {
      if (!held && !preview) {
        begin();
        release("tap");
      }
      if (!held) preview = 1.55;
      targetYaw = x;
      targetPitch = y;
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
