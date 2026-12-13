export const repositoryUrl = "https://github.com/MaidTendouAris/Mardikor";
export const releasePage = repositoryUrl + "/releases/latest";
export type UpdatePhase =
  | "idle"
  | "checking"
  | "current"
  | "available"
  | "downloading"
  | "cancelling"
  | "downloaded"
  | "preparing"
  | "error";
export interface AutomaticUpdateCheck {
  at: number;
  phase: Extract<UpdatePhase, "available" | "current" | "downloaded" | "idle" | "error">;
  message: string;
}
export interface UpdateProgress {
  transferred: number;
  total?: number;
  bytesPerSecond?: number;
  percent?: number;
}
export interface UpdateStatus {
  phase: UpdatePhase;
  currentVersion: string;
  latestVersion?: string;
  lastChecked: number;
  targetBytes?: number;
  progress?: UpdateProgress;
  automaticCheck?: AutomaticUpdateCheck;
  message: string;
  releaseNotes: string;
  releaseUrl: string;
  canInstall: boolean;
}
export type UpdateAction = "status" | "check" | "download" | "cancel-download" | "install";
