import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// `bun run dev` here proxies the API to a running `alakoso ui` (default port 4500).
const api = process.env.ALAKOSO_API ?? 'http://127.0.0.1:4500';

export default defineConfig({
    plugins: [react(), tailwindcss()],
    resolve: { alias: { '@': new URL('./src', import.meta.url).pathname } },
    build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, chunkSizeWarningLimit: 900 },
    server: { proxy: { '/api': api } },
});
