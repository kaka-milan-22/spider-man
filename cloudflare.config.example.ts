import { bindings, defineConfig, triggers } from 'cf/config';

export default defineConfig({
  worker: {
    name: "hn-telegram-bot",
    entrypoint: "src/index.ts",
    compatibilityDate: "2024-01-01",
    compatibilityFlags: ["cache_option_enabled", "fetch_redirect_error"],
    previewUrls: false,
    observability: { enabled: true, redactQueryString: true },
    triggers: [
      // HN digest at 10:30 UTC+8 and market brief at 11:00 UTC+8.
      triggers.scheduled({ schedule: "30 2 * * *" }),
      triggers.scheduled({ schedule: "0 3 * * *" }),
      // Private reminders at 23:00, 00:00 and 01:00 UTC+8.
      triggers.scheduled({ schedule: "0 15-17 * * *" }),
      // To resume Hydration monitoring, add triggers.scheduled({ schedule: "*/10 * * * *" }).
    ],
    env: {
      HN_TOP_N: bindings.text("10"),
      BRIEF_BASE_URL: bindings.text("https://your-worker.workers.dev"),
      HN_STORIES: bindings.kv({ id: "your-kv-namespace-id-here" }),
    },
  },
});
