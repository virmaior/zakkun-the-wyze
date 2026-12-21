#!/bin/zsh
# Site-specific settings for the za-* scripts.
# Loaded by za-common.sh so every script sees the same values.

# Host paths
html_root="/var/www/html"
tmp_dir="${html_root}/tmp"
log_dir="/var/log"
cgi_bin="/usr/lib/cgi-bin"
ffmpeg_bin="/usr/bin/ffmpeg"
zsh_bin="/bin/zsh"
proc_uptime="/proc/uptime"
prudynt_cfg="/etc/prudynt.cfg"

# Paths on the camera used by za-toru.sh's boa start command.
boa_conf="/usr/boa/boa.conf"
boa_tmp_conf="/tmp/boa.conf"
boa_bin="/usr/boa/boa"
boa_media="/media/mmc"

# Camera network. Camera N is at <cam_subnet>.<cam_ip_prefix><N>.
# za-toru.sh scp=N replaces the subnet's last octet with N.
cam_net_base="192.168"
cam_subnet="${cam_net_base}.9"
cam_ip_prefix="10"

# Cameras za-manage.sh starts, in start order (cam 1 last).
recorder_cams=(2 3 4 5 7 8 1)

# Cameras za-saiken.sh re-pulls from the SD cards.
saiken_cams=(1 2 3 4 5 7)

# Cameras test-cams.sh probes.
test_cams=(1 2 3 4 5)
