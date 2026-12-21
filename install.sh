#!/bin/bash
set -eu
PLUGIN_DIR=/data/plugins/music_service/qobuz_connect
chmod 0755 "$PLUGIN_DIR/bin/volumio-qobuz-receiver"
test -x "$PLUGIN_DIR/bin/volumio-qobuz-receiver"
LIBRARIES=$(ldd "$PLUGIN_DIR/bin/volumio-qobuz-receiver")
if printf '%s\n' "$LIBRARIES" | grep -q 'not found'; then
  echo 'Missing runtime libraries; installation failed.'
  exit 1
fi
python3 "$PLUGIN_DIR/queue-support.py" install
echo 'Qobuz Connect Community installed'
echo 'plugininstallend'
