.PHONY: dev deploy setup logs test release check secrets

# Local development
dev:
	npm run dev

# Deploy to Cloudflare
deploy:
	npm run deploy

# First-time setup - create KV namespace
setup:
	npm run setup

# Set secrets (requires user input)
secrets:
	npm run secret:put -- TELEGRAM_BOT_TOKEN
	npm run secret:put -- TELEGRAM_CHAT_ID
	npm run secret:put -- TELEGRAM_WEBHOOK_SECRET

# View logs
logs:
	npm run logs

# Offline regression tests; scheduled development is npm run test:scheduled
test:
	npm test

# TypeScript check
check:
	npx tsc --noEmit

# Validate before deployment; production delivery is verified separately.
release: check test
	npm run deploy
