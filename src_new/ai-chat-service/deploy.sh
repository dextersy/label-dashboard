#!/bin/bash

# AI Chat Service Deployment Script
# Builds and deploys only the ai-chat-service to production

set -e

SKIP_BUILD=false
for arg in "$@"; do
    case $arg in
        --skip-build)
            SKIP_BUILD=true
            shift
            ;;
        *)
            echo "Usage: $0 [--skip-build]"
            echo "  --skip-build  Skip the build step"
            exit 1
            ;;
    esac
done

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

print_status()  { echo -e "${BLUE}[INFO]${NC} $1"; }
print_success() { echo -e "${GREEN}[SUCCESS]${NC} $1"; }
print_warning() { echo -e "${YELLOW}[WARNING]${NC} $1"; }
print_error()   { echo -e "${RED}[ERROR]${NC} $1"; }

DEPLOY_START=$(date +%s)
PHASE_START=0
declare -a PHASE_NAMES=()
declare -a PHASE_DURATIONS=()

format_duration() {
    local secs=$1
    local mins=$((secs / 60))
    local rem=$((secs % 60))
    if [ "$mins" -gt 0 ]; then echo "${mins}m ${rem}s"; else echo "${rem}s"; fi
}

start_phase() { PHASE_START=$(date +%s); }
end_phase() {
    local name=$1
    PHASE_DURATIONS+=("$(( $(date +%s) - PHASE_START ))")
    PHASE_NAMES+=("$name")
}

send_notification() {
    [ -z "$DEPLOY_NOTIFY_EMAIL" ] && return 0
    local total_time subject body
    total_time=$(format_duration $(( $(date +%s) - DEPLOY_START )))
    if [ "$DEPLOY_STATUS" = "success" ]; then
        subject="[Deploy SUCCESS] AI Chat Service — ${total_time}"
    else
        subject="[Deploy FAILED] AI Chat Service"
    fi
    body="Deploy target : AI Chat Service
Status        : ${DEPLOY_STATUS}
Server        : ${SFTP_USER}@${PRODUCTION_HOST}
Total time    : ${total_time}
Date          : $(date)

Phase breakdown:"
    for i in "${!PHASE_NAMES[@]}"; do
        body+="
  ${PHASE_NAMES[$i]} — $(format_duration "${PHASE_DURATIONS[$i]}")"
    done

    if [ -n "$DEPLOY_SMTP_HOST" ]; then
        local from curl_url curl_ssl_flag port
        from="${DEPLOY_SMTP_FROM:-$DEPLOY_SMTP_USER}"
        port="${DEPLOY_SMTP_PORT:-587}"
        if [ "$port" = "465" ]; then
            curl_url="smtps://${DEPLOY_SMTP_HOST}:${port}"
            curl_ssl_flag="--ssl-reqd"
        else
            curl_url="smtp://${DEPLOY_SMTP_HOST}:${port}"
            curl_ssl_flag="--ssl"
        fi
        printf "From: %s\r\nTo: %s\r\nSubject: %s\r\n\r\n%s\r\n" \
            "$from" "$DEPLOY_NOTIFY_EMAIL" "$subject" "$body" | \
        curl --silent "$curl_ssl_flag" \
            --url "$curl_url" \
            --user "${DEPLOY_SMTP_USER}:${DEPLOY_SMTP_PASS}" \
            --mail-from "$from" \
            --mail-rcpt "$DEPLOY_NOTIFY_EMAIL" \
            --upload-file - 2>/dev/null || \
            print_warning "Failed to send deploy notification email"
    elif command -v mail &>/dev/null; then
        echo "$body" | mail -s "$subject" "$DEPLOY_NOTIFY_EMAIL"
    else
        print_warning "DEPLOY_NOTIFY_EMAIL is set but no mail method is configured."
    fi
}

