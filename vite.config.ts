import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import runtimeErrorOverlay from "@replit/vite-plugin-runtime-error-modal";
import { nodePolyfills } from "vite-plugin-node-polyfills";

const rawPort = process.env.PORT;

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH;

if (!basePath) {
  throw new Error(
    "BASE_PATH environment variable is required but was not provided.",
  );
}

export default defineConfig({
  base: basePath,
  plugins: [
    nodePolyfills({ protocolImports: true }),
    react(),
    tailwindcss(),
    runtimeErrorOverlay(),
    ...(process.env.NODE_ENV !== "production" &&
    process.env.REPL_ID !== undefined
      ? [
          await import("@replit/vite-plugin-cartographer").then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname),
            }),
          ),
          await import("@replit/vite-plugin-dev-banner").then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@assets": path.resolve(import.meta.dirname, "attached_assets"),
    },
    dedupe: ["react", "react-dom"],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/public"),
    emptyOutDir: true,
  },
  server: {
    port,
    strictPort: true,
    host: "0.0.0.0",
    allowedHosts: true,
    fs: {
      strict: true,
    },
    watch: {
      ignored: [
        "**/node_modules/**",
        "**/.git/**",
        "**/.local/share/pnpm/**",
        "**/pnpm-store/**",
        // Runtime JSON stores written by the API server live inside the project
        // root; without this every deposit/settlement write triggers a Vite full
        // reload and wipes all in-memory app state.
        "**/artifacts/api-server/data/**",
        "**/artifacts/api-server/dist/**",
        "**/dist/**",
      ],
      usePolling: false,
    },
    proxy: {
      "/api": {
        target: `http://localhost:${process.env.API_PORT ?? 21116}`,
        changeOrigin: true,
        configure: (proxy) => {
          // Inject the server-side "caller" API key for first-party frontend
          // requests so end users (institutions issuing credentials, running
          // settlements, using the ASP) never need to know or type a key.
          // Regulator/admin flows send their own key explicitly in the
          // Authorization header from the UI (Audit portal, governance
          // panel) — we must NOT override an Authorization header the
          // client already set, or those flows would break.
          proxy.on("proxyReq", (proxyReq, req) => {
            const apiKey = process.env.API_KEY;
            if (apiKey && !req.headers.authorization) {
              proxyReq.setHeader("Authorization", `Bearer ${apiKey}`);
            }
          });
        },
      },
    },
  },
  preview: {
    port,
    host: "0.0.0.0",
    allowedHosts: true,
  },
});
