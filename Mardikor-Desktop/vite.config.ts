import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    // Micromark's browser entity decoder uses document. Use its data-based
    // entry for Markdown workers and keep identical decoding in the workspace.
    alias: {
      "decode-named-character-reference": fileURLToPath(
        import.meta.resolve("decode-named-character-reference"),
      ),
    },
  },
  clearScreen: false,
  server: { host: "127.0.0.1", port: 5173 },
  build: {
    target: "es2022",
    rolldownOptions: {
      input: {
        workspace: "index.html",
        mediaViewer: "media-viewer.html",
        mermaid: "mermaid.html",
      },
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
