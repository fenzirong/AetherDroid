import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("未找到 #root 挂载节点，无法启动 AetherDroid。");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
