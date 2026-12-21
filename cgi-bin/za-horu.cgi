#!/bin/zsh
. /var/www/html/za-settings.sh
. "$cgi_bin/za-web-common.sh"

web_start

#echo $param

x=$(date +%s)

pi=${param["i"]}
d=${param["d"]}
h=${param["h"]}


echo $param

echo "pi $pi"
echo "d $d"
echo "h $h"


xaram=${pi//$'\n'/}
xaram=${xaram//$' '/}
xaram=${xaram//&gt;/>}



echo "$xaram" > "$tmp_dir/$d-$h-$x.tmp"

echo "saved to $d-$h-$x.tmp"

exit

cd "$html_root"
. "$html_root/za-horu.sh" mode=web


