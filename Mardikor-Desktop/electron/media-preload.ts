import { contextBridge, ipcRenderer } from "electron";
import type { MediaViewerApi } from "../shared/media-viewer";
import type { PlaybackSnapshot } from "../shared/playback";

const api: MediaViewerApi = {
  info: () => ipcRenderer.invoke("media:info"),
  ready: () => ipcRenderer.invoke("media:ready"),
  present: () => ipcRenderer.invoke("media:present"),
  window: (action) => ipcRenderer.invoke("media:window", action),
  progress: (fraction, playing) => ipcRenderer.invoke("media:progress", fraction, playing),
  onTransfer: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: PlaybackSnapshot) => callback(state);
    ipcRenderer.on("media:transfer", listener);
    return () => { ipcRenderer.removeListener("media:transfer", listener); };
  },
  onMaximized: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, maximized: boolean) =>
      callback(maximized);
    ipcRenderer.on("media:maximized", listener);
    return () => {
      ipcRenderer.removeListener("media:maximized", listener);
    };
  },
  save: () => ipcRenderer.invoke("media:save"),
  copyImage: (png) => ipcRenderer.invoke("media:copy-image", png),
  copyStatistics: (text) => ipcRenderer.invoke("media:copy-statistics", text),
  videoFrame: (action, frame) => ipcRenderer.invoke("media:video-frame", action, frame),
  tracks: () => ipcRenderer.invoke("media:tracks"),
  subtitle: (index) => ipcRenderer.invoke("media:subtitle", index),
  audioTrack: (index, current) => ipcRenderer.invoke("media:audio-track", index, current),
};
contextBridge.exposeInMainWorld("mardikorMedia", api);
