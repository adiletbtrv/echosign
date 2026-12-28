import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "./App";

afterEach(() => {
  localStorage.removeItem("echosign.ui-locale");
  window.history.replaceState(null, "", "/");
  document.documentElement.lang = "ru";
});

test("changes the site and sign-in language without resetting the form", () => {
  window.history.replaceState(null, "", "/?lang=en#login");
  render(<App />);
  expect(screen.getByRole("heading", { name: "Sign in to EchoSign" })).toBeVisible();
  const email = screen.getByLabelText("Work email");
  fireEvent.change(email, { target: { value: "visitor@example.test" } });
  fireEvent.change(screen.getByLabelText("Interface language"), { target: { value: "ky" } });
  expect(screen.getByRole("heading", { name: "EchoSign'ге кирүү" })).toBeVisible();
  expect(screen.getByLabelText("Жумуш электрондук почтасы")).toHaveValue("visitor@example.test");
  expect(document.documentElement.lang).toBe("ky");
  expect(localStorage.getItem("echosign.ui-locale")).toBe("ky");
  expect(window.location.hash).toBe("#login");
});

test("restores a saved language on the landing page", () => {
  localStorage.setItem("echosign.ui-locale", "en");
  render(<App />);
  expect(screen.getByRole("heading", { name: "Sample conversation" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Try recorded examples" })).toHaveAttribute(
    "href", "https://echosign-gesture-check.vercel.app/?lang=en");
});
