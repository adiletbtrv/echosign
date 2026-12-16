import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { prepareSurface } from "./particles/surface";
import { loadGeometry } from "./particles/geometry";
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
  const geometry = useRef<ArrayBuffer | null>(null);
  const [software, setSoftware] = useState(false);
  const [ready, setReady] = useState(false);
  const [index, setIndex] = useState(-1);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const surface = canvas.current;
    if (!surface || !window.IntersectionObserver ||
        !window.ResizeObserver || !window.matchMedia) return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const playPreview = new URLSearchParams(window.location.search).get("motion") === "full" ||
      (import.meta.env.DEV && import.meta.env.VITE_PREVIEW_MOTION === "on");
    const reduced = () => preference.matches && !playPreview;
    const controller = new AbortController();

    function cancelGrip() {
      if (!grip.current) return;
      grip.current = null;
      scene.current?.release("cancel");
    }
    function stop() {
      window.removeEventListener("blur", cancelGrip);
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
      setIndex(-1);
      // A canvas with a WebGL context cannot be reused for 2D rendering.
      if (geometry.current && !software) setSoftware(true);
    }
    function motionChanged() {
      scene.current?.setReduced(reduced());
    }
    async function start() {
      try {
        if (!geometry.current) {
          const data = await loadGeometry(controller.signal);
          if (controller.signal.aborted) return;
          geometry.current = data;
        }
        if (!surface || controller.signal.aborted) return;
        const renderer = await prepareSurface(surface, geometry.current, software, controller.signal, fallback,
          () => setReady(true));
        if (controller.signal.aborted) {
          renderer.dispose();
          return;
        }
        scene.current = runParticles(surface, renderer, reduced(), (step, frozen) => {
          setIndex(step);
          setPaused(frozen);
        });
        window.addEventListener("blur", cancelGrip);
        preference.addEventListener("change", motionChanged);
        surface.addEventListener("webglcontextlost", fallback);
        setPaused(false);
      } catch {
        if (!controller.signal.aborted) fallback();
      }
    }
    void start();
    return stop;
  }, [software]);

  function rotate(yaw: number, pitch: number) {
    scene.current?.rotate(limit(yaw, 1.1), limit(pitch, .68));
  }

  function press(event: PointerEvent<HTMLButtonElement>) {
    if (!scene.current || !event.isPrimary || event.button !== 0 || grip.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    scene.current.begin();
    grip.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, time: event.timeStamp,
      moved: false, width: event.currentTarget.clientWidth, ...scene.current.rotation(),
    };
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const start = grip.current;
    if (!start || start.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) > 5) start.moved = true;
    if (start.moved) rotate(start.yaw - 3 * dx / start.width, start.pitch + 3 * dy / start.width);
  }

  function release(event: PointerEvent<HTMLButtonElement>) {
    const start = grip.current;
    if (start?.id !== event.pointerId) return;
    grip.current = null;
    const tap = !start.moved && event.timeStamp - start.time < 450;
    scene.current?.release(event.type !== "pointerup" ? "cancel" : tap ? "tap" : "hold");
  }

  function key(event: KeyboardEvent<HTMLButtonElement>) {
    if (!scene.current) return;
    const { yaw, pitch } = scene.current.rotation();
    switch (event.key) {
      case "ArrowLeft": rotate(yaw + .22, pitch); break;
      case "ArrowRight": rotate(yaw - .22, pitch); break;
      case "ArrowUp": rotate(yaw, pitch - .18); break;
      case "ArrowDown": rotate(yaw, pitch + .18); break;
      case "Escape":
        grip.current = null;
        scene.current.reset();
        break;
      default:
        if (event.code !== "KeyP" || event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
        scene.current?.pause(!paused);
    }
    event.preventDefault();
  }

  return <figure className="particle-hand" aria-label="Жесты из частиц">
    <button type="button" className="hand-surface" disabled={!ready}
      aria-label={ready ? "Собрать частицы" : "Поток частиц"} aria-describedby="hand-keys"
      onPointerDown={press} onPointerMove={move} onPointerUp={release} onPointerCancel={release}
      onLostPointerCapture={release} onKeyDown={key}
      onClick={event => {
        // Keyboard and assistive clicks have no preceding pointer release.
        if (event.detail === 0 && !grip.current) scene.current?.tap();
      }}>
      {!ready && <picture>
        <source media="(max-width: 760px)" srcSet="/motion/mobile-flight.webp" />
        <img src="/motion/flight.webp" alt="" width="814" height="846" />
      </picture>}
      <canvas key={software ? "2d" : "webgl"} ref={canvas} aria-hidden="true" />
    </button>
    {ready && <figcaption id="hand-keys">
      <span className="sr-only">{poses[index] ?? "Свободный полет"}. Удерживайте для сборки, тяните для поворота. </span>
      Стрелки - поворот. P - {paused ? "продолжить" : "пауза"}. Esc - сброс.
    </figcaption>}
  </figure>;
}
