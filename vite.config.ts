import { defineConfig, type Plugin } from "vite";
import fs from "node:fs";
import path from "node:path";

/** Excalidraw's fonts, served by Kaksin itself (never a CDN): /excalidraw-assets/fonts/… */
const EXCALIDRAW_FONTS = path.resolve(__dirname, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
function excalidrawAssets(): Plugin {
  return {
    name: "kaksin-excalidraw-assets",
    configureServer(server) {
      server.middlewares.use("/excalidraw-assets/fonts", (req, res, next) => {
        const file = path.join(EXCALIDRAW_FONTS, decodeURIComponent((req.url ?? "").split("?")[0]!));
        if (!file.startsWith(EXCALIDRAW_FONTS) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return next();
        res.setHeader("content-type", file.endsWith(".woff2") ? "font/woff2" : "application/octet-stream");
        fs.createReadStream(file).pipe(res);
      });
    },
    writeBundle(options) {
      const out = options.dir ?? path.resolve(__dirname, "dist/client");
      fs.cpSync(EXCALIDRAW_FONTS, path.join(out, "excalidraw-assets/fonts"), { recursive: true });
    },
  };
}

const serverPort = Number(process.env.KAKSIN_PORT ?? 4317);

export default defineConfig({
  root: path.resolve(__dirname, "src/client"),
  // `npm run dev`: the page carries the server's local token (the built page gets it from the server).
  plugins: [
    excalidrawAssets(),
    {
      name: "kaksin-token",
      apply: "serve",
      transformIndexHtml: (html) => (process.env.KAKSIN_TOKEN ? html.replace("</head>", `<meta name="kaksin-token" content="${process.env.KAKSIN_TOKEN}"></head>`) : html),
    },
  ],
  build: {
    outDir: path.resolve(__dirname, "dist/client"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
    rollupOptions: {
      // React libraries' "use client" directives mean nothing here.
      onwarn(warning, warn) {
        if (warning.code === "MODULE_LEVEL_DIRECTIVE") return;
        warn(warning);
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/ws": { target: `ws://localhost:${serverPort}`, ws: true },
      "/api": { target: `http://localhost:${serverPort}` },
    },
  },
});
