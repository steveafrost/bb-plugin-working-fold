import { definePluginApp, useSettings } from "@get-bb/plugin-sdk/app";
import { useEffect } from "react";
import { applyFoldSettings, startFold } from "./fold";
import "./app.css";

function FoldSettingsBridge() {
  const { values, isLoading } = useSettings();
  useEffect(() => {
    applyFoldSettings(isLoading, values);
  }, [values, isLoading]);
  return null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "working-fold-settings",
    component: FoldSettingsBridge,
  });
  app.contentScripts.register({
    id: "working-fold",
    mount({ signal }) {
      return startFold(signal);
    },
  });
});
