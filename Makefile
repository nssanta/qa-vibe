.PHONY: install typecheck fmt fmt-check test test-e2e report local local-down

# Локальный QA-стол одной командой: Mongo + control-plane + панель.
local:
	bash scripts/local-up.sh

local-down:
	bash scripts/local-down.sh

install:
	npm ci
	npm run install:browsers --workspace @qa/e2e

typecheck:
	npm run typecheck

fmt:
	npm run fmt

fmt-check:
	npm run fmt:check

test:
	npm test

# Explicit code-based E2E examples against your configured, authorized target.
test-e2e:
	npm test --workspace @qa/e2e

report:
	npm run report --workspace @qa/e2e
