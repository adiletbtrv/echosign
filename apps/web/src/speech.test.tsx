import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Locale } from "./contracts";
import { useSpeech } from "./speech";

class TestRecognition extends EventTarget {
  static latest: TestRecognition;
  lang = "";
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();

  constructor() {
    super();
    TestRecognition.latest = this;
  }

  emitResult(transcript: string) {
    this.dispatchEvent(Object.assign(new Event("result"), { results: [[{ transcript }]] }));
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("records and stops in Russian, then supplies a draft for confirmation", () => {
  vi.stubGlobal("SpeechRecognition", TestRecognition);
  const onText = vi.fn();
  const { result } = renderHook(() => useSpeech(true, "ru", onText));

  act(() => result.current.toggle());
  const recognition = TestRecognition.latest;
  expect(recognition.lang).toBe("ru-RU");
  expect(recognition.start).toHaveBeenCalledOnce();
  expect(result.current.recording).toBe(true);

  act(() => {
    recognition.dispatchEvent(new Event("start"));
  });
  expect(result.current.status).toContain("Говорите");
  act(() => result.current.toggle());
  expect(recognition.stop).toHaveBeenCalledOnce();
  expect(result.current.status).toContain("Обрабатываем");
  expect(onText).not.toHaveBeenCalled();

  act(() => {
    recognition.emitResult("  Талон готов.  ");
    recognition.dispatchEvent(new Event("end"));
  });
  expect(onText).toHaveBeenCalledExactlyOnceWith("Талон готов.");
  expect(result.current.recording).toBe(false);
  expect(result.current.status).toContain("Проверьте его перед отправкой");
});

it.each([
  ["not-allowed", "Доступ к микрофону запрещен"],
  ["no-speech", "Речь не распознана"],
])("allows retry or manual input after the browser reports %s", (error, feedback) => {
  vi.stubGlobal("SpeechRecognition", TestRecognition);
  const onText = vi.fn();
  const { result } = renderHook(() => useSpeech(true, "ky", onText));

  act(() => result.current.toggle());
  const recognition = TestRecognition.latest;
  expect(recognition.lang).toBe("ky-KG");
  act(() => {
    recognition.dispatchEvent(Object.assign(new Event("error"), { error }));
    recognition.dispatchEvent(new Event("end"));
  });

  expect(onText).not.toHaveBeenCalled();
  expect(result.current.recording).toBe(false);
  expect(result.current.status).toContain(feedback);
  expect(result.current.status).toContain("введите ответ вручную");
  act(() => result.current.toggle());
  expect(TestRecognition.latest).not.toBe(recognition);
  expect(TestRecognition.latest.start).toHaveBeenCalledOnce();
});

it("offers a retry when recording ends with a blank transcript", () => {
  vi.stubGlobal("SpeechRecognition", TestRecognition);
  const onText = vi.fn();
  const { result } = renderHook(() => useSpeech(true, "ru", onText));

  act(() => result.current.toggle());
  const recognition = TestRecognition.latest;
  act(() => {
    recognition.emitResult(" ");
    recognition.dispatchEvent(new Event("end"));
  });

  expect(onText).not.toHaveBeenCalled();
  expect(result.current.recording).toBe(false);
  expect(result.current.status).toContain("Речь не распознана");
});

it("discards recognition from the previous language after switching to Kyrgyz", () => {
  vi.stubGlobal("SpeechRecognition", TestRecognition);
  const onText = vi.fn();
  const { result, rerender } = renderHook(
    ({ locale }) => useSpeech(true, locale, onText),
    { initialProps: { locale: "ru" as Locale } },
  );
  act(() => result.current.toggle());
  const oldRecognition = TestRecognition.latest;
  rerender({ locale: "ky" });
  expect(oldRecognition.abort).toHaveBeenCalledOnce();
  act(() => oldRecognition.emitResult("Старый ответ"));
  expect(onText).not.toHaveBeenCalled();

  act(() => result.current.toggle());
  const recognition = TestRecognition.latest;
  expect(recognition.lang).toBe("ky-KG");
  act(() => {
    recognition.emitResult("Талон даяр.");
    recognition.dispatchEvent(new Event("end"));
  });
  expect(onText).toHaveBeenCalledExactlyOnceWith("Талон даяр.");
});
