import { compileMdxModule } from "./mdx-compile";
import { setAppLocale } from "../../shared/i18n";
self.onmessage = ({ data }) => {
  setAppLocale(data.locale);
  try {
    self.postMessage({ result: compileMdxModule(data.entry, data.name, data.source, data.packaged) });
  } catch (e) {
    self.postMessage({ error: data.name + " · " + String(e) });
  }
};
