import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig, loadEnv } from "vite";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";

const LOCAL_OCR_ASSETS = [
  { name: "worker.min.js", path: "node_modules/tesseract.js/dist/worker.min.js", type: "text/javascript" },
  { name: "tesseract-core-lstm.wasm.js", path: "node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js", type: "text/javascript" },
  { name: "tesseract-core-lstm.wasm", path: "node_modules/tesseract.js-core/tesseract-core-lstm.wasm", type: "application/wasm" },
  { name: "eng.traineddata.gz", path: "node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", type: "application/gzip" }
].map((asset) => ({ ...asset, path: resolve(process.cwd(), asset.path) }));

// In development the dev server proxies /api to the backend, so the browser sees one origin:
// no CORS setup is needed and response headers (like the audit stats) stay readable.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  const backend = env.VITE_BACKEND_URL || "http://localhost:5000";
  if (process.env.VERCEL === "1" || env.VERCEL === "1") {
    requireHttpsApiBase("VITE_API_BASE_URL", env.VITE_API_BASE_URL);
  }
  if (mode === "native") {
    requireHttpsApiBase("VITE_NATIVE_API_BASE_URL", env.VITE_NATIVE_API_BASE_URL);
  }
  return {
    plugins: [react(), localOcrAssets()],
    base: mode === "backend" || mode === "native" ? "./" : "/",
    server: { port: 5173, proxy: { "/api": { target: backend, changeOrigin: true } } },
    build: {
      outDir: mode === "backend" ? "../Dreamline_AI/public/react" : "dist",
      emptyOutDir: true,
      sourcemap: false,
      chunkSizeWarningLimit: 900
    }
  };
});

function localOcrAssets(): Plugin {
  const assets = new Map(LOCAL_OCR_ASSETS.map((asset) => [asset.name, asset]));
  return {
    name: "dreamline-local-ocr-assets",
    configureServer(server) {
      server.middlewares.use("/tesseract", (request, response, next) => {
        const name = new URL(request.url ?? "/", "http://localhost").pathname.replace(/^\/+/, "");
        const asset = assets.get(name);
        if (!asset) return next();
        try {
          response.setHeader("Content-Type", asset.type);
          response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          response.end(readFileSync(asset.path));
        } catch (error) {
          next(error);
        }
      });
    },
    generateBundle() {
      for (const asset of LOCAL_OCR_ASSETS) {
        this.emitFile({
          type: "asset",
          fileName: `tesseract/${asset.name}`,
          source: readFileSync(asset.path)
        });
      }
    }
  };
}

function requireHttpsApiBase(name: string, value: string | undefined) {
  if (!value?.trim()) {
    throw new Error(`${name} must be set to the deployed HTTPS API URL before this build.`);
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a valid absolute URL.`);
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname.replace(/\/+$/, "") !== "/api/v1" ||
    ["localhost", "127.0.0.1", "::1"].includes(url.hostname)
  ) {
    throw new Error(`${name} must be a public HTTPS API base URL ending in /api/v1, without credentials, query, or fragment.`);
  }
}
