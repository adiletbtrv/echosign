import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { GestureFilm } from "./GestureFilm";

afterEach(cleanup);

it("matches both captions to the video after a seek and at the loop boundary", () => {
  const { container } = render(<GestureFilm />);
  const video = container.querySelector("video")!;
  const figure = screen.getByRole("figure");

  for (const [time, caption] of [[0, "Два Эки"], [3, "Три Үч"], [6, "Пять Беш"], [8.9, "Два Эки"]] as const) {
    fireEvent.timeUpdate(video, { target: { currentTime: time } });
    expect(figure).toHaveTextContent(caption);
  }
});

it("keeps the first gesture and its caption if playback fails", () => {
  const { container } = render(<GestureFilm />);
  const video = container.querySelector("video")!;
  fireEvent.timeUpdate(video, { target: { currentTime: 6 } });
  fireEvent.error(video);
  expect(screen.getByRole("figure")).toHaveTextContent("Два Эки");
  expect(container.querySelector("img")).toHaveAttribute("src", "/motion/poster.webp");
  expect(screen.queryByRole("button")).toBeNull();
});
