/// <reference types="vite/client" />
declare module "monaco-editor/languages/definitions/markdown/markdown.js" {
  import type { languages } from "monaco-editor/editor";
  export const language: languages.IMonarchLanguage;
  export const conf: languages.LanguageConfiguration;
}
declare module "monaco-editor/languages/definitions/ini/ini.js" {
  import type { languages } from "monaco-editor/editor";
  export const language: languages.IMonarchLanguage;
}
