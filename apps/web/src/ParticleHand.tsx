import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { runParticles } from "./particles/scene";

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
  const angles = useRef({ yaw: 0, pitch: 0 });
  const [ready, setReady] = useState(false);
  const [pinned, setPinned] = useState(false);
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
      if (preference.matches) {
        scene.current?.pause(true);
        scene.current?.pose(true, 0, 0);
        setPaused(true);
      }
    }
    async function start() {
      try {
        const response = await fetch("/motion/palm.bin", { signal: controller.signal });
        if (!response.ok) throw new Error("Palm unavailable");
        const data = await response.arrayBuffer();
        if (!surface || controller.signal.aborted) return;
        scene.current = runParticles(surface, data, preference.matches);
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

  function pose(active: boolean, yaw = 0, pitch = 0) {
    angles.current = { yaw: limit(yaw, 1.1), pitch: limit(pitch, .68) };
    scene.current?.pose(active, angles.current.yaw, angles.current.pitch);
  }

  function press(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || grip.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    grip.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp,
      moved: false, width: event.currentTarget.clientWidth, ...angles.current,
    };
    pose(true, angles.current.yaw, angles.current.pitch);
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const start = grip.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) > 5) start.moved = true;
    if (start.moved) pose(true, start.yaw - 3 * dx / start.width, start.pitch - 3 * dy / start.width);
  }

  function release(event: PointerEvent<HTMLButtonElement>) {
    const start = grip.current;
    if (start?.id !== event.pointerId) return;
    grip.current = null;
    const tap = event.type === "pointerup" && !start.moved && event.timeStamp - start.time < 360;
    const keep = tap ? !pinned : pinned;
    setPinned(keep);
    if (!keep) pose(false);
  }

  function key(event: KeyboardEvent<HTMLButtonElement>) {
    const { yaw, pitch } = angles.current;
    switch (event.key) {
      case "ArrowLeft": pose(true, yaw + .22, pitch); break;
      case "ArrowRight": pose(true, yaw - .22, pitch); break;
      case "ArrowUp": pose(true, yaw, pitch + .18); break;
      case "ArrowDown": pose(true, yaw, pitch - .18); break;
      case "Escape": pose(false); setPinned(false); return;
      default: return;
    }
    event.preventDefault();
    setPinned(true);
  }

  return <figure className="particle-hand" aria-label="Ладонь из частиц">
    <button type="button" className="hand-surface" disabled={!ready} aria-pressed={pinned}
      aria-label="Зафиксировать ладонь" aria-describedby="hand-hint hand-keys"
      onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={release}
      onLostPointerCapture={release} onKeyDown={key}
      onClick={event => {
        if (event.detail === 0 && !grip.current) {
          pose(!pinned);
          setPinned(!pinned);
        }
      }}>
      {!ready && <img src="/motion/poster.webp" alt="" width="960" height="960" />}
      <canvas ref={canvas} aria-hidden="true" />
    </button>
    <figcaption>
      {ready && <button type="button" className="motion-toggle"
        onClick={() => { scene.current?.pause(!paused); setPaused(!paused); }}
        aria-label={paused ? "Воспроизвести анимацию" : "Приостановить анимацию"}>
        <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path d={paused ? "M5 2.5 17 10 5 17.5Z" : "M5 3h3v14H5zm7 0h3v14h-3z"}/>
        </svg>
      </button>}
      <span id="hand-hint">{!ready ? "Пять / Беш" : pinned ? "Пять / Беш" : "Нажмите или потяните"}</span>
      <span id="hand-keys" className="sr-only">Стрелки поворачивают ладонь. Escape рассеивает частицы.</span>
    </figcaption>
  </figure>;
}
