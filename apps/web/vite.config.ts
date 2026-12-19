import { defineConfig } from "vitest/config";
import { loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "ECHOSIGN_");
  const proxy = {
    "/v1": {
      target: env.ECHOSIGN_API_ORIGIN || "http://127.0.0.1:3000",
      ws: true,
    },
  };
  return {
    // Navigation uses fragments. Missing files must return 404, not the app shell.
    appType: "mpa",
    plugins: [react(), ...(mode === "test" ? [] : [tailwind()])],
    cacheDir: env.ECHOSIGN_VITE_CACHE_DIR || undefined,
    server: { proxy },
    preview: { proxy },
    test: {
      environment: "jsdom",
      pool: "threads",
      testTimeout: 15000,
      setupFiles: ["./src/test-setup.ts"],
    },
  };
});
