#!/bin/sh
# Prepares the local Forgejo for Dispatch. Safe to run on every `docker compose up`:
#   - creates the site admin (for people) and the dispatch-bot user (for Dispatch)
#   - creates the organization that owns project repositories, owned by the bot
#   - writes the bot's API token to /secrets/forgejo-token, keeping a token that still works
set -eu

# Started as root only to hand the shared secrets volume to the git user; the Forgejo CLI
# refuses to run as root.
if [ "$(id -u)" = "0" ]; then
  chown git:git /secrets
  exec su-exec git /bin/sh "$0" "$@"
fi

CONFIG=/data/gitea/conf/app.ini
TOKEN_FILE=/secrets/forgejo-token
BOT=dispatch-bot

forgejo_cli() {
  forgejo --config "$CONFIG" "$@"
}

ensure_user() {
  name=$1
  password=$2
  email=$3
  shift 3
  if forgejo_cli admin user list 2>/dev/null | awk 'NR > 1 { print $2 }' | grep -qx "$name"; then
    # The environment is the source of truth: a password changed there takes effect here.
    forgejo_cli admin user change-password --username "$name" --password "$password" \
      --must-change-password=false >/dev/null
    return 0
  fi
  forgejo_cli admin user create --username "$name" --password "$password" --email "$email" \
    --must-change-password=false "$@" >/dev/null
  echo "forgejo-init: created user $name"
}

ensure_user dispatch-admin "$FORGEJO_ADMIN_PASSWORD" admin@dispatch.local --admin
ensure_user "$BOT" "$FORGEJO_BOT_PASSWORD" bot@dispatch.local

token_works() {
  [ -s "$TOKEN_FILE" ] || return 1
  code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: token $(cat "$TOKEN_FILE")" "$FORGEJO_URL/api/v1/user")
  [ "$code" = "200" ]
}

if ! token_works; then
  response=$(curl -sf -u "$BOT:$FORGEJO_BOT_PASSWORD" -H 'Content-Type: application/json' \
    -X POST "$FORGEJO_URL/api/v1/users/$BOT/tokens" \
    -d "{\"name\":\"dispatch-$(date +%s)\",\"scopes\":[\"write:repository\",\"write:organization\",\"write:issue\",\"write:user\",\"write:misc\"]}")
  token=$(printf '%s' "$response" | sed -n 's/.*"sha1":"\([^"]*\)".*/\1/p')
  if [ -z "$token" ]; then
    echo "forgejo-init: could not create the bot token" >&2
    exit 1
  fi
  umask 022
  printf '%s' "$token" > "$TOKEN_FILE.tmp"
  mv "$TOKEN_FILE.tmp" "$TOKEN_FILE"
  echo "forgejo-init: wrote a new bot token"
fi

TOKEN=$(cat "$TOKEN_FILE")
code=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: token $TOKEN" "$FORGEJO_URL/api/v1/orgs/$FORGEJO_ORG")
if [ "$code" != "200" ]; then
  curl -sf -H "Authorization: token $TOKEN" -H 'Content-Type: application/json' \
    -X POST "$FORGEJO_URL/api/v1/orgs" \
    -d "{\"username\":\"$FORGEJO_ORG\",\"visibility\":\"private\"}" >/dev/null
  echo "forgejo-init: created organization $FORGEJO_ORG"
fi

# A runner registration token for the optional CI profile.
forgejo_cli actions generate-runner-token > /secrets/runner-token.tmp 2>/dev/null \
  && mv /secrets/runner-token.tmp /secrets/runner-token \
  || rm -f /secrets/runner-token.tmp

echo "forgejo-init: ready"
