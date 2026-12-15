import { defineConfig } from "vite";
import path from "node:path";

const serverPort = Number(process.env.PAIRPILOT_PORT ?? 4317);

export default defineConfig({
  root: path.resolve(__dirname, "src/client"),
  // `npm run dev`: the page carries the server's local token (the built page gets it from the server).
  plugins: [
    {
      name: "pairpilot-token",
      apply: "serve",
      transformIndexHtml: (html) => (process.env.PAIRPILOT_TOKEN ? html.replace("</head>", `<meta name="pairpilot-token" content="${process.env.PAIRPILOT_TOKEN}"></head>`) : html),
    },
  ],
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
