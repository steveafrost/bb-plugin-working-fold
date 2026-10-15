import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { startFold } from "./fold";
import "./app.css";

export default definePluginApp((app) => {
  app.contentScripts.register({
    id: "working-fold",
    mount({ signal }) {
      return startFold(signal);
    },
  });
});
