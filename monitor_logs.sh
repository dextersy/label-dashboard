#!/bin/bash
# Log monitor — tails all dev logs and appends matching lines to alerts.log
PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
ALERTS="$PROJECT_DIR/alerts.log"

> "$ALERTS"

LOGS=(
  dev_api.log
  dev_web.log
  dev_ticketing.log
  dev_scenetix.log
  dev_spindly.log
  dev_web_subbrand.log
  dev_ngrok.log
  dev_smee.log
  dev_ai_chat.log
)

for log in "${LOGS[@]}"; do
  logpath="$PROJECT_DIR/$log"
  tail -f "$logpath" 2>/dev/null | while IFS= read -r line; do
    if echo "$line" | grep -qiE "error|warn|crash|exception|fatal|uncaught|failed|ECONNREFUSED|ENOENT|TypeError|ReferenceError|SyntaxError"; then
      echo "[$(date '+%H:%M:%S')] [$log] $line" >> "$ALERTS"
    fi
  done &
done

echo "Log monitors running. Alerts -> $ALERTS"
wait
