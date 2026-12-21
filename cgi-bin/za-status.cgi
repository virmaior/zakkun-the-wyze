#!/bin/zsh
. /var/www/html/za-settings.sh
. "$cgi_bin/za-web-common.sh"


web_start

cd "$html_root"
. "$html_root/za-status.sh" mode=web
