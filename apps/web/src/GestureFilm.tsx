import { useEffect, useRef, useState } from "react";

const captions = [
  { ru: "Два", ky: "Эки" },
  { ru: "Три", ky: "Үч" },
  { ru: "Пять", ky: "Беш" },
];

function captionAt(seconds: number) {
  if (seconds < 2.2 || seconds >= 7.95) return captions[0];
  return seconds < 5.05 ? captions[1] : captions[2];
}

export function GestureFilm() {
  const film = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [caption, setCaption] = useState(captions[0]);
  const [failed, setFailed] = useState(false);
  const paused = useRef<boolean | null>(null);

  useEffect(() => {
    const video = film.current;
    if (!video || failed || !window.matchMedia || !window.IntersectionObserver) return;

    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = false;

    function update() {
      if (!video) return;
      if ((paused.current ?? reduced.matches) || document.hidden || !visible) video.pause();
      else void video.play().catch(() => setPlaying(false));
    }
    function changePreference() {
      if (reduced.matches && paused.current === false) paused.current = null;
      update();
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      update();
    });
    observer.observe(video);
    reduced.addEventListener("change", changePreference);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      reduced.removeEventListener("change", changePreference);
      document.removeEventListener("visibilitychange", update);
      video.pause();
    };
  }, [failed]);

  function toggle() {
    const video = film.current;
    if (!video) return;
    paused.current = !video.paused;
    if (paused.current) video.pause();
    else void video.play().catch(() => setPlaying(false));
  }

  const words = failed ? captions[0] : caption;
  return <figure className="gesture-film" aria-label="Анимация счета на пальцах">
    {failed ? <img src="/motion/poster.webp" alt="" width="960" height="960" /> :
      <video ref={film} muted playsInline loop preload="none" poster="/motion/poster.webp"
      src="/motion/hand.mp4" width="960" height="960" aria-hidden="true"
      onPlaying={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onTimeUpdate={event => setCaption(captionAt(event.currentTarget.currentTime))}
      onError={() => setFailed(true)} />}
    <figcaption>
      {!failed && <button type="button" onClick={toggle} className="motion-toggle"
        aria-label={playing ? "Приостановить анимацию" : "Воспроизвести анимацию"}>
        <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path d={playing ? "M5 3h3v14H5zm7 0h3v14h-3z" : "M5 2.5 17 10 5 17.5Z"}/>
        </svg>
      </button>}
      <span className="film-label">Пример жеста</span>
      <span className="film-words" key={words.ru}>{words.ru} <span lang="ky">{words.ky}</span></span>
    </figcaption>
  </figure>;
}
