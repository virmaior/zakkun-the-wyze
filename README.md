# zakkun-the-wyze

This project has scripts that I've been using to automate video archiving on my wyze v3 camera. 

My wife and I bought a Wyze v3 to figure out what our flying squirrel (Zaccheus) is doing at night and just to keep records of him. The starlight sensor and night vision combined are some awesome features, but the ability to playback video in the application is dismal. Moreover, without subscribing, you're limited to rather short clips. (I haven't used the app in years because I look at the JPEG feeds on page).

# Project Goal

On its simplest level my goal is to automate the process of archiving footage by putting as many steps as possible into automation.

# Prerequisites

This assumes you either have any of the following:
1. wyzehacks running on your WyzeCam [wyzeHacks](https://github.com/HclX/WyzeHacks) and boa for file download.
2. wz_mini_hacks [https://github.com/gtxaspec/wz_mini_hacks/] running
3. Atomcam_tools [https://github.com/mnakada/atomcam_tools] running
4. thingino [https://thingino.com] running

This primarily impacts the downloading of images from the cameras. Processing assumes minutewise files.

# Current Features

As of 2026-04-13, it has the following:
* Script to download from Wyze V3's SD card to a computer (za-toru.sh ) for either wyze_hacks or wz_mini_hacks
* Produce screenshots and display the screenshots in HTML pages to identify activity (za-miru.sh )
* Identify and label video parts with activity (open in Brave, mark using clicking , dynamic cropping using percentages, then copy the "generate ranges" output to a string and send to za-horu.sh )
* Aggreggate continguous 1 minute clips that have activity using ffmpeg based on the file from za-miru (za-horu.sh )
* support for multiple cameras (it assumes their ip addresses are 101 , cam=2 is 102 , cam=3 is 103 ...
* display marked video form multiple cameras in an expandable bottom timeline so that footage can be lined up.
* support for cron style hourly running
* added code to send the minutes you want to the server (rather than copy/paste) and the cron (za-harau.sh ) to download it.
* support for Thingino paths
* histogram to show frame by frame differences using JavaScript
* per-camera heat maps: draw regions on a real frame and set how much each
  area counts toward the motion score (see “Heat maps” below)

(とる means "to take" in Japanese and can refer both to (a) taking a picture　撮る, (b) taking an object　取る, and (c) taking food 採る ; みる means "to see" or "to watch"; ほる means "to bury" 掘る. These are all very good activities for a flying squirrel)

# Parameters

for za-toru.sh and za-miru.sh  
1. d=20210708  - d sets the date in question
2. s=0 - s sets the start hour
3. e=12  e sets the end hour
4. cam= sets the camera number (if not specificed assume 1)

for za-toru.sh 
1. cron = run for the previous hour
2. m = add za-miru for the same hour
3. scp = will tell the system that you are using **wz_mini_hacks** and what subnet inside of 192.168 you are using for your cameras.

for za-miru.sh
1. capcount = set the number of screen captures per minute 
2. skipcap = skip doing the screen captures
3. skiphtml = skip making html pages to show the screen captures


# Video Identification and Screenshot Browser (za-miru.sh)


Different attempts (za-cap9.sh ):
1. watch the video in accelerated form --> *Still takes quite a bit of time*
2. use DVRscan (See for instance https://askubuntu.com/questions/422341/how-can-i-detect-motion-in-a-long-mostly-dull-video ) --> *Processing the video (at least on my computer) was about on par with real time and I had to (a) check the video afterwards anyway to make sure the motion was relevant and (b) patch together motion sections again to have it in mkv.
3. making screenshots using ffmpeg and scrolling through them myself. --> *Making the screenshots seems to be somewhat time-consuming as well (10x real time on my computer), but visually inspecting the screenshots seems to be the fastest way to decide content.
4. zacaps7.sh - screenshots accomplished much more quickly by using ffmpeg and picking neareast iframes (for 3 screenshots, this works out to near 00 , 20, and 40).
5. zacaps8.sh - uses map funciton to call ffmpeg only 1x per file
6. za-cap9.sh - same as 8 but with some ability to change number of screenshots
7. integrated functionality into za-miru.sh (no more separate za-cap9.sh)


# Aggregating / Saving the Videos
for za-horu.sh
1. sudo zsh za-horu.sh  i="h:00;c:3>d:20241011;h:00;c:3;s:00;e:00;l:emk_lava,d:20241011;h:00;c:3;s:02;e:03;l:emk_lava_branch,d:20241011;h:00;c:3;s:08;e:08;l:emk_lava,d:20241011;h:00;c:3;s:14;e:14;l:emk_topshelf_ladder,d:20241011;h:00;c:3;s:16;e:17;l:emk_lava,d:20241011;h:00;c:3;s:19;e:19;l:emk_ladder,d:20241011;h:00;c:3;s:21;e:21;l:emk_what,d:20241011;h:00;c:3;s:23;e:26;l:emk_topshelf,d:20241011;h:00;c:3;s:47;e:48;l:emk_ladderVh:00;c:5>d:20241011;h:00;c:5;s:00;e:14;l:emk_pouch,d:20241011;h:00;c:5;s:16;e:16;l:emk_ledge,d:20241011;h:00;c:5;s:18;e:21;l:emk_pouch,d:20241011;h:00;c:5;s:28;e:30;l:emk_pouch_ledge,d:20241011;h:00;c:5;s:34;e:37;l:emk_pouch,d:20241011;h:00;c:5;s:45;e:53;l:emk_pouch_hammock,d:20241011;h:00;c:5;s:59;e:59;l:emk_pouchVh:00;c:7>d:20241011;h:00;c:7;s:02;e:03;l:emk_garigari,d:20241011;h:00;c:7;s:05;e:06;l:emk_topdowel,d:20241011;h:00;c:7;s:14;e:16;l:emk_what,d:20241011;h:00;c:7;s:18;e:20;l:emk_wall,d:20241011;h:00;c:7;s:22;e:31;l:emk_ladder_wallV"


(in prior code a separate d= option was used on the main line). This has been switched to using it INSIDE of the entries -- allowing spanning of multiple days.

the input parameter internally splits into two based on >

First part:
1. h = hour
2. c = camera

Second part:
1. d=date
2. h=hour
3. s=start minute
4. e=end minute
5. l=label
6. c=camera


za-horu.sh takes the output from the HTML page selections and use that to make the aggregate clips.

It is now colorized and shows a bit of feedback.

# cgi-bin/za-horu.cgi

This can create a file in `/var/www/html/tmp` that ends in .tmp and contains the data from za-miru.sh

# za-harau.sh

This will take all of the `/var/www/html/tmp` files and run them through za-horu.sh . After it runs a file, it will change the extension to .done

# za-status.sh and /cgi-bin/za-status.cgi

This will provide information about how many days still need to be processed, digested, etc. (this is colorized in both HTML and command line).

# test-cams.sh

Wyze cameras often lose the date/time and configs or reboot . This checks to make sure all the cameras think it is the same time and are recording (requires functionality in wz_mini_hacks)

# Cgi-bin and Debian / Raspbian 

The default directory is not able to run cgi-bin code in these distributions. Instead, the cgi-bin files need to go to `/usr/lib/cgi-bin`

# Histogram

Using JavaScript canvas functionality the za-miru.js code now shrinks down the images and lowers their quality in the background to compare them. By shrinking them and lowering the quality, the amount of noise is going to down. It then makes an array of these and uses the second-largest value to determine a histogram threshold. This will let the end user find places where the image has changed between frames. (The histogram functionality assumes 4 images / minute).
The 1/9th section of the image with the highest difference is overlayed in semi-transparent blue.

# Heat maps (motion sensitivity)

By default every pixel counts equally when frames are compared. A heat map
lets a camera say “this part of the frame matters more” (or less). The weight
is a multiplier applied to each pixel's RGB difference before the motion score
is summed:

```
score contribution = (|ΔR| + |ΔG| + |ΔB|) × weight
```

A weight of `1` is neutral, `10` is ten times as sensitive, and `0` ignores
the area. Regions are rectangles in percentages of the frame, so they mean the
same thing at any capture resolution. They are applied in order and the
**last region wins** where they overlap — which lets you put a `0×` “ignore”
hole inside a hot region.

Example: camera 8, a region starting 20% from the left and 20% from the top,
30% wide and 30% tall, ten times as sensitive as the bottom-left corner:

```json
{
  "version": 1,
  "w": 192, "h": 108,
  "base": 1.0,
  "regions": [
    {"label": "squirrel shelf", "x": 20, "y": 20, "w": 30, "h": 30,
     "weight": 10.0}
  ]
}
```

Saved as `heatmap_dir/<cam>.json` (default `/var/www/html/heatmap/8.json`).
`base` is the weight for pixels no region covers.

## Editor

Open `zk-heat.html?cam=8` (the “heat” link in the viewer header does this for
the current camera). The page loads a real screenshot from the archive, lets
you drag out regions, drag their corners to resize, and set a weight (there are
`ignore / 1× / 2× / 10×` presets). The green/red overlay is the actual
rasterised map used by the scorer; the cursor read-out shows the effective
weight at a point. Save writes the JSON through `cgi-bin/zk.cgi`.

`?img=/path/to/frame.jpg` uses an explicit image instead of the archive, and
the “Local image” button does the same from disk. Export/Import move the JSON
in and out without the CGI.

## Where it is applied

* Server scoring (`python3 -m zk score` / the daemon) uses `zk/heat.py`.
* The browser fallback (`zk-viewer.js`) uses the mirror in `zk-heat.js` and
  `zk-motion.js`.
* Both rasterisers and comparators are checked against each other in
  `tests/test_heat.py` (run with `python3 -m unittest discover -s tests -v`).

Changing a heat map only affects *new* scores. Re-run the score for old hours
(`python3 -m zk score d=YYYYMMDD cam=N`) or let the daemon rescore them.

Legacy pixel maps written by the old `za-miru.js` editor (the browser
`camMap<cam>` localStorage entry or `heatmap_dir/<cam>.json` with a `data`
array) are still read; the editor will show a banner and offer to replace them
with regions on the next save.


 

# General Limitations

This system has no warranty of any kind. My expertise in bash scripting is rather poor, and I haven't tested this on any systems but my own.
