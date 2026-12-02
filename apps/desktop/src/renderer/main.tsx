import { watchWindowStill } from "@sondine/ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app";
import { installLanguage } from "./i18n/locale";
import "./styles.css";

installLanguage(window.sondine);
// The accents and demos stop while the window is hidden or behind (ADR 057).
watchWindowStill();

const root = document.getElementById("root");
if (root === null) throw new Error("index.html has no #root");
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
