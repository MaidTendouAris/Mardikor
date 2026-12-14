export type ToolRequest =
  | { action: "info" | "monitor" | "stop" }
  | { action: "start"; script: string; port: number; manifest: string };
export interface ToolInfo {
  manifest: string;
  scripts: { name: string; command: string }[];
  plugins: string[];
  root: string;
}
export interface ToolStatus {
  info?: ToolInfo;
  logs: string[];
  server?: number;
  building?: number;
  memory: number;
  cpu: number;
  address?: string;
  audit: string;
}
export type WebMode = "embedded" | "detached";
export interface WebBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}
export type WebRequest =
  | {
      action: "preview";
      entry: string;
      buffers: [string, string][];
      ticket: string;
      manifest?: string;
      mode?: WebMode;
      bounds?: WebBounds;
    }
  | { action: "stop"; ticket?: string }
  | { action: "print"; entry: string; output: string }
  | { action: "metrics" }
  | { action: "focus" }
  | { action: "mode"; mode: WebMode; bounds?: WebBounds }
  | { action: "bounds"; bounds: WebBounds }
  | { action: "clear" };
export interface WebResult {
  message?: string;
  memory?: number;
  elapsed?: number;
  storage?: number;
  modules?: number;
  cpu?: number;
  mode?: WebMode;
}
