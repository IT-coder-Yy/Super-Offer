import { createRoot } from "react-dom/client";
import { App } from "./App";
import { StartupIntro } from "./StartupIntro";
import "./styles.css";
import "./paper.css";
import "./agenda.css";
import "./workspaces.css";

createRoot(document.getElementById("root")!).render(
  <StartupIntro>
    <App />
  </StartupIntro>,
);
