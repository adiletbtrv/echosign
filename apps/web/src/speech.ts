import { useEffect, useRef, useState } from "react";
import type { Locale } from "./contracts";

interface Recognition extends EventTarget {
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
}

type RecognitionWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

const microphoneText = {
  off: "Микрофон выключен.",
  starting: "Запрашиваем доступ к микрофону...",
  listening: "Микрофон включен. Говорите.",
  stopping: "Обрабатываем речь...",
  recognized: "Текст распознан. Проверьте его перед отправкой.",
  silent: "Речь не распознана. Повторите попытку или введите ответ вручную.",
  permissionDenied: "Доступ к микрофону запрещен. Разрешите доступ в браузере или введите ответ вручную.",
  unavailable: "Распознавание недоступно. Введите ответ вручную.",
  failed: "Не удалось включить микрофон. Введите ответ вручную.",
};

type MicrophoneState = keyof typeof microphoneText;

export function useSpeech(enabled: boolean, locale: Locale, onText: (text: string) => void) {
  const browser = window as RecognitionWindow;
  const Constructor = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  const current = useRef<Recognition | null>(null);
  const [feedback, setFeedback] = useState<{ locale: Locale; state: MicrophoneState } | null>(null);

  useEffect(() => () => {
    const recognition = current.current;
    current.current = null;
    recognition?.abort();
  }, [enabled, locale]);

  const recording = enabled && feedback?.locale === locale && current.current !== null;
  const state = enabled && feedback?.locale === locale ? feedback.state : "off";
  const activeFeedback = state === "starting" || state === "listening" || state === "stopping";

  function report(state: MicrophoneState) {
    setFeedback({ locale, state });
  }

  function toggle() {
    if (!Constructor || !enabled) return;
    if (current.current) {
      if (state !== "stopping") {
        report("stopping");
        current.current.stop();
      }
      return;
    }
    const recognition = new Constructor();
    recognition.lang = locale === "ky" ? "ky-KG" : "ru-RU";
    current.current = recognition;
    report("starting");
    recognition.addEventListener("start", () => {
      if (current.current === recognition) report("listening");
    });
    let recognized = false;
    recognition.addEventListener("result", (event) => {
      if (current.current !== recognition) return;
      const { results } = event as Event & { results: ArrayLike<ArrayLike<{ transcript: string }>> };
      const transcript = results[0]?.[0]?.transcript.trim();
      if (transcript) {
        recognized = true;
        onText(Array.from(transcript).slice(0, 1000).join(""));
      }
    });
    recognition.addEventListener("error", (event) => {
      if (current.current !== recognition) return;
      current.current = null;
      const { error } = event as Event & { error?: string };
      if (error === "no-speech") {
        report("silent");
        return;
      }
      if (error === "not-allowed") {
        report("permissionDenied");
        return;
      }
      report("unavailable");
    });
    recognition.addEventListener("end", () => {
      if (current.current !== recognition) return;
      current.current = null;
      report(recognized ? "recognized" : "silent");
    });
    try {
      recognition.start();
    } catch {
      current.current = null;
      report("failed");
    }
  }

  return {
    toggle,
    recording,
    status: Constructor ? microphoneText[activeFeedback && !recording ? "off" : state]
      : "Голосовой ввод недоступен в этом браузере. Используйте поле ответа.",
    supported: Boolean(Constructor),
  };
}
