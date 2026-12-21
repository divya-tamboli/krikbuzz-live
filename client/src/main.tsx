import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
      console.error("Offline match centre could not be installed:", error);
    });
  });
} else if ("serviceWorker" in navigator) {
  void navigator.serviceWorker.getRegistrations().then(async (registrations) => {
    if (registrations.length === 0) return;
    await Promise.all(registrations.map((registration) => registration.unregister()));
    if (navigator.serviceWorker.controller && !sessionStorage.getItem("krikbuzz:dev-sw-removed")) {
      sessionStorage.setItem("krikbuzz:dev-sw-removed", "true");
      window.location.reload();
    }
  }).catch((error: unknown) => {
    console.error("Could not remove the offline worker from development mode:", error);
  });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
