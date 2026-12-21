#!/bin/bash
set -eu
# The plugin manager calls onStop before removing the plugin. No global
# services, mixer settings, or ALSA configuration are changed by this plugin.
echo 'Qobuz Connect Community uninstalled'
echo 'pluginuninstallend'
