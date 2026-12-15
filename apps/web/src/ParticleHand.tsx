import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { poses, runParticles } from "./particles/scene";

type Grip = {
  id: number;
  x: number;
  y: number;
  time: number;
  width: number;
  moved: boolean;
  yaw: number;
  pitch: number;
};

const limit = (angle: number, max: number) => Math.max(-max, Math.min(max, angle));

export function ParticleHand() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof runParticles> | null>(null);
  const grip = useRef<Grip | null>(null);
  const [ready, setReady] = useState(false);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !window.WebGL2RenderingContext || !window.IntersectionObserver ||
        !window.ResizeObserver || !window.matchMedia) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const controller = new AbortController();

    function stop() {
      controller.abort();
      scene.current?.dispose();
      scene.current = null;
      preference.removeEventListener("change", motionChanged);
      surface?.removeEventListener("webglcontextlost", fallback);
    }
    function fallback() {
      stop();
      grip.current = null;
      setReady(false);
    }
    function motionChanged() {
      scene.current?.pause(preference.matches);
    }
    async function start() {
      try {
        const response = await fetch("/motion/count.bin", { signal: controller.signal });
        if (!response.ok) throw new Error("Palm unavailable");
        const data = await response.arrayBuffer();
        if (!surface || controller.signal.aborted) return;
        scene.current = runParticles(surface, data, preference.matches, (step, frozen) => {
          setIndex(step);
          setPaused(frozen);
        });
        preference.addEventListener("change", motionChanged);
        surface.addEventListener("webglcontextlost", fallback);
        setPaused(preference.matches);
        setReady(true);
      } catch {
        if (!controller.signal.aborted) fallback();
      }
    }
    void start();
    return stop;
  }, []);

  function rotate(yaw: number, pitch: number) {
    scene.current?.rotate(limit(yaw, 1.1), limit(pitch, .68));
  }

  function press(event: PointerEvent<HTMLButtonElement>) {
    if (!scene.current || !event.isPrimary || event.button !== 0 || grip.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grip.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp,
      moved: false, width: event.currentTarget.clientWidth, ...scene.current.rotation(),
    };
    scene.current?.hold(true);
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const start = grip.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) > 5) start.moved = true;
    if (start.moved) rotate(start.yaw - 3 * dx / start.width, start.pitch - 3 * dy / start.width);
  }

  function release(event: PointerEvent<HTMLButtonElement>) {
    const start = grip.current;
    if (start?.id !== event.pointerId) return;
    grip.current = null;
    scene.current?.hold(false);
    if (event.type !== "pointerup" || start.moved) return;
    if (event.timeStamp - start.time >= 500) scene.current?.pause(!paused);
    else scene.current?.next();
  }

  function key(event: KeyboardEvent<HTMLButtonElement>) {
    if (!scene.current) return;
    const { yaw, pitch } = scene.current.rotation();
    switch (event.key) {
      case "ArrowLeft": rotate(yaw + .22, pitch); break;
      case "ArrowRight": rotate(yaw - .22, pitch); break;
      case "ArrowUp": rotate(yaw, pitch + .18); break;
      case "ArrowDown": rotate(yaw, pitch - .18); break;
      case "Escape": scene.current?.reset(); break;
      default:
        if (event.code !== "KeyP" || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        scene.current?.pause(!paused);
    }
    event.preventDefault();
  }

  return <figure className="particle-hand" aria-label="Счет на пальцах">
    <button type="button" className="hand-surface" disabled={!ready}
      aria-label={ready ? "Следующий жест" : "Ладонь из частиц"} aria-describedby="hand-keys"
      title={ready ? "Нажмите для смены жеста. Удерживайте для паузы или продолжения." : undefined}
      onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={release}
      onLostPointerCapture={release} onKeyDown={key}
      onClick={event => {
        // Keyboard and assistive clicks have no preceding pointer release.
        if (event.detail === 0 && !grip.current) scene.current?.next();
      }}>
      {!ready && <img src="/motion/poster.webp" alt="" width="960" height="960" />}
      <canvas ref={canvas} aria-hidden="true" />
    </button>
    {ready && <figcaption id="hand-keys">
      <span className="sr-only">{poses[index]}. </span>
      Стрелки - поворот. P - {paused ? "продолжить" : "пауза"}. Esc - сброс.
    </figcaption>}
  </figure>;
}
