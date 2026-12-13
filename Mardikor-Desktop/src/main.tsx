import React from "react";
import { createRoot } from "react-dom/client";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { t, resolveAppLocale, setAppLocale } from "../shared/i18n";
import type { WindowStartup } from "../shared/desktop";
import "katex/dist/katex.min.css";
import "./styles/base.css";

class ErrorBoundary extends React.Component<
  React.PropsWithChildren,
  { error: string }
> {
  state = { error: "" };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message };
  }
  render() {
    return this.state.error ? (
      <div className="startup-error">
        <h1>{t("工作区加载失败")}</h1>
        <p>{this.state.error}</p>
        <button onClick={() => location.reload()}>{t("重新加载")}</button>
      </div>
    ) : (
      this.props.children
    );
  }
}
const fallback: WindowStartup = {
  locale: resolveAppLocale("system", navigator.language),
  hasDocument: false,
  prewarming: false,
  windowsPrelaunch: false,
  windowsLoginStart: false,
};
const startup = await window.mardikor?.startup().catch(() => fallback) ?? fallback;
const { locale, hasDocument, prewarming, windowsPrelaunch, windowsLoginStart } = startup;
setAppLocale(locale);
document.documentElement.lang = locale;

const appModule = import("./App");
if (prewarming) {
  void Promise.all([
    import("./views/Workspace"),
    import("./components/RichEditor"),
    import("./components/SourceEditor"),
  ]).then(() => window.mardikor?.prewarmReady()).catch(() => {});
} else if (hasDocument) void import("./views/Workspace").catch(() => {});
const { default: App } = await appModule;
createRoot(document.getElementById("app")!).render(
  <ErrorBoundary>
    <DndProvider backend={HTML5Backend}>
      <App windowsPrelaunch={windowsPrelaunch} windowsLoginStart={windowsLoginStart} />
    </DndProvider>
  </ErrorBoundary>,
);
