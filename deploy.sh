#!/bin/bash

# Label Dashboard Deployment Script
# This script builds and deploys both the API and Web applications to production
# Incorporates environment variable handling from deploy-example.sh

set -e  # Exit on any error

# Parse command line arguments
SKIP_BUILD=false
SKIP_LAMBDA=false
SKIP_AI_CHAT=false
MIGRATIONS_MODE="auto"  # auto | skip | force
for arg in "$@"; do
    case $arg in
        --skip-build)
            SKIP_BUILD=true
            shift
            ;;
        --skip-lambda)
            SKIP_LAMBDA=true
            shift
            ;;
        --skip-ai-chat)
            SKIP_AI_CHAT=true
            shift
            ;;
        --skip-migrations)
            MIGRATIONS_MODE="skip"
            shift
            ;;
        --force-migrations)
            MIGRATIONS_MODE="force"
            shift
            ;;
        *)
            # Unknown option
            echo "Usage: $0 [--skip-build] [--skip-lambda] [--skip-ai-chat] [--skip-migrations] [--force-migrations]"
            echo "  --skip-build        Skip the build step for both API and Web applications"
            echo "  --skip-lambda       Do not build or deploy the Lambda jobs (no AWS CLI needed)"
            echo "  --skip-ai-chat      Do not build or deploy the AI chat service"
            echo "  --skip-migrations   Always skip database migrations"
            echo "  --force-migrations  Always run database migrations"
            echo "  (default)           Auto-detect: run migrations only if new files exist"
            exit 1
            ;;
    esac
done

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
print_status() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

print_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

print_warning() {
    echo -e "${YELLOW}[WARNING]${NC} $1"
}

print_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# ── Timing ───────────────────────────────────────────────────────────────────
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
    local total_time subject body lambda_label="Lambda jobs" ai_chat_label="AI chat"
    [ "$SKIP_LAMBDA" = true ] && lambda_label="Lambda jobs SKIPPED"
    [ "$SKIP_AI_CHAT" = true ] && ai_chat_label="AI chat SKIPPED"
    total_time=$(format_duration $(( $(date +%s) - DEPLOY_START )))
    if [ "$DEPLOY_STATUS" = "success" ]; then
        subject="[Deploy SUCCESS] Full deployment — ${total_time}"
    else
        subject="[Deploy FAILED] Full deployment"
    fi
    body="Deploy target : Full (API + Web + Spindly + Ticketing + ${ai_chat_label} + ${lambda_label})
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
        curl --silent --connect-timeout 10 --max-time 30 "$curl_ssl_flag" \
            --url "$curl_url" \
            --user "${DEPLOY_SMTP_USER}:${DEPLOY_SMTP_PASS}" \
            --mail-from "$from" \
            --mail-rcpt "$DEPLOY_NOTIFY_EMAIL" \
            --upload-file - 2>/dev/null || \
            print_warning "Failed to send deploy notification email"
    elif command -v mail &>/dev/null; then
        echo "$body" | mail -s "$subject" "$DEPLOY_NOTIFY_EMAIL"
    else
        print_warning "DEPLOY_NOTIFY_EMAIL is set but no mail method is configured. Set DEPLOY_SMTP_HOST or install the mail command."
    fi
}
# ─────────────────────────────────────────────────────────────────────────────

