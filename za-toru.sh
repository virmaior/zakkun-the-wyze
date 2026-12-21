#!/bin/zsh
. /var/www/html/za-common.sh

typeset -Z 2 -i minhour=00
typeset -Z 2 -i maxhour=23


for ARGUMENT in "$@"
do

    KEY=$(echo $ARGUMENT | cut -f1 -d=)
    VALUE=$(echo $ARGUMENT | cut -f2 -d=)   

    case "$KEY" in
	d)			day=${VALUE} ;;
	s)    		minhour=${VALUE} ;;
	e)			maxhour=${VALUE} ;;
	m)			miru=${VALUE} ;;
	cron)		cron=${VALUE} ;;
	ip)			wyzeip=${VALUE}} ;;
	cam)		cam=${VALUE} ;;
	skip)		skip=${VALUE} ;;
	scp)		scp=${VALUE} ;;
	*)   
    esac    

done

if [ -n "$scp" ] 
then
	netmask="$cam_net_base.$scp"
	echo "working in $netmask"
fi

if [ -n "$cron" ]
then
	day=$(datediff -v-1H %Y%m%d ) 
	minhour=$(datediff -v-1H %H)
	maxhour=$(datediff -v-1H %H)
	miru=yes
fi

if [ -n "$day" ]
then
	echo "Ran with parameter d=$day "
else
	echo "no parameter given - assuming yesterday"
	day=$(datediff -v-1d %Y%m%d ) 
	if [ -d "$day" ]; then
    		echo "Directory exists $day -- aborting run"
    		exit 
	fi
fi

echo $day " from " $minhour " to " $maxhour
cpath="mnt/mmcblk0p1"

if [ -n "$cam" ] 
then
	echo "running on camera $cam"
	tgdir="$day-$cam"
	wyzeip="$netmask.${cam_ip_prefix}${cam}"
else
	wyzeip="$netmask.${cam_ip_prefix}1"
	tgdir="$day"
fi

mkdir "$tgdir"
cd "$tgdir"

echo "camera ip is $wyzeip"

function start_wyze_boa
{
 (printf '%s\r\n\r\n' "$uname"; sleep 5; printf '%s\r\n' "$pword"; sleep 5; printf 'cp %s %s\r\n' "$boa_conf" "$boa_tmp_conf"; sleep 5; printf '%s %s \r\n' "$boa_bin" "$boa_media") |   nc -vDt4 $wyzeip 23 -i1
}


function hour_toru
{
	typeset -Z 2 -i hourp=$1

	echo "hour : " $hourp

	[[ -d $hourp ]] || mkdir $hourp

  	cd $hourp
	curl -O  http://$wyzeip"/SDPath/record/"$day/$hourp"/[00-59].mp4" 
	cd ..
}

function hour_toru2
{
        typeset -Z 2 -i hourp=$1
        echo "hour: " $hourp
        [[ -d $hourp ]] || mkdir $hourp
        cd $hourp
	#echo "root@"$wyzeip"/$cpath/record/"$day/$hourp"/*.mp4"
        scp -r -O  "root@"$wyzeip":/$cpath/record/"$day/$hourp"/*.mp4"  "."
	cd ..
}

if [ -n "$skip"]; then
	exit 
fi

typeset -Z 2 -i minp

if [ -n "$cam" ]
then
	camstring='cam='$cam
fi

for ((hour =$minhour; hour <= $maxhour; hour++)) 
do
	toru_id=$(queue_job "now" "toru" "d=$day s=$hour e=$hour $camstring" "started" )
	if [ -n "$miru" ] 
	then
		echo "queuing miru"
		miru_id=$(queue_job "slow" "miru" "d=$day s=$hour e=$hour $camstring" "queued" "$toru_id")
	fi

	if [ -n "$scp" ] 
	then
		hour_toru2 $hour
	else	 
		hour_toru $hour	
	fi
	$(update_job_status "$toru_id" 'done')
done

cd ..
