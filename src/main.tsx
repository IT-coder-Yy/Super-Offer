import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import "./paper.css";
import "./agenda.css";
import "./workspaces.css";

createRoot(document.getElementById("root")!).render(<App />);