# Returns 0 (true) if there are pending migrations, 1 (false) if up to date
has_pending_migrations() {
    local local_migrations
    local remote_migrations
    local_migrations=$(ls "$SCRIPT_DIR/src_new/label-dashboard-api/migrations/" 2>/dev/null | sort | paste -sd,)
    remote_migrations=$(ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" \
        "ls $BACKEND_DEPLOY_PATH/migrations/ 2>/dev/null | sort | paste -sd," 2>/dev/null || echo "")

    if [ "$local_migrations" = "$remote_migrations" ]; then
        return 1  # no new migrations
    else
        return 0  # new migrations found
    fi
}

# Returns 0 (true) if npm install needs to run, 1 (false) if dependencies are unchanged
needs_npm_install() {
    local local_hash remote_hash
    local_hash=$(md5sum "$SCRIPT_DIR/src_new/label-dashboard-api/package-lock.json" 2>/dev/null | awk '{print $1}')
    remote_hash=$(ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" \
        "md5sum $BACKEND_DEPLOY_PATH/package-lock.json 2>/dev/null | awk '{print \$1}'" 2>/dev/null || echo "")

    if [ "$local_hash" = "$remote_hash" ] && [ -n "$local_hash" ]; then
        return 1  # unchanged
    else
        return 0  # install needed
    fi
}

# Installs a project's build dependencies (run from the project directory) with npm ci
# when node_modules is missing, package-lock.json has changed since the last install
# here, or node_modules was modified by another npm command since then. Without this,
# dependency patches never reach the builds or the Lambda zips on an existing checkout.
install_build_deps() {
    local marker="node_modules/.deploy-lock-hash"
    local lock_hash
    lock_hash=$(md5sum < package-lock.json | awk '{print $1}')

    if [ -f "$marker" ] && [ "$(cat "$marker")" = "$lock_hash" ] && \
        [ ! "node_modules/.package-lock.json" -nt "$marker" ]; then
        echo "[INFO] $1 dependencies up to date"
        return 0
    fi

    echo "[INFO] Installing $1 dependencies..."
    npm ci || { echo "[ERROR] npm ci failed for $1"; exit 1; }
    echo "$lock_hash" > "$marker"
}

# Get script directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG_FILE="$SCRIPT_DIR/deploy.config"

# Check if config file exists
if [ ! -f "$CONFIG_FILE" ]; then
    print_error "Configuration file not found: $CONFIG_FILE"
    print_error "Please copy deploy.config.template to deploy.config and update with your server details"
    print_error "Example: cp deploy.config.template deploy.config"
    exit 1
fi

# Load configuration
print_status "Loading configuration from $CONFIG_FILE"
source "$CONFIG_FILE"

# Validate required configuration
if [ -z "$SFTP_KEY_PATH" ] || [ -z "$PRODUCTION_HOST" ] || [ -z "$SFTP_USER" ] || [ -z "$BACKEND_DEPLOY_PATH" ] || [ -z "$FRONTEND_DEPLOY_PATH" ] || [ -z "$SPINDLY_DEPLOY_PATH" ] || [ -z "$TICKETING_APP_DEPLOY_PATH" ]; then
    print_error "Missing required configuration. Please check deploy.config"
    exit 1
fi

# Reject unsafe server paths before building or connecting
source "$SCRIPT_DIR/deploy-common.sh"
require_valid_deploy_paths BACKEND_DEPLOY_PATH FRONTEND_DEPLOY_PATH SPINDLY_DEPLOY_PATH TICKETING_APP_DEPLOY_PATH
if [ "$SKIP_AI_CHAT" = false ]; then
    if [ -z "$AI_CHAT_DEPLOY_PATH" ]; then
        print_error "AI_CHAT_DEPLOY_PATH is not set in deploy.config. Set it, or use --skip-ai-chat."
        exit 1
    fi
    require_valid_deploy_paths AI_CHAT_DEPLOY_PATH
fi

# Check if SSH key exists
if [ ! -f "$SFTP_KEY_PATH" ]; then
    print_error "SSH key file not found: $SFTP_KEY_PATH"
    exit 1
fi

# Set default values
API_BUILD_COMMAND=${API_BUILD_COMMAND:-"npm run build"}
WEB_BUILD_COMMAND=${WEB_BUILD_COMMAND:-"npm run build"}
SPINDLY_BUILD_COMMAND=${SPINDLY_BUILD_COMMAND:-"npm run build"}
TICKETING_BUILD_COMMAND=${TICKETING_BUILD_COMMAND:-"npm run build"}
AI_CHAT_BUILD_COMMAND=${AI_CHAT_BUILD_COMMAND:-"npm run build"}
PM2_APP_NAME=${PM2_APP_NAME:-"app"}

# Names a build as soon as it fails (fd 3 is the console; the build's own output goes to its log)
report_build_failure() {
    [ "$2" -eq 0 ] || print_error "$1 build failed — its log follows once the other builds finish" >&3
}

# Always say that the deploy stopped: "set -e" exits without printing anything
on_exit() {
    local code=$?
    if [ "$DEPLOY_STATUS" != "success" ]; then
        print_error "Deployment stopped before completing (exit code $code)"
    fi
    send_notification
}

DEPLOY_STATUS="failed"
trap on_exit EXIT

print_status "Starting deployment process..."
print_status "Target server: $SFTP_USER@$PRODUCTION_HOST"
print_status "Backend path: $BACKEND_DEPLOY_PATH"
print_status "Frontend path: $FRONTEND_DEPLOY_PATH"
print_status "Spindly landing path: $SPINDLY_DEPLOY_PATH"
print_status "Ticketing App path: $TICKETING_APP_DEPLOY_PATH"

if [ "$SKIP_BUILD" = true ]; then
    print_warning "🚀 Fast deployment mode: Build step will be skipped"
    print_warning "Ensure applications are already built before proceeding"
fi

# Function to check if directory exists
check_directory() {
    local dir=$1
    local name=$2
    
    if [ ! -d "$dir" ]; then
        print_error "$name directory not found: $dir"
        exit 1
    fi
}

# Check project directories
check_directory "$SCRIPT_DIR/src_new/label-dashboard-api" "API"
check_directory "$SCRIPT_DIR/src_new/label-dashboard-web" "Web"
check_directory "$SCRIPT_DIR/src_new/spindly.app" "Spindly"
check_directory "$SCRIPT_DIR/src_new/ticketing-app" "Ticketing App"
check_directory "$SCRIPT_DIR/src_new/label-dashboard-jobs" "Jobs"
JOBS_DIR="$SCRIPT_DIR/src_new/label-dashboard-jobs"

# Lambda jobs to build and deploy (left empty with --skip-lambda)
declare -a JOB_DIRS=()
if [ "$SKIP_LAMBDA" = true ]; then
    print_warning "Lambda jobs will not be built or deployed (--skip-lambda)"
else
    JOB_DIRS=("$JOBS_DIR"/*/)
fi

if [ "$SKIP_AI_CHAT" = true ]; then
    print_warning "AI chat service will not be built or deployed (--skip-ai-chat)"
else
    check_directory "$SCRIPT_DIR/src_new/ai-chat-service" "AI Chat Service"
fi

# Build all apps in parallel
start_phase
if [ "$SKIP_BUILD" = true ]; then
    print_warning "🚀 Fast deployment mode: Skipping all builds"
    [ ! -d "$SCRIPT_DIR/src_new/label-dashboard-api/dist" ] && \
        { print_error "API dist directory not found. Build first or run without --skip-build"; exit 1; }
    [ ! -d "$SCRIPT_DIR/src_new/label-dashboard-web/dist-prod" ] && \
        { print_error "Web dist-prod directory not found. Build first or run without --skip-build"; exit 1; }
    [ ! -d "$SCRIPT_DIR/src_new/spindly.app/dist/spindly-web/browser" ] && \
        { print_error "Spindly dist directory not found. Build first or run without --skip-build"; exit 1; }
    [ ! -d "$SCRIPT_DIR/src_new/ticketing-app/dist/ticketing-app/browser" ] && \
        { print_error "Ticketing App dist directory not found. Build first or run without --skip-build"; exit 1; }
    [ "$SKIP_AI_CHAT" = false ] && [ ! -d "$SCRIPT_DIR/src_new/ai-chat-service/dist" ] && \
        { print_error "AI Chat Service dist directory not found. Build first or run without --skip-build"; exit 1; }
    for job_dir in "${JOB_DIRS[@]}"; do
        job_name=$(basename "$job_dir")
        [ ! -f "$job_dir/${job_name}.zip" ] && \
            { print_error "Lambda job '$job_name' zip not found. Run 'npm run package' in $job_dir first or run without --skip-build"; exit 1; }
    done
    # Populate JOB_NAMES so the deploy phase can reference them
    declare -a JOB_NAMES=()
    for job_dir in "${JOB_DIRS[@]}"; do
        JOB_NAMES+=("$(basename "$job_dir")")
    done
    end_phase "Build: All apps (skipped)"
else
    print_status "Building all applications in parallel..."
    BUILD_LOG_DIR=$(mktemp -d)
    exec 3>&1

    # Resolve Maps key once so subshells inherit the final value
    [ -z "$GOOGLE_MAPS_API_KEY" ] && [ -n "$GOOGLE_MAPS_API_KEY_CONFIG" ] && \
        GOOGLE_MAPS_API_KEY="$GOOGLE_MAPS_API_KEY_CONFIG"

    # --- API ---
    (
        trap 'report_build_failure "API" $?' EXIT
        cd "$SCRIPT_DIR/src_new/label-dashboard-api"
        echo "[INFO] Building API..."
        install_build_deps "API"
        eval "$API_BUILD_COMMAND"
        [ ! -d "dist" ] && { echo "[ERROR] API build failed - dist directory not found"; exit 1; }
        echo "[SUCCESS] API build completed"
    ) > "$BUILD_LOG_DIR/api.log" 2>&1 &
    PID_API=$!

    # --- Web ---
    (
        trap 'report_build_failure "Web" $?' EXIT
        cd "$SCRIPT_DIR/src_new/label-dashboard-web"
        echo "[INFO] Building Web application..."
        install_build_deps "Web"
        if [ -z "$GOOGLE_MAPS_API_KEY" ]; then
            echo "[WARNING] Google Maps API key not set — Google Places autocomplete may not work"
        elif [ -f "src/environments/environment.prod.example.ts" ]; then
            cp src/environments/environment.prod.example.ts src/environments/environment.prod.ts
            sed -i "s/YOUR_PRODUCTION_GOOGLE_PLACES_API_KEY_HERE/$GOOGLE_MAPS_API_KEY/g" src/environments/environment.prod.ts
        fi
        eval "$WEB_BUILD_COMMAND"
        rm -f src/environments/environment.prod.ts
        [ ! -d "dist-prod" ] && { echo "[ERROR] Web build failed - dist-prod directory not found"; exit 1; }
        echo "[SUCCESS] Web build completed"
    ) > "$BUILD_LOG_DIR/web.log" 2>&1 &
    PID_WEB=$!

    # --- Spindly ---
    (
        trap 'report_build_failure "Spindly" $?' EXIT
        cd "$SCRIPT_DIR/src_new/spindly.app"
        echo "[INFO] Building Spindly.app..."
        install_build_deps "Spindly"
        [ -f "src/environments/environment.prod.example.ts" ] && \
            cp src/environments/environment.prod.example.ts src/environments/environment.prod.ts
        eval "$SPINDLY_BUILD_COMMAND"
        rm -f src/environments/environment.prod.ts
        [ ! -d "dist/spindly-web/browser" ] && { echo "[ERROR] Spindly build failed - dist directory not found"; exit 1; }
        echo "[SUCCESS] Spindly build completed"
    ) > "$BUILD_LOG_DIR/spindly.log" 2>&1 &
    PID_SPINDLY=$!

    # --- Ticketing App ---
    (
        trap 'report_build_failure "Ticketing App" $?' EXIT
        cd "$SCRIPT_DIR/src_new/ticketing-app"
        echo "[INFO] Building Ticketing App..."
        install_build_deps "Ticketing App"
        if [ -f "src/environments/environment.prod.example.ts" ]; then
            cp src/environments/environment.prod.example.ts src/environments/environment.prod.ts
            TICKETING_MAPS_KEY="${GOOGLE_MAPS_API_KEY:-$GOOGLE_MAPS_API_KEY_CONFIG}"
            [ -n "$TICKETING_MAPS_KEY" ] && \
                sed -i "s/YOUR_PRODUCTION_GOOGLE_MAPS_API_KEY_HERE/$TICKETING_MAPS_KEY/g" src/environments/environment.prod.ts
            if [ -n "$TICKETING_APP_PUBLIC_LISTING_DOMAIN" ]; then
                sed -i "s/YOUR_PUBLIC_LISTING_DOMAIN_HERE/$TICKETING_APP_PUBLIC_LISTING_DOMAIN/g" src/environments/environment.prod.ts
            else
                echo "[WARNING] TICKETING_APP_PUBLIC_LISTING_DOMAIN not set — placeholder left as-is"
            fi
        fi
        eval "$TICKETING_BUILD_COMMAND"
        rm -f src/environments/environment.prod.ts
        [ ! -d "dist/ticketing-app/browser" ] && { echo "[ERROR] Ticketing App build failed - dist directory not found"; exit 1; }
        echo "[SUCCESS] Ticketing App build completed"
    ) > "$BUILD_LOG_DIR/ticketing.log" 2>&1 &
    PID_TICKETING=$!

    # --- AI Chat Service ---
    if [ "$SKIP_AI_CHAT" = false ]; then
        (
            trap 'report_build_failure "AI Chat Service" $?' EXIT
            cd "$SCRIPT_DIR/src_new/ai-chat-service"
            echo "[INFO] Building AI Chat Service..."
            install_build_deps "AI Chat Service"
            eval "$AI_CHAT_BUILD_COMMAND"
            [ ! -d "dist" ] && { echo "[ERROR] AI Chat Service build failed - dist directory not found"; exit 1; }
            echo "[SUCCESS] AI Chat Service build completed"
        ) > "$BUILD_LOG_DIR/ai-chat.log" 2>&1 &
        PID_AI_CHAT=$!
    fi

    # --- Lambda Jobs ---
    declare -a JOB_NAMES=()
    declare -a JOB_PIDS=()
    for job_dir in "${JOB_DIRS[@]}"; do
        job_name=$(basename "$job_dir")
        JOB_NAMES+=("$job_name")
        (
            trap 'report_build_failure "Lambda job $job_name" $?' EXIT
            cd "$job_dir"
            echo "[INFO] Packaging Lambda job: $job_name..."
            install_build_deps "$job_name"
            npm run package
            zip_file="${job_name}.zip"
            [ ! -f "$zip_file" ] && { echo "[ERROR] $job_name package failed - $zip_file not found"; exit 1; }
            echo "[SUCCESS] $job_name packaged"
        ) > "$BUILD_LOG_DIR/job-${job_name}.log" 2>&1 &
        JOB_PIDS+=($!)
    done

    print_status "Waiting for all builds to complete..."

    declare -a BUILD_NAMES=("API" "Web" "Spindly" "Ticketing App")
    declare -a BUILD_LOGS=("api" "web" "spindly" "ticketing")
    declare -a BUILD_PIDS=("$PID_API" "$PID_WEB" "$PID_SPINDLY" "$PID_TICKETING")
    if [ "$SKIP_AI_CHAT" = false ]; then
        BUILD_NAMES+=("AI Chat Service")
        BUILD_LOGS+=("ai-chat")
        BUILD_PIDS+=("$PID_AI_CHAT")
    fi
    for i in "${!JOB_NAMES[@]}"; do
        BUILD_NAMES+=("Lambda job ${JOB_NAMES[$i]}")
        BUILD_LOGS+=("job-${JOB_NAMES[$i]}")
        BUILD_PIDS+=("${JOB_PIDS[$i]}")
    done

    # "wait" returns the build's exit code, so a bare "wait" would end the script here (set -e)
    declare -a FAILED_BUILDS=()
    for i in "${!BUILD_PIDS[@]}"; do
        if wait "${BUILD_PIDS[$i]}"; then
            echo ""
            print_status "=== ${BUILD_NAMES[$i]} Build Log ==="
            cat "$BUILD_LOG_DIR/${BUILD_LOGS[$i]}.log"
        else
            FAILED_BUILDS+=("$i")
        fi
    done

    # Failed logs go last so the errors are at the end of the output
    for i in "${FAILED_BUILDS[@]}"; do
        echo ""
        print_error "=== ${BUILD_NAMES[$i]} Build Log (FAILED) ==="
        cat "$BUILD_LOG_DIR/${BUILD_LOGS[$i]}.log"
    done
    rm -rf "$BUILD_LOG_DIR"
    echo ""

    if [ ${#FAILED_BUILDS[@]} -gt 0 ]; then
        for i in "${FAILED_BUILDS[@]}"; do
            print_error "${BUILD_NAMES[$i]} build failed"
        done
        print_error "Nothing was changed on the server."
        exit 1
    fi

    print_success "All builds completed successfully"
    end_phase "Build: All apps (parallel)"
fi

# Function to clean directory on server
clean_directory() {
    local target_dir=$1
    local description=$2
    
    print_status "Cleaning $description directory: $target_dir"
    
    ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" << EOF
        if [ -d "$target_dir" ]; then
            echo "Removing all files from $target_dir..."
            rm -rf $target_dir/*
        else
            echo "Creating directory $target_dir..."
            mkdir -p $target_dir
        fi
EOF
    
    if [ $? -eq 0 ]; then
        print_success "$description directory cleaned successfully"
    else
        print_error "Failed to clean $description directory"
        exit 1
    fi
}

# Function to upload files via tar piped over SSH (faster than SFTP for many files)
# Compresses locally and streams over a single SSH connection
upload_files() {
    local source_dir=$1
    local target_dir=$2
    local description=$3

    print_status "Uploading $description to $target_dir..."

    if tar czf - -C "$source_dir" . | \
        ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no \
            "$SFTP_USER@$PRODUCTION_HOST" "tar xzf - -C $target_dir"; then
        print_success "$description uploaded successfully"
    else
        print_error "Failed to upload $description"
        exit 1
    fi
}

# Both checks must happen BEFORE clean_directory wipes the server state
RUN_MIGRATIONS=false
if [ "$MIGRATIONS_MODE" = "force" ]; then
    print_status "Migrations forced via --force-migrations"
    RUN_MIGRATIONS=true
elif [ "$MIGRATIONS_MODE" = "skip" ]; then
    print_warning "Migrations skipped via --skip-migrations"
else
    print_status "Auto-detecting pending migrations..."
    if has_pending_migrations; then
        print_status "New migration files detected — migrations will run"
        RUN_MIGRATIONS=true
    else
        print_warning "No new migration files detected — skipping migrations"
    fi
fi

RUN_NPM_INSTALL=false
print_status "Auto-detecting dependency changes..."
if needs_npm_install; then
    print_status "package-lock.json changed — npm install will run"
    RUN_NPM_INSTALL=true
else
    print_warning "Dependencies unchanged — skipping npm install"
fi

# Clean server directories before upload
start_phase
# Backend: exclude node_modules from the wipe so it can be reused when dependencies haven't changed
print_status "Cleaning API server directory (preserving node_modules)..."
ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" \
    "find $BACKEND_DEPLOY_PATH -maxdepth 1 -mindepth 1 ! -name 'node_modules' ! -name '.*' -exec rm -rf {} + 2>/dev/null; mkdir -p $BACKEND_DEPLOY_PATH"
print_success "API server directory cleaned"
clean_directory "$FRONTEND_DEPLOY_PATH" "Web server"
clean_directory "$SPINDLY_DEPLOY_PATH" "Spindly server"
clean_directory "$TICKETING_APP_DEPLOY_PATH" "Ticketing App server"

# Deploy maintenance page and .htaccess after cleaning
print_status "Deploying maintenance mode..."
cd "$SCRIPT_DIR"
sftp_batch=$(mktemp)
cat > "$sftp_batch" << EOF
put maintenance.html $FRONTEND_DEPLOY_PATH/maintenance.html
put maintenance.htaccess $FRONTEND_DEPLOY_PATH/.htaccess
quit
EOF

if sftp -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no -b "$sftp_batch" "$SFTP_USER@$PRODUCTION_HOST"; then
    print_success "Maintenance mode activated"
else
    print_warning "Failed to activate maintenance mode (non-critical)"
fi
rm -f "$sftp_batch"
end_phase "Prepare: Clean & maintenance mode"

if [ "$RUN_MIGRATIONS" = true ]; then
    # Phase 1: Upload migration setup with config.js for Sequelize CLI
    start_phase
    cd "$SCRIPT_DIR/src_new/label-dashboard-api"
    print_status "Phase 1: Uploading migration setup..."
    tar czf - package.json package-lock.json .sequelizerc config migrations | \
        ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no \
            "$SFTP_USER@$PRODUCTION_HOST" "cd $BACKEND_DEPLOY_PATH && tar xzf -"
    end_phase "Phase 1: Upload migration setup"

    # Phase 2: Run database migrations on server using Sequelize CLI
    start_phase
    print_status "Phase 2: Running database migrations on server..."
    ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" << EOF
        echo "Navigating to API directory for migrations..."
        cd $BACKEND_DEPLOY_PATH

        if [ "$RUN_NPM_INSTALL" = true ]; then
            echo "Installing dependencies for migrations..."
            npm install --production
        else
            echo "Dependencies unchanged — skipping npm install"
        fi

        echo "Running database migrations..."
        NODE_ENV=production npx sequelize-cli db:migrate
EOF

    if [ $? -ne 0 ]; then
        print_error "Database migrations failed"
        exit 1
    fi

    print_success "Database migrations completed successfully"
    end_phase "Phase 2: Database migrations"

    # Phase 3: Remove config.js to avoid conflicts with compiled API
    start_phase
    print_status "Phase 3: Removing config.js to avoid conflicts..."
    ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" << EOF
        echo "Removing config.js to prevent conflicts with compiled API..."
        rm -f $BACKEND_DEPLOY_PATH/config/config.js
        rm -f $BACKEND_DEPLOY_PATH/config/database.js
EOF

    print_success "Conflicting config files removed"
    end_phase "Phase 3: Config conflicts resolved"
else
    # Migrations skipped — but still need package.json on server to run npm install
    start_phase
    print_status "Phases 1-3: Skipping migrations — uploading package files and migrations folder..."
    cd "$SCRIPT_DIR/src_new/label-dashboard-api"
    # package.json + package-lock.json: needed for npm install below
    # migrations/: not needed by npm, but must be present on the server so the
    #              next deploy's auto-detection can compare filenames correctly
    tar czf - package.json package-lock.json migrations | \
        ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no \
            "$SFTP_USER@$PRODUCTION_HOST" "cd $BACKEND_DEPLOY_PATH && tar xzf -"
    if [ "$RUN_NPM_INSTALL" = true ]; then
        ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" << EOF
        cd $BACKEND_DEPLOY_PATH
        npm install --production
EOF
    else
        print_warning "Dependencies unchanged — skipping npm install"
    fi
    end_phase "Phases 1-3: Migrations skipped"
fi

# Phase 4: Upload compiled API service files
start_phase
print_status "Phase 4: Uploading compiled API service files..."
upload_files "$SCRIPT_DIR/src_new/label-dashboard-api/dist" "$BACKEND_DEPLOY_PATH" "API dist files"
end_phase "Phase 4: Upload API dist files"

# Phase 5: Restart PM2 application with compiled API
start_phase
print_status "Phase 5: Restarting PM2 application: $PM2_APP_NAME"

ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" << EOF
    echo "Navigating to API directory..."
    cd $BACKEND_DEPLOY_PATH

    echo "Restarting PM2 application: $PM2_APP_NAME"
    pm2 restart $PM2_APP_NAME || pm2 start app.js --name $PM2_APP_NAME

    echo "Checking PM2 status..."
    pm2 status
EOF

if [ $? -ne 0 ]; then
    print_error "Failed to restart PM2 application in Phase 5"
    exit 1
fi

print_success "✅ Phase 5: PM2 application '$PM2_APP_NAME' restarted successfully"
end_phase "Phase 5: PM2 restart"

# Phase 6: Upload Web files (keeping maintenance.html)
start_phase
print_status "Phase 6: Deploying frontend application..."
cd "$SCRIPT_DIR/src_new/label-dashboard-web"

# Upload all files except .htaccess first via tar (preserves maintenance mode during transfer)
if tar czf - -C dist-prod/browser --exclude='.htaccess' . | \
    ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no \
        "$SFTP_USER@$PRODUCTION_HOST" "tar xzf - -C $FRONTEND_DEPLOY_PATH"; then
    print_success "Production files uploaded"
else
    print_error "Failed to upload production files"
    exit 1
fi

# Replace .htaccess last to switch from maintenance mode to production
print_status "Switching from maintenance mode to production..."
scp -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no \
    dist-prod/browser/.htaccess "$SFTP_USER@$PRODUCTION_HOST:$FRONTEND_DEPLOY_PATH/.htaccess"
print_success "✅ Phase 6: Frontend application deployed and live!"
end_phase "Phase 6: Deploy frontend"

# Phase 7: Deploy Spindly.app (landing page)
start_phase
print_status "Phase 7: Deploying Spindly.app landing page..."
upload_files "$SCRIPT_DIR/src_new/spindly.app/dist/spindly-web/browser" "$SPINDLY_DEPLOY_PATH" "Spindly landing page"
print_success "✅ Phase 7: Spindly.app deployed and live!"
end_phase "Phase 7: Deploy Spindly"

# Phase 8: Deploy Ticketing App
start_phase
print_status "Phase 8: Deploying Ticketing App..."

# Substitute API URL placeholder in .htaccess for social media crawler SEO redirects
HTACCESS_PATH="$SCRIPT_DIR/src_new/ticketing-app/dist/ticketing-app/browser/.htaccess"
if [ -f "$HTACCESS_PATH" ]; then
    if [ -n "$TICKETING_API_URL" ]; then
        sed -i "s|YOUR_API_URL_HERE|$TICKETING_API_URL|g" "$HTACCESS_PATH"
        print_status "Ticketing app .htaccess: substituted API URL for SEO crawler rules"
    else
        print_warning "TICKETING_API_URL not set in deploy.config — SEO crawler redirects in .htaccess will be broken"
    fi
fi

upload_files "$SCRIPT_DIR/src_new/ticketing-app/dist/ticketing-app/browser" "$TICKETING_APP_DEPLOY_PATH" "Ticketing App"
print_success "✅ Phase 8: Ticketing App deployed and live!"
end_phase "Phase 8: Deploy Ticketing App"

# Phase 8b: Deploy AI chat service with its own script. This comes after the sites are live, so
# a failure here can't leave them in maintenance mode.
start_phase
if [ "$SKIP_AI_CHAT" = true ]; then
    print_warning "Phase 8b: Skipping AI chat service (--skip-ai-chat)"
    end_phase "Phase 8b: AI chat service skipped"
else
    print_status "Phase 8b: Deploying AI chat service..."
    if ! bash "$SCRIPT_DIR/src_new/ai-chat-service/deploy.sh" --skip-build --no-notify; then
        print_error "AI chat service failed to deploy. The API and sites are already live."
        exit 1
    fi
    end_phase "Phase 8b: Deploy AI chat service"
fi

# Phase 9: Deploy Lambda jobs
start_phase
if [ "$SKIP_LAMBDA" = true ]; then
    print_warning "Phase 9: Skipping Lambda jobs (--skip-lambda)"
else
    print_status "Phase 9: Deploying Lambda jobs..."
fi

LAMBDA_ERRORS=0
for job_name in "${JOB_NAMES[@]}"; do
    job_dir="$JOBS_DIR/$job_name"
    zip_file="$job_dir/${job_name}.zip"
    if [ ! -f "$zip_file" ]; then
        print_error "Lambda job '$job_name': zip file not found at $zip_file — skipping"
        LAMBDA_ERRORS=$((LAMBDA_ERRORS+1))
        continue
    fi

    print_status "Deploying Lambda job: $job_name..."

    # Extract aws lambda update-function-code args from the job's package.json deploy script.
    # The zip path is kept as a bare filename (fileb://name.zip) so the AWS CLI — which is a
    # native Windows process — receives a path it can resolve when run from inside the job dir.
    deploy_script=$(cd "$job_dir" && node -e "const p=require('./package.json'); console.log(p.scripts.deploy || '')" 2>/dev/null)
    extra_flags=$(echo "$deploy_script" | grep -oP '(?<=aws lambda update-function-code ).*' || true)

    if [ -z "$extra_flags" ]; then
        # Fallback: standard command with just the function name and zip filename
        extra_flags="--function-name $job_name --zip-file fileb://${job_name}.zip"
    fi

    # AWS replies with the function's settings, passwords included, and the GitHub Actions logs are public.
    # --query keeps everything but the time of the update out of the log.
    if (cd "$job_dir" && aws lambda update-function-code $extra_flags --no-cli-pager --query LastModified --output text); then
        print_success "Lambda job '$job_name' deployed successfully"
    else
        print_error "Failed to deploy Lambda job '$job_name'"
        LAMBDA_ERRORS=$((LAMBDA_ERRORS+1))
    fi
done

[ $LAMBDA_ERRORS -gt 0 ] && { print_error "$LAMBDA_ERRORS Lambda job(s) failed to deploy"; exit 1; }

if [ "$SKIP_LAMBDA" = true ]; then
    end_phase "Phase 9: Lambda jobs skipped"
else
    print_success "✅ Phase 9: All Lambda jobs deployed successfully"
    end_phase "Phase 9: Deploy Lambda jobs"
fi

# Phase 10: Final deployment tasks
start_phase
print_status "Phase 10: Completing final deployment tasks..."

# Upload tmp folder if it exists
if [ -d "tmp" ]; then
    print_status "Uploading tmp folder..."
    sftp_batch=$(mktemp)
    cat > "$sftp_batch" << EOF
-mkdir $FRONTEND_DEPLOY_PATH/tmp
put -r tmp/* $FRONTEND_DEPLOY_PATH/tmp/
quit
EOF
    
    if sftp -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no -b "$sftp_batch" "$SFTP_USER@$PRODUCTION_HOST"; then
        print_success "tmp folder uploaded successfully"
    else
        print_warning "Failed to upload tmp folder (non-critical)"
    fi
    rm -f "$sftp_batch"
else
    print_status "No tmp folder found, skipping upload"
fi

# Clean up maintenance.html after successful deployment
print_status "Cleaning up maintenance files..."
ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" << EOF
    rm -f $FRONTEND_DEPLOY_PATH/maintenance.html
EOF
print_success "Maintenance files cleaned up"

# Upload SSL domain management scripts
print_status "Uploading SSL domain management scripts..."
cd "$SCRIPT_DIR"
sftp_batch=$(mktemp)
cat > "$sftp_batch" << EOF
put scripts/add-ssl-domain.sh /home/bitnami/
put scripts/remove-ssl-domain.sh /home/bitnami/
quit
EOF

sftp -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no -b "$sftp_batch" "$SFTP_USER@$PRODUCTION_HOST"
if [ $? -eq 0 ]; then
    print_success "SSL domain management scripts uploaded successfully"

    # Make the scripts executable and fix line endings
    print_status "Setting executable permissions and fixing line endings..."
    ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" << 'EOSSH'
        # Process add-ssl-domain.sh
        chmod +x /home/bitnami/add-ssl-domain.sh
        if command -v dos2unix &> /dev/null; then
            dos2unix /home/bitnami/add-ssl-domain.sh 2>/dev/null || true
        elif command -v sed &> /dev/null; then
            sed -i 's/\r$//' /home/bitnami/add-ssl-domain.sh
        fi

        # Process remove-ssl-domain.sh
        chmod +x /home/bitnami/remove-ssl-domain.sh
        if command -v dos2unix &> /dev/null; then
            dos2unix /home/bitnami/remove-ssl-domain.sh 2>/dev/null || true
        elif command -v sed &> /dev/null; then
            sed -i 's/\r$//' /home/bitnami/remove-ssl-domain.sh
        fi

        echo "Script permissions set and line endings fixed for both scripts"
EOSSH

    if [ $? -eq 0 ]; then
        print_success "Scripts configured successfully"
    else
        print_warning "Failed to set script permissions (non-critical)"
    fi
else
    print_warning "Failed to upload SSL domain management scripts (non-critical)"
fi
rm -f "$sftp_batch"

print_success "✅ Phase 10: Final deployment tasks completed"
end_phase "Phase 10: Final tasks"

# Final deployment summary
DEPLOY_TOTAL=$(( $(date +%s) - DEPLOY_START ))
echo ""
print_success "🎉 Deployment completed in $(format_duration $DEPLOY_TOTAL)"
echo ""
for i in "${!PHASE_NAMES[@]}"; do
    print_success "  ✅ ${PHASE_NAMES[$i]} — $(format_duration ${PHASE_DURATIONS[$i]})"
done
echo ""
print_status "Total deployment time: $(format_duration $DEPLOY_TOTAL)"

DEPLOY_STATUS="success"
