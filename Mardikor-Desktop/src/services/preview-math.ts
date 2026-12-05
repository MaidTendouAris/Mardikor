import { useEffect, useState } from "react";
import { enablePreviewMath } from "./preview";

let load: Promise<boolean> | undefined;

export function loadPreviewMath() {
  return load ??= Promise.all([import("@vscode/markdown-it-katex"), import("../../shared/katex")])
    .then(([module, katex]) => {
      enablePreviewMath(module.default, katex.default);
      return true;
    })
    .catch(() => false);
}

export function usePreviewMath(required: boolean) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!required) return;
    let live = true;
    void loadPreviewMath().then((result) => {
      if (live) setReady(result);
    });
    return () => {
      live = false;
    };
  }, [required]);
  return ready;
}
