import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// Allow asynchronous screen updates to finish on busy CI workers.
configure({ asyncUtilTimeout: 5000 });
Object.defineProperty(navigator, "languages", { configurable: true, value: ["ru"] });
afterEach(cleanup);
