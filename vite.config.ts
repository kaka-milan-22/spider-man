import { cloudflare } from '@cloudflare/vite-plugin';
import { defineConfig } from 'vite';

export default defineConfig(({ command }) => ({
  plugins: [cloudflare({
    config(config) {
      if (command !== 'serve') return config;

      // Vite's local module runner calls a Durable Object over RPC.
      return {
        ...config,
        worker: {
          ...config.worker,
          compatibilityFlags: [...new Set([...(config.worker.compatibilityFlags ?? []), 'rpc'])],
        },
      };
    },
  })],
  server: { port: 8787 },
}));
