import { defineConfig } from "vite";
import path from "node:path";

const serverPort = Number(process.env.PAIRPILOT_PORT ?? 4317);

export default defineConfig({
  root: path.resolve(__dirname, "src/client"),
  build: {
    outDir: path.resolve(__dirname, "dist/client"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 1500,
  },
  server: {
    port: 5173,
    proxy: {
      "/ws": { target: `ws://localhost:${serverPort}`, ws: true },
      "/api": { target: `http://localhost:${serverPort}` },
    },
  },
});
