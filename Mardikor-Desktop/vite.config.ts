import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [react()],
  clearScreen: false,
  server: { host: "127.0.0.1", port: 5173 },
  build: {
    target: "es2022",
    rolldownOptions: {
      input: { workspace: "index.html", mediaViewer: "media-viewer.html" },
      output: {
        codeSplitting: {
          groups: [
            // The editor follows the workspace's lazy import boundary.
            {
              name: "react",
              test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
              priority: 20,
            },
            {
              name: "markdown",
              test: /node_modules[\\/](?:markdown-it|markdown-it-container|linkify-it|mdurl|uc\.micro|entities|punycode)/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
});
