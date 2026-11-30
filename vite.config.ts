import path from "path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  plugins: [
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
    }),
    react(),
    VitePWA({
      registerType: "autoUpdate",
      strategies: "generateSW",
      manifest: {
        name: "ThinkCards",
        short_name: "ThinkCards",
        description: "Smart flashcards for efficient learning",
        theme_color: "#3748CE",
        background_color: "#0f172a",
        display: "standalone",
        start_url: "/",
        icons: [
          {
            src: "/images/logo.png",
            sizes: "512x512",
            type: "image/png",
          },
          {
            src: "/images/logo.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,ico,png,svg,woff2}"],
        // Web Push (study reminders): push + notificationclick handlers.
        importScripts: ["/push-sw.js"],
      },
    }),
  ],
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    // Placeholders so modules that create the Supabase client can load in CI,
    // where there is no .env. Tests never reach a real backend.
    env: {
      VITE_SUPABASE_URL: "http://localhost:54321",
      VITE_SUPABASE_ANON_KEY: "test-anon-key",
    },
    coverage: {
      provider: "v8",
      include: [
        "src/hooks/**/*.ts",
        "src/lib/**/*.ts",
        "src/store/**/*.ts",
        "src/utils/**/*.ts",
        "src/pages/generate-cards/*.ts",
      ],
      exclude: ["src/test/**"],
      reporter: ["text", "html"],
    },
  },
});
