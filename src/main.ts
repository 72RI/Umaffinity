import "./app.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { enforceExtendGuard } from "./lib/appMode";

if (enforceExtendGuard()) {
  const target = document.getElementById("app");
  if (!target) {
    throw new Error("Root #app element not found.");
  }

  mount(App, { target });
}
