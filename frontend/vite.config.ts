import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  root: resolve(__dirname),
  server: { host: "127.0.0.1", port: 3000, strictPort: true, proxy: { "/api": "http://127.0.0.1:4000" } },
});