needs_npm_install() {
    local local_hash remote_hash
    local_hash=$(md5sum "$SCRIPT_DIR/package-lock.json" 2>/dev/null | awk '{print $1}')
    remote_hash=$(ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" \
        "md5sum $AI_CHAT_DEPLOY_PATH/package-lock.json 2>/dev/null | awk '{print \$1}'" 2>/dev/null || echo "")
    if [ "$local_hash" = "$remote_hash" ] && [ -n "$local_hash" ]; then return 1; else return 0; fi
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
CONFIG_FILE="$ROOT_DIR/deploy.config"

if [ ! -f "$CONFIG_FILE" ]; then
    print_error "Configuration file not found: $CONFIG_FILE"
    print_error "Please copy deploy.config.template to deploy.config and update with your server details"
    exit 1
fi

print_status "Loading configuration from $CONFIG_FILE"
source "$CONFIG_FILE"

if [ -z "$SFTP_KEY_PATH" ] || [ -z "$PRODUCTION_HOST" ] || [ -z "$SFTP_USER" ] || [ -z "$AI_CHAT_DEPLOY_PATH" ]; then
    print_error "Missing required configuration. Please check deploy.config (need SFTP_KEY_PATH, PRODUCTION_HOST, SFTP_USER, AI_CHAT_DEPLOY_PATH)"
    exit 1
fi

if [ ! -f "$SFTP_KEY_PATH" ]; then
    print_error "SSH key file not found: $SFTP_KEY_PATH"
    exit 1
fi

AI_CHAT_BUILD_COMMAND=${AI_CHAT_BUILD_COMMAND:-"npm run build"}
AI_CHAT_PM2_APP_NAME=${AI_CHAT_PM2_APP_NAME:-"ai-chat-service"}

DEPLOY_STATUS="failed"
trap 'send_notification' EXIT

print_status "Starting AI Chat Service deployment..."
print_status "Target server: $SFTP_USER@$PRODUCTION_HOST"
print_status "Deploy path: $AI_CHAT_DEPLOY_PATH"

# Build
start_phase
if [ "$SKIP_BUILD" = true ]; then
    print_warning "Skipping build"
    [ ! -d "$SCRIPT_DIR/dist" ] && { print_error "dist directory not found. Build first or run without --skip-build"; exit 1; }
    end_phase "Build: AI Chat Service (skipped)"
else
    print_status "Building AI Chat Service..."
    cd "$SCRIPT_DIR"
    if [ ! -d "node_modules" ]; then
        print_status "Installing dependencies..."
        npm install
    fi
    eval "$AI_CHAT_BUILD_COMMAND"
    [ ! -d "dist" ] && { print_error "Build failed — dist directory not found"; exit 1; }
    print_success "Build completed"
    end_phase "Build: AI Chat Service"
fi

# Auto-detect npm install
RUN_NPM_INSTALL=false
print_status "Auto-detecting dependency changes..."
if needs_npm_install; then
    print_status "package-lock.json changed — npm install will run on server"
    RUN_NPM_INSTALL=true
else
    print_warning "Dependencies unchanged — skipping npm install"
fi

# Clean server directory (preserve node_modules)
start_phase
print_status "Cleaning server directory (preserving node_modules)..."
ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" \
    "find $AI_CHAT_DEPLOY_PATH -maxdepth 1 -mindepth 1 ! -name 'node_modules' ! -name '.*' -exec rm -rf {} + 2>/dev/null; mkdir -p $AI_CHAT_DEPLOY_PATH"
print_success "Server directory cleaned"
end_phase "Prepare: Clean server"

# Upload package.json for npm install
start_phase
print_status "Uploading package files..."
cd "$SCRIPT_DIR"
tar czf - package.json package-lock.json | \
    ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no \
        "$SFTP_USER@$PRODUCTION_HOST" "cd $AI_CHAT_DEPLOY_PATH && tar xzf -"

if [ "$RUN_NPM_INSTALL" = true ]; then
    print_status "Installing production dependencies on server..."
    ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" \
        "cd $AI_CHAT_DEPLOY_PATH && npm install --omit=dev"
fi
end_phase "Prepare: Dependencies"

# Upload compiled dist
start_phase
print_status "Uploading compiled files..."
if tar czf - -C "$SCRIPT_DIR/dist" . | \
    ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no \
        "$SFTP_USER@$PRODUCTION_HOST" "tar xzf - -C $AI_CHAT_DEPLOY_PATH"; then
    print_success "dist files uploaded"
else
    print_error "Failed to upload dist files"
    exit 1
fi
end_phase "Upload: dist files"

# Restart PM2
start_phase
print_status "Restarting PM2 application: $AI_CHAT_PM2_APP_NAME"
ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" << EOF
    cd $AI_CHAT_DEPLOY_PATH
    pm2 restart $AI_CHAT_PM2_APP_NAME --update-env || pm2 start index.js --name $AI_CHAT_PM2_APP_NAME
    pm2 status
EOF
[ $? -ne 0 ] && { print_error "Failed to restart PM2 application"; exit 1; }
print_success "PM2 application '$AI_CHAT_PM2_APP_NAME' restarted successfully"
end_phase "PM2 restart"

DEPLOY_TOTAL=$(( $(date +%s) - DEPLOY_START ))
echo ""
print_success "🎉 AI Chat Service deployed in $(format_duration $DEPLOY_TOTAL)"
echo ""
for i in "${!PHASE_NAMES[@]}"; do
    print_success "  ✅ ${PHASE_NAMES[$i]} — $(format_duration ${PHASE_DURATIONS[$i]})"
done
echo ""

DEPLOY_STATUS="success"
