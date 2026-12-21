#!/bin/bash
set -eu
# The plugin manager calls onStop before removing the plugin. No global
# services, mixer settings, or ALSA configuration are changed by this plugin.
python3 /data/plugins/music_service/qobuz_connect/queue-support.py restore
echo 'Qobuz Connect Community uninstalled'
echo 'pluginuninstallend'
