#!/bin/zsh
# Runs the Mac client against a private copy of Tools with an empty database.
# Sign-in is on, as it is on the live site. Build the server first: npm run build
set -e
cd "${0:A:h}/.."
DATA=$(mktemp -d); PORT=${PORT:-4399}
export TOOLS_DATA_DIR=$DATA TOOLS_SETUP_CODE=$(uuidgen) TOOLS_MUSIC_LOOKUP=off CHATTERBOX_API_SECRET= TOOLS_ORIGIN=http://127.0.0.1:$PORT
TOKEN=$(node src/server/cli.ts token "Mac app test")
HOST=127.0.0.1 PORT=$PORT node .output/server/index.mjs > "$DATA/server.log" 2>&1 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null; rm -rf "$DATA"' EXIT
for i in {1..50}; do curl -s -o /dev/null "http://127.0.0.1:$PORT/login" && break; sleep 0.1; done
cd mac
TOOLS_TEST_URL=http://127.0.0.1:$PORT TOOLS_TEST_TOKEN=$TOKEN cargo test --test real_server -- --ignored
