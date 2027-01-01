#!/bin/bash

# Shared by deploy.sh and the deploy.sh inside each project. Source it after defining the print_* functions.

# Server paths are used unquoted in remote "rm -rf" commands, so a space or wildcard could
# delete the wrong files. Reject those before building or connecting. The value is not
# printed because it may be a CI secret.
validate_deploy_path() {
    local name=$1 value=$2 problem=""
    case "$value" in
        *$'\n'*|*$'\r'*)             problem="contains a line break" ;;
        *[[:space:]]*)               problem="contains a space or tab (check the start and end too)" ;;
        *\"*|*\'*)                   problem="contains quote marks" ;;
        *[*?[]*)                     problem="contains a wildcard" ;;
        *=*)                         problem="contains '=' (use only the path, not NAME=path)" ;;
        *[!A-Za-z0-9._/-]*)          problem="contains an unsupported character" ;;
        */../*|../*|*/..|..|.|./|/)  problem="is not a specific directory" ;;
    esac
    if [ -n "$problem" ]; then
        print_error "$name $problem"
        return 1
    fi
}

# Usage: require_valid_deploy_paths BACKEND_DEPLOY_PATH ... (variable names, not values)
require_valid_deploy_paths() {
    local path_var errors=0
    for path_var in "$@"; do
        validate_deploy_path "$path_var" "${!path_var}" || errors=$((errors+1))
    done
    if [ $errors -gt 0 ]; then
        print_error "Fix the path(s) above in deploy.config or the GitHub secrets. Nothing was changed on the server."
        exit 1
    fi
}

# Upload the scripts that the API runs over SSH to add and remove certificate domains, so they
# always match the deployed API. Usage: upload_ssl_scripts <repository root>
# Each one is replaced in a single step, in case the API is running it at that moment.
upload_ssl_scripts() {
    print_status "Uploading SSL domain management scripts..."
    if tar czf - -C "$1/scripts" add-ssl-domain.sh remove-ssl-domain.sh | \
        ssh -i "$SFTP_KEY_PATH" -o StrictHostKeyChecking=no "$SFTP_USER@$PRODUCTION_HOST" \
            'set -e; cd /home/bitnami; t=$(mktemp -d ./.ssl-scripts.XXXXXX); trap "rm -rf $t" EXIT
            tar xzf - -C "$t"; sed -i "s/\r\$//" "$t"/*.sh; chmod 755 "$t"/*.sh
            mv -f "$t/add-ssl-domain.sh" "$t/remove-ssl-domain.sh" .'; then
        print_success "SSL domain management scripts uploaded"
    else
        print_error "Failed to upload the SSL domain management scripts. The API can't add or remove certificate domains reliably until they match it."
        return 1
    fi
}
