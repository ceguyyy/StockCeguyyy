import path from "node:path"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// The production build lands inside the Python package so `stockai web`
// serves it without Node installed.
const OUT_DIR = path.resolve(__dirname, "../src/stockai/web/static/app")
const API_TARGET = process.env.STOCKAI_API ?? "http://127.0.0.1:8000"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  server: {
    proxy: {
      "/api": API_TARGET,
      "/health": API_TARGET,
    },
  },
  build: {
    outDir: OUT_DIR,
    emptyOutDir: true,
  },
})
