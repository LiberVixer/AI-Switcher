import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initializeLanguage, useLanguage } from "./i18n";
import { WebAuthGate } from "./components/WebAuthGate";
import { useClockFormat } from "./lib/clockFormat";
import { releaseTitle } from "./lib/buildInfo";
import "./App.css";

function LocalizedRoot() {
  useLanguage();
  useClockFormat();
  return <WebAuthGate><App /></WebAuthGate>;
}

document.title = releaseTitle;

void initializeLanguage().then(() => {
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <LocalizedRoot />
    </React.StrictMode>
  );
});
