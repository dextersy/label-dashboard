#!/usr/bin/env bash
# deploy.sh — Deploy label-dashboard-api and ai-chat-service
#
# Usage:
#   ./deploy/deploy.sh           # deploy both services
#   ./deploy/deploy.sh api       # deploy API only
#   ./deploy/deploy.sh ai-chat   # deploy ai-chat-service only
#
# Run from the repo root on the production server.
# Assumes: git, node, npm, pm2 are installed and PATH is set correctly.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET="${1:-all}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

info()    { echo -e "${GREEN}[deploy]${NC} $*"; }
warn()    { echo -e "${YELLOW}[deploy]${NC} $*"; }
error()   { echo -e "${RED}[deploy] ERROR:${NC} $*" >&2; }
die()     { error "$*"; exit 1; }

cd "$REPO_ROOT"

# ── 1. Pull latest code ───────────────────────────────────────────────────────

info "Pulling latest code from origin..."
git pull origin "$(git rev-parse --abbrev-ref HEAD)"

# ── 2. Create logs dir ────────────────────────────────────────────────────────

mkdir -p "$REPO_ROOT/logs"

# ── 3. Deploy API ─────────────────────────────────────────────────────────────

deploy_api() {
  info "── Deploying label-dashboard-api ──"
  cd "$REPO_ROOT/src_new/label-dashboard-api"

  info "Installing dependencies..."
  npm ci --omit=dev

  info "Building..."
  npm run build

  info "Running database migrations..."
  npm run db:migrate

  info "Reloading PM2 process..."
  if pm2 describe label-dashboard-api > /dev/null 2>&1; then
    pm2 reload label-dashboard-api --update-env
  else
    warn "label-dashboard-api not in PM2 — starting fresh"
    pm2 start "$REPO_ROOT/ecosystem.config.js" --only label-dashboard-api
  fi

  info "label-dashboard-api deployed ✓"
}

# ── 4. Deploy ai-chat-service ─────────────────────────────────────────────────

deploy_ai_chat() {
  info "── Deploying ai-chat-service ──"
  cd "$REPO_ROOT/src_new/ai-chat-service"

  # Ensure .env exists
  if [ ! -f .env ]; then
    die ".env not found in src_new/ai-chat-service/. Copy .env.example and fill in ANTHROPIC_API_KEY."
  fi

  info "Installing dependencies..."
  npm ci --omit=dev

  info "Building..."
  npm run build

  info "Reloading PM2 process..."
  if pm2 describe ai-chat-service > /dev/null 2>&1; then
    pm2 reload ai-chat-service --update-env
  else
    warn "ai-chat-service not in PM2 — starting fresh"
    pm2 start "$REPO_ROOT/ecosystem.config.js" --only ai-chat-service
  fi

  info "ai-chat-service deployed ✓"
}

# ── 5. Save PM2 state ─────────────────────────────────────────────────────────

save_pm2() {
  info "Saving PM2 process list..."
  pm2 save
}

# ── Run ───────────────────────────────────────────────────────────────────────

case "$TARGET" in
  api)
    deploy_api
    save_pm2
    ;;
  ai-chat)
    deploy_ai_chat
    save_pm2
    ;;
  all)
    deploy_api
    deploy_ai_chat
    save_pm2
    ;;
  *)
    die "Unknown target '$TARGET'. Use: all | api | ai-chat"
    ;;
esac

info "Done. PM2 status:"
pm2 list
