#!/bin/bash

set -e

if ! command -v npm >/dev/null 2>&1; then
    echo "Install a supported Node.js version and npm before deploying." >&2
    exit 1
fi

if [ ! -f cloudflare.config.ts ]; then
    cp cloudflare.config.example.ts cloudflare.config.ts
    echo "Set the Worker name and KV namespace ID in cloudflare.config.ts before deploying." >&2
    exit 1
fi

if [ -f package-lock.json ]; then
    npm ci
else
    npm install
fi

npm run typecheck
npm test
npm run build
npm run test:bundle
npm run deploy -- --prebuilt "$@"
