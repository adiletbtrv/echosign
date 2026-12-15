import { createRenderer } from "./renderer";

export function runParticles(canvas: HTMLCanvasElement, data: ArrayBuffer, reduced: boolean) {
  const renderer = createRenderer(canvas, data);
  let visible = false;
  let paused = reduced;
  let assembled = true;
  let showcase = !reduced;
  let yaw = 0, pitch = 0;
  let targetYaw = 0, targetPitch = 0;
  let time = 0, amount = 1;
  let frame = 0, last = 0;
  let slowFrames = 0, samples = 0;

  function draw() {
    renderer.draw(time, amount, yaw + .11 * Math.sin(time * .72), pitch + .04 * Math.cos(time));
  }

  function tick(now: number) {
    const interval = last ? now - last : 0;
    last = now;
    // Reduce the pixel and point budgets only after sustained slow frames.
    if (interval > 19) slowFrames++;
    if (++samples === 60) {
      if (slowFrames > 15) renderer.lowerLoad();
      samples = slowFrames = 0;
    }
    const dt = Math.min(.05, interval / 1000);
    time += dt;
    if (showcase) assembled = time % 13 < 2.6;
    amount = assembled ? Math.min(1, amount + dt / .43) : Math.max(0, amount - dt / .94);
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
      update();
    },
    pose(active: boolean, x: number, y: number) {
      showcase = false;
      assembled = active;
      targetYaw = x;
      targetPitch = y;
      if (paused) {
        amount = active ? 1 : 0;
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
