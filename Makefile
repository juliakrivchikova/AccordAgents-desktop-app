.DEFAULT_GOAL := help

.PHONY: help install dev start build build-main package make-mac-arm64 signed-mac-arm64 release-beta release-patch release-minor release-major test-chat-progress-renderer test-cloud-runs lint-colors lint-lines lint-unused typecheck check clean

help: ## Show available commands
	@awk 'BEGIN {FS = ":.*## "; print "Available targets:"} /^[a-zA-Z0-9_-]+:.*## / {printf "  %-12s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

install: ## Install Node dependencies
	npm install

dev: ## Run the Electron app in development mode
	npm run dev

start: ## Build and run the Electron app
	npm start

build: ## Build the app
	npm run build

build-main: ## Build the Electron main process
	npm run build:main

package: ## Package the app
	npm run package

make-mac-arm64: ## Build macOS arm64 DMG and ZIP artifacts
	npm run make:mac-arm64

signed-mac-arm64: ## Build signed and notarized macOS arm64 DMG into signed/
	npm run signed:mac-arm64

release-beta: ## Bump beta prerelease, sign macOS arm64 artifacts, and publish beta GitHub Release
	npm run release:beta

release-patch: ## Bump patch, sign macOS arm64 artifacts, and publish GitHub Release
	npm run release:patch

release-minor: ## Bump minor, sign macOS arm64 artifacts, and publish GitHub Release
	npm run release:minor

release-major: ## Bump major, sign macOS arm64 artifacts, and publish GitHub Release
	npm run release:major

test-cloud-runs: ## Run focused shared AWS worker tests
	npm run test:cloud-runs

test-chat-progress-renderer: ## Run focused chat activity rendering tests
	npm run test:chat-progress-renderer

lint-colors: ## Check renderer style guardrails
	npm run lint:renderer-styles

lint-lines: ## Check line-count guardrails
	npm run lint:file-lengths
	npm run lint:renderer-line-counts
	npm run lint:line-ratchets

lint-unused: ## Check renderer unused locals and orphan files
	npm run lint:renderer-unused

typecheck: ## Run TypeScript checks
	npm run typecheck

check: ## Run the type checks and every lint guardrail
	npm run check

clean: ## Remove build output
	rm -rf dist out signed
