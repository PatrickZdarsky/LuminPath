#!/bin/sh
set -eu

# The Supervisor mounts /data read/write. Only the application's private
# directory is writable by the unprivileged Node.js process.
mkdir -p "$LUMINPATH_DATA_DIR"
chown -R node:node "$LUMINPATH_DATA_DIR"
chmod 700 "$LUMINPATH_DATA_DIR"
if ! su-exec node test -x /data; then
  chgrp node /data
  chmod g+x /data
fi
exec su-exec node node /app/server.js
