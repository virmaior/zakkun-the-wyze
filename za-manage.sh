#!/bin/zsh
. /var/www/html/za-common.sh
cd "$html_root"
cwd=$(pwd)

waits="5"
sname="za-mono-adv.sh"

start_cam()
{
	"$zsh_bin" "$html_root/$sname" cam="$1" >> "$log_dir/cam${1}log" 2>&1 &
	sleep "$waits"
}

start_cams()
{
	for cam in $recorder_cams; do
		start_cam "$cam"
	done
}

stop_all()
{
	find "$tmp_dir/" -maxdepth 1 -name "record-*" -delete
}

case "$1" in
	start)
		start_cams
		;;
	stop)  stop_all
		;;

	restart)
		stop_all
		sleep "$waits"
		start_cams
		;;
	*)
		usage "{start|stop|restart}"
		;;
esac

exit 0
