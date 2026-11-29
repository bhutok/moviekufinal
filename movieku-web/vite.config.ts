import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist",
    target: "es2020",
  },
  server: {
    proxy: {
      // Dev mode: proxy /api/proxy ke fungsi lokal
      "/api/proxy": {
        target: "http://localhost:8788",
        changeOrigin: true,
      },
    },
  },
});
