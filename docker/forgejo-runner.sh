#!/bin/sh
# Registers a Forgejo Actions runner once, then runs it. Jobs run directly in this container
# ("host" label), which is enough for the checks a local project defines.
set -eu
cd /data
if [ ! -s .runner ]; then
  forgejo-runner register --no-interactive \
    --instance "$FORGEJO_URL" \
    --token "$(cat /secrets/runner-token)" \
    --name dispatch-local-runner \
    --labels host:host
fi
exec forgejo-runner daemon
