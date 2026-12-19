import type { createRenderer } from "./renderer";

export const poses = ["Ладонь", "Один", "Два", "Три", "Четыре", "Пять", "Логотип EchoSign"] as const;
const logoIndex = poses.length - 1;
const tapSeconds = .48;
const gatherSeconds = .45;
const scatterSeconds = .25;
const releaseSeconds = .34;
const responseSeconds = .045;

export function runParticles(canvas: HTMLCanvasElement, renderer: ReturnType<typeof createRenderer>,
  onChange: (index: number, paused: boolean) => void) {
  let visible = false, paused = false;
  let index = 0, nextIndex = 0;
  let gather = 0, speed = 0, held = false, preview = 0;
  let yaw = 0, pitch = 0;
  let targetYaw = 0, targetPitch = 0;
  let offsetX = 0, offsetY = 0, targetX = 0, targetY = 0;
  function center() {
    targetX = targetY = 0;
    if (paused) offsetX = offsetY = 0;
  }
  let time = 0;
  let frame = 0, last = 0;
  let slowFrames = 0, samples = 0;
  // Middle, ring, little finger and thumb. The index finger stays extended.
  const bends = new Float32Array(4);
  let mark = 0, scattering = false;

  function draw() {
    const drift = 1 - mark;
    renderer.draw(time, bends, mark, gather, yaw + drift * .11 * Math.sin(time * .72),
      pitch + drift * .04 * Math.cos(time), offsetX, offsetY);
  }

  // Switch targets only in free flight. No finger or logo is ever warped
  // directly into its successor, even when presses arrive mid-transition.
  function setTarget() {
    for (let i = 0; i < bends.length; i++) bends[i] = index > 0 && index <= i + 1 ? 1 : 0;
    mark = index === logoIndex ? 1 : 0;
    scattering = false;
  }

  function notify() {
    onChange(held || preview > 0 ? index : -1, paused);
  }

  function begin() {
    center();
    held = true;
    preview = 0;
    index = nextIndex;
    scattering = gather > 0 && !paused;
    if (!scattering) setTarget();
    targetYaw = targetPitch = 0;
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
    center();
    if (kind !== "cancel") nextIndex = (index + 1) % poses.length;
    preview = kind === "tap" ? tapSeconds : 0;
    if (paused && !preview) {
      gather = 0;
      draw();
    }
    notify();
  }

  function reset() {
    center();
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
    if (++samples === 30) {
      if (slowFrames >= 6) renderer.lowerLoad();
      samples = slowFrames = 0;
    }
    const dt = Math.min(.05, interval / 1000);
    time += dt * .74;
    // A tap promises time in the completed pose, even after an interrupted transition.
    if (preview > 0 && gather === 1 && !scattering) {
      preview = Math.max(0, preview - dt);
      if (!preview) notify();
    }
    // Integrate exponential velocity easing so a new press brakes before reversing.
    const target = scattering ? -1 / scatterSeconds
      : held || preview > 0 ? 1 / gatherSeconds : -1 / releaseSeconds;
    const change = (target - speed) * (1 - Math.exp(-dt / responseSeconds));
    gather = Math.max(0, Math.min(1, gather + target * dt - change * responseSeconds));
    speed = gather === 0 || gather === 1 ? 0 : speed + change;
    if (scattering && gather === 0) setTarget();
    const follow = 1 - Math.exp((held ? -22 : -11) * dt);
    const track = 1 - Math.exp((held ? -38 : -15) * dt);
    offsetX += (targetX - offsetX) * track;
    offsetY += (targetY - offsetY) * track;
    yaw += (targetYaw - yaw) * follow;
    pitch += (targetPitch - pitch) * follow;
    draw();
    frame = requestAnimationFrame(tick);
  }

  function update() {
    cancelAnimationFrame(frame);
    last = samples = slowFrames = 0;
    if (!document.hidden && visible && !paused) frame = requestAnimationFrame(tick);
  }
  let width = -1, height = -1;
  function resize() {
    if (canvas.clientWidth === width && canvas.clientHeight === height) return;
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    renderer.resize(width, height);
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
        speed = 0;
        gather = held || preview > 0 ? 1 : 0;
        setTarget();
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
    drag(yawAngle: number, pitchAngle: number, x: number, y: number) {
      if (!held) return;
      // Convert screen deltas to clip space, easing into the edges of the scene.
      targetX = .4 * Math.tanh(5 * x);
      targetY = -.3 * Math.tanh(2 * y / .3);
      if (paused) {
        offsetX = targetX;
        offsetY = targetY;
      }
      this.rotate(yawAngle, pitchAngle);
    },
    rotate(x: number, y: number) {
      if (!held && !preview) {
        begin();
        release("tap");
      }
      if (!held) preview = tapSeconds;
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
