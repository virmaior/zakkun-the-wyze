#!/bin/zsh
. /var/www/html/za-common.sh

	typeset -Z 3 -i x
	
	messages=()
	mismatch=0

	for cam in $test_cams
	do
		ip="$cam_subnet.${cam_ip_prefix}${cam}"
		message=$(wget -qO- "http://$ip/cgi-bin/status.cgi?test=recording" )
		if  [ -n "${lmessage+set}" ]; then
			if [[ "$message" != "$lmessage" ]]; then
		            ((mismatch++))
			fi 
		fi
	        messages+=("$cam - ${message//[$'\t\r\n ']}")
		lmessage="$message"



		m2=$(wget -qO- "http://$ip/cgi-bin/status.cgi?test=mount" | tr -d '\r\n' | sed 's/^ *//;s/ *$//')
                if [[ "$m2" == "NG" ]]; then
                        echo "Readonly Mount on Camera: $cam"
                fi

	done


	if [[ $mismatch -gt 0 ]]; then
		echo "at least one mismatch found"
		echo "Messages with mismatches:"
    		printf '%s\n' "${messages[@]}"
	else
		exit 0;
	fi

