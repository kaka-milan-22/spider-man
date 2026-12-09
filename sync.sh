#!/bin/bash

set -e

echo "🚀 Syncing to Cloudflare..."

npm run typecheck
npm test
npm run build
npm run test:bundle
npm run deploy -- --prebuilt "$@"

echo "✅ Done!"
