import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { componentTagger } from "lovable-tagger";

// 🔄 Identificador de esta versión: la app lo compara con /version.json para recargarse sola.
const BUILD_ID = String(Date.now());
const versionFile = () => ({
  name: "dcanp-version-file",
  generateBundle(this: any) {
    this.emitFile({ type: "asset", fileName: "version.json", source: JSON.stringify({ v: BUILD_ID }) });
  },
});

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  server: {
    host: "::",
    port: 8080,
    hmr: {
      overlay: false,
    },
  },
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  plugins: [react(), versionFile(), mode === "development" && componentTagger()].filter(Boolean),
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
    dedupe: ["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime", "@tanstack/react-query", "@tanstack/query-core"],
  },
  build: {
    rollupOptions: {
      output: {
        // Librerías grandes en archivos separados: el navegador las guarda en
        // caché y no las vuelve a descargar cuando cambia el código de la app.
        manualChunks(id) {
          // Helper compartido de CommonJS: va con React para que la pantalla
          // inicial no tenga que descargar el archivo de gráficos.
          if (id.includes("commonjsHelpers")) return "react";
          if (!id.includes("node_modules")) return;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/.test(id)) return "react";
          if (id.includes("@supabase")) return "supabase";
          if (id.includes("recharts") || id.includes("d3-")) return "charts";
          if (id.includes("leaflet")) return "maps";
          if (/@radix-ui|[\\/](clsx|tailwind-merge|class-variance-authority)[\\/]/.test(id)) return "ui";
        },
      },
    },
  },
}));
