import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// In development the dev server proxies /api to the backend, so the browser sees one origin:
// no CORS setup is needed and response headers (like the audit stats) stay readable.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, ".", "");
  const backend = env.VITE_BACKEND_URL || "http://localhost:5000";
  return {
    plugins: [react()],
    base: "./", // relative assets: the build works from any folder, including the backend's public/
    server: { port: 5173, proxy: { "/api": { target: backend, changeOrigin: true } } },
    build: {
      outDir: "../Dreamline_AI/public/react",
      emptyOutDir: true,
      sourcemap: false,
      chunkSizeWarningLimit: 900
    }
  };
});
