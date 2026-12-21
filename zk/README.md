# zk — additive layer

Runs beside the existing `za-*.sh` scripts. Reads the same `YYYYMMDD/`,
`YYYYMMDD-N/` (SD pull) and `YYYYMMDD_N/` (RTSP) trees; writes the same
`tmp/*.tmp` job files that `za-harau.sh` already consumes.

## Install

```sh
cd /var/www/html
cp zk.config.json.example zk.config.json     # edit cameras / subnet / creds
sudo python3 -m pip install Pillow           # optional: server-side motion scores
python3 -m zk init
```

### CGI

On Debian/Raspbian the executable cgi-bin is `/usr/lib/cgi-bin`:

```sh
sudo ln -s /var/www/html/cgi-bin/zk.cgi /usr/lib/cgi-bin/zk.cgi
```

### Permissions (fixes "attempt to write a readonly database")

The CGI runs as the web user (`www-data` on Debian). Two actions write: **Send**
(writes `tmp/*.tmp` and SQLite) and **Save heat map** (writes
`heatmap_dir/<cam>.json`). Viewing a manifest is read-only. The web user needs
write access to the SQLite file **and its directory**, to `tmp/`, and to the
heat-map directory:

```sh
sudo chown www-data:www-data /var/www/html/zk.sqlite3 /var/www/html
sudo chown -R www-data:www-data /var/www/html/tmp
sudo mkdir -p /var/www/html/heatmap
sudo chown -R www-data:www-data /var/www/html/heatmap
# or point sqlite_path / tmp_dir / heatmap_dir in zk.config.json at
# www-data-writable dirs
```

If you saw the readonly error simply *opening* the viewer: that was the
manifest GET trying to update the minute inventory as a side effect. That
write has been removed from the GET path; pull the latest `zk/manifest.py`
and `cgi-bin/zk.cgi`.

## Viewer

```
http://<host>/zk-viewer.html?d=YYYYMMDD&cam=N&h=HH
```

The page renders both sources for the hour (badges per minute, radio toggle to
flip the displayed copy). If `zk-score-HH.json` exists it is used directly and
the browser skips its own pixel diff. The header shows the active heat map and
links to the editor.

## Heat maps

A heat map is a per-camera list of rectangles and multipliers that decide how
much each part of the frame counts toward the motion score. The canonical file
is `heatmap_dir/<cam>.json`:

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

* `x`, `y`, `w`, `h` are percentages of the frame (0–100).
* `weight` and `base` are multipliers: `1` neutral, `10` ten times as
  sensitive, `0` ignore. `base` applies outside every region.
* Regions apply in array order and the **last match wins**, so a `0×` region
  can mask a corner inside a hot region.
* `zk/heat.py` rasterises this to one multiplier per 192×108 pixel;
  `zk-heat.js` is the browser mirror. `tests/test_heat.py` checks that both
  rasterisers and comparators agree.
* The same object may be embedded as `cameras.<id>.heatmap` in
  `zk.config.json`. It is used only when `heatmap_dir/<cam>.json` does not
  exist; the editor writes that file, so the file wins.

### Editor

```
http://<host>/zk-heat.html?cam=8
```

The viewer’s “heat” link opens the same page for the current camera/hour. Load
a frame (or use `?img=/path/to/frame.jpg` / the “Local image” button), drag to
create a region, drag its corners to resize, and set the weight. The overlay is
the actual rasterised map; the cursor read-out shows the effective weight.
Save posts to `cgi-bin/zk.cgi?a=heatmap&cam=N`; Export/Import work without the
CGI.

### API and CLI

```
GET  ?a=heatmap&cam=N            → {heatmap, summary, path}
GET  ?a=heatmap&cam=N&raster=1   → {w, h, data:[multipliers]}
POST ?a=heatmap&cam=N            → save a config (bare or {"heatmap": {...}})

python3 -m zk heatmap cam=8                       # show config + summary
python3 -m zk heatmap cam=8 at=30,30              # effective weight at a point
python3 -m zk heatmap cam=8 file=heat.json        # import a config
python3 -m zk heatmap cam=8 clear=1               # reset to neutral
```

Saving a heat map does not rewrite existing `zk-score-HH.json` files. Re-run
`python3 -m zk score d=YYYYMMDD cam=N` (or let the daemon rescore) for the
change to affect already-scored hours.

Legacy `data` maps from the old `za-miru.js` editor are still read (values are
divided by 100, so 100 is neutral). The old `modifier()` accidentally treated a
stored 0 as neutral; the new code honours it as 0× (ignore). The editor shows a
banner and replaces the legacy array with regions on the next save.

## Daemon

Replaces these crons:

* per-cam `za-mono-adv.sh` start/stop at 18:00 / 05:00 (cam 1 24h)
* hourly `za-toru.sh ... cron=1` per cam

Run in foreground:

```sh
cd /var/www/html && python3 -m zk daemon
```

or as a systemd unit:

```ini
# /etc/systemd/system/zk-daemon.service
[Unit]
Description=zk camera supervisor
After=network-online.target

[Service]
WorkingDirectory=/var/www/html
ExecStart=/usr/bin/python3 -m zk daemon
Restart=always
User=root

[Install]
WantedBy=multi-user.target
```

What it does each tick (`daemon.tick_seconds`):

1. For every camera, start/stop an `ffmpeg -f segment` RTSP recorder so it is
   running exactly during `cameras.<id>.schedule.rtsp`. Output goes to
   `YYYYMMDD_<cam>/HH/MM.mp4` (same as `za-mono-adv.sh`). The legacy
   `tmp/record-<cam>` flag is maintained, so `za-manage.sh stop` still works
   and the daemon will not start a second recorder if one already holds the
   flag.
2. At `daemon.rtsp_restart_hour:00`, cycle every recorder once.
3. `daemon.sd_pull_delay_minutes` after each hour rolls over, queue one
   `za-toru.sh scp=<octet> cam=N d=YYYYMMDD s=HH e=HH [m=y]` per camera whose
   `schedule.sd` includes that hour. The queue is **strictly sequential** so
   the 18:00–05:00 window never has N scp transfers competing with N
   recorders. After each pull it writes `zk-HH.json` and (if Pillow is
   installed) `zk-score-HH.json` under `nice(daemon.nice)`.
4. Hours that are RTSP-only (in `schedule.rtsp` but not `schedule.sd`) get a
   `post` job for manifest+score without a pull.

Per-hour job state is persisted in SQLite (`hour_job` table) so a daemon
restart does not re-pull completed hours.

### Per-camera RTSP credentials

`cameras.<id>.rtsp` overrides any field of the global `rtsp` block:

```json
"7": { "rtsp": { "username": "alt", "password": "…", "endpoint": "ch1" } }
```

## CLI

```
python3 -m zk init
python3 -m zk manifest d=20260413 cam=3 s=18 e=23
python3 -m zk score    d=20260413 cam=3 s=18 e=23
python3 -m zk status   d=20260413
python3 -m zk heatmap  cam=8 [file=heat.json|clear=1|at=X,Y]
python3 -m zk daemon   [dry=1] [once=1]
```
