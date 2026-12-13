#!/usr/bin/env bash
# Verify the production container without opening a host port.
set -euo pipefail
image=${1:?Provide a local image ID}
export SIGNING_KEY API_KEYS
SIGNING_KEY=$(openssl rand -hex 32)
API_KEYS=$(printf '{"user":"%s"}' "$(openssl rand -hex 32)")
id=$(docker run -d --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --pids-limit 128 \
  --tmpfs /tmp:rw,noexec,nosuid,nodev,size=128m,mode=1777 \
  --tmpfs /app/downloads:uid=1000,gid=1000,mode=0700 \
  -e SIGNING_KEY -e API_KEYS -e PORT=4010 "$image")
trap 'docker rm -f "$id" >/dev/null' EXIT
docker exec "$id" node -e 'if(process.getuid() === 0) process.exit(1)'
docker exec "$id" python3 -I src/offline.py python3 -c '
import socket
try:
    socket.socket()
except PermissionError:
    pass
else:
    raise SystemExit("Offline worker opened a socket")'
for attempt in {1..30}; do
  if docker exec "$id" node -e 'fetch("http://127.0.0.1:4010/ready").then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))'; then
    docker exec "$id" node scripts/cli.ts verify --mode docker --json
    exit 0
  fi
  sleep 2
done
echo "Container did not become ready" >&2
exit 1
