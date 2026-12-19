import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./welcome.css";

createRoot(document.getElementById("root")!).render(<App />);

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch(() => {
    // Private browsing may disable service workers. The online console still works.
  });
}
