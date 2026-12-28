"""
holai camera detector — the detection container.

Per camera one capture thread keeps the newest frame; a rate-limited
inference loop runs the YOLO model (CAMERAS_MODEL, default yolov8n.pt; an
EdgeTPU-compiled *.tflite is auto-selected by ultralytics, see Dockerfile).
On a detection (cooldown per camera) a full event recording + snapshot go
into
/media, uploads them to the configured destinations (Google Drive service
account / FTP / S3-compatible) and reports the event to the holai core
(`/ingest`), which pushes a notify to the home phones.

The core is the source of truth: it pushes the whole desired state (cameras,
retentionDays, storage credentials) via POST /config at every admin change —
no restart needed. JWT auth both ways from the shared JWT_SECRET.
"""

import json
import logging
import os
import re
import shutil
import subprocess
import threading
import time

import numpy as np
from datetime import datetime, timezone
from ftplib import FTP
from pathlib import Path

import cv2
import jwt
import requests
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response, StreamingResponse, FileResponse
from ultralytics import YOLO

LOG = logging.getLogger("cameras")
logging.basicConfig(
    level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s"
)

MEDIA = Path(os.environ.get("MEDIA_DIR", "/media"))
CAMERAS_SECRET = os.environ.get("CAMERAS_SECRET", "")
CORE_URL = os.environ.get("CAMERAS_CORE_URL", "http://core:8080").rstrip("/")
INGEST_URL = f"{CORE_URL}/api/v1/plugins/cameras/ingest"
# a sustained movement is capped so a parked-in-view mover cannot record
# forever; within the cap the clip covers the WHOLE movement episode —
# from the first proven step until the object stops (EVENT_GRACE of
# nothing seen) or leaves the frame
MAX_EVENT_SECONDS = float(os.environ.get("CAMERAS_MAX_CLIP_SECONDS", "300"))
DETECT_INTERVAL = float(os.environ.get("CAMERAS_DETECT_INTERVAL", "0.5"))
COOLDOWN = float(os.environ.get("CAMERAS_COOLDOWN", "30"))
# how long an open event survives with NO detected object before it is
# closed: short detection gaps (occlusion, motion blur, a turned back,
# a score dip below `precision`) must not chop the recording — the clip
# covers the whole stay of the object, not just unmotivated fragments
EVENT_GRACE = float(os.environ.get("CAMERAS_EVENT_GRACE", "5"))
MODEL_NAME = os.environ.get("CAMERAS_MODEL", "yolov8n.pt")
# object tracking across frames (ByteTrack by default, BoT-SORT optional):
# one physical object = one event, track ids ride along in the clip metadata;
# "none" restores the pure per-frame detector
TRACKER = os.environ.get("CAMERAS_TRACKER", "bytetrack").strip().lower()
if TRACKER not in ("bytetrack", "botsort", "none"):
    TRACKER = "bytetrack"
# a track id unseen for this long can trigger a new event again (ids churn
# after occlusions — the object leaving and returning is a new visit)
TRACK_TTL = float(os.environ.get("CAMERAS_TRACK_TTL", "60"))
# how far a box must travel between two samples (fraction of the frame
# diagonal) to count as MOVING — with ignoreStatic on, a parked car never
# crosses it, a walking person does within one DETECT_INTERVAL step
MOTION_MIN = float(os.environ.get("CAMERAS_MOTION_MIN", "0.01"))
# ...AND a fraction of the BOX'S OWN diagonal: night-IR/codec jitter on a
# BIG static box (a parked pickup) wobbles its center by a few percent of
# the frame — but never a tenth of the box's own size; a real mover
# crosses both easily
MOTION_BOX = float(os.environ.get("CAMERAS_MOTION_BOX", "0.12"))
# the tracker needs a few samples to settle after the stream (re)connects —
# early id churn can make a parked object look like it jumped; events do
# not open during this window
WARMUP = float(os.environ.get("CAMERAS_WARMUP", "10"))
# a camera unreachable for longer than this gets ONE offline notification
# (phones + audit log) and one more when it is back — flapping short gaps
# (a camera reboot takes ~30 s) stay silent
OFFLINE_NOTIFY_AFTER = float(os.environ.get("CAMERAS_OFFLINE_NOTIFY_MINUTES", "5")) * 60
# detector weights can be switched at runtime (core pushes `settings.model`);
# the env value is the fallback/default
MODEL_RE = re.compile(r"[A-Za-z0-9._-]+\.(pt|tflite)$")

app = FastAPI(title="holai camera detector")

_state = {
    "cameras": {},  # camId -> {id, name, rtsp}
    "retentionDays": 90,
    "storage": {},
    "settings": {
        "precision": 25.0,
        "detectTime": 0.0,
        "minArea": 0.3,
        "ignoreStatic": True,
        "persist": 0.0,
    },
    "threads": {},  # camId -> Thread
    "latest": {},  # camId -> {frame, lock}
    "camStop": {},  # camId -> Event (stops that camera's loop)
    "model": None,
    "model_fail": None,
    "model_name": os.environ.get("CAMERAS_MODEL", "yolov8n.pt"),
    "driveFolders": {},  # ("name", parent) -> resolved folder id
}
# uploaded cloud objects registered for the retention sweep: kind -> key -> (stamp, delete fn)
_cloud_index = {}
_cloud_lock = threading.Lock()


# ------------------------------------------------------------------------ auth
def make_machine_token():
    """Same shared secret as the core: a short-lived machine identity, both ways."""
    now = int(time.time())
    return jwt.encode(
        {
            "sub": "cameras-worker",
            "username": "cameras-worker",
            "role": "admin",
            "iat": now,
            "exp": now + 600,
        },
        CAMERAS_SECRET,
        algorithm="HS256",
    )


def require_auth(req: Request):
    token = (req.headers.get("authorization") or "").removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(status_code=401, detail="missing machine token")
    try:
        jwt.decode(token, CAMERAS_SECRET, algorithms=["HS256"])
    except Exception as err:
        raise HTTPException(status_code=401, detail=f"invalid machine token: {err}")


# ----------------------------------------------------------------- destinations
# Local buffering (settings.bufferLocal, ON by default): a failed
# external upload keeps the file local AND retries it automatically as soon as
# the storage is reachable again; every failure/recovery is reported to the
# core audit log as an INCIDENT. Retention is the hard cap even for buffered
# files — a file older than the retention period is dropped with an incident.


def _buffer_file():
    return MEDIA / "buffer.json"


def _buffer_load():
    try:
        return json.loads(_buffer_file().read_text(encoding="utf-8"))
    except Exception:
        return {}


def _buffer_save(idx):
    try:
        tmp = _buffer_file().with_suffix(".tmp")
        tmp.write_text(json.dumps(idx, ensure_ascii=False, indent=1), encoding="utf-8")
        tmp.replace(_buffer_file())
    except Exception as err:
        LOG.warning("buffer index write failed: %s", err)


def buffer_add(path: Path, cam_id: str, kind: str, err: Exception):
    idx = _buffer_load()
    entry = idx.setdefault(path.name, {"camId": cam_id, "files": {}})
    entry["files"][kind] = {"added": time.time(), "error": str(err)[:120]}
    _buffer_save(idx)
    report_incident(
        f"cameras: upload of {path.name} to {kind} failed — buffered locally, "
        f"retry scheduled ({err})"
    )


def buffer_pop(path: Path, kind: str, note: str):
    idx = _buffer_load()
    entry = idx.get(path.name)
    if not entry:
        return
    entry["files"].pop(kind, None)
    if not entry["files"]:
        idx.pop(path.name, None)
    _buffer_save(idx)
    report_incident(f"cameras: buffered {path.name} {note}")


def report_incident(text):
    """Audit-log an incident on the core (append-only, worker machine identity)."""
    LOG.warning("INCIDENT %s", text)
    try:
        requests.post(
            f"{CORE_URL}/api/v1/plugins/cameras/incident",
            json={"text": text},
            headers={"authorization": f"Bearer {make_machine_token()}"},
            timeout=10,
        ).raise_for_status()
    except Exception as err:
        LOG.error("incident report to core failed: %s", err)


def report_camera_status(cam, state):
    """Tell the core a camera went offline (RTSP unreachable for a while) or
    came back — the core pushes the notification to the home phones."""
    LOG.warning("CAMERA %s: %s", state.upper(), cam.get("name"))
    try:
        requests.post(
            f"{CORE_URL}/api/v1/plugins/cameras/camera-status",
            json={"camId": cam.get("id"), "state": state},
            headers={"authorization": f"Bearer {make_machine_token()}"},
            timeout=10,
        ).raise_for_status()
    except Exception as err:
        LOG.error("camera-status report to core failed: %s", err)


def buffer_flush():
    """Every 2 min: retry buffered uploads; the configured destination being
    reachable again flushes the local queue. Retention applies. Files
    buffered past the retention window are DROPPED (incident)."""
    while not threading.Event().wait(120):
        try:
            storage = {
                k: v
                for k, v in _state["storage"].items()
                if v and k != "buffer" and k in _UPLOADERS
            }
            days = max(1, int(_state["retentionDays"]))
            cutoff = time.time() - days * 86400
            idx = _buffer_load()
            changed = False
            for fname, entry in list(idx.items()):
                fpath = MEDIA / Path(entry["camId"]).name / Path(fname).name
                if not fpath.is_file():
                    idx.pop(fname, None)
                    changed = True
                    continue
                if fpath.stat().st_mtime < cutoff:
                    fpath.unlink()
                    idx.pop(fname, None)
                    changed = True
                    report_incident(
                        f"cameras: buffered {fname} dropped by retention (never uploaded)"
                    )
                    continue
                for kind in list(entry["files"]):
                    if kind not in storage:
                        # destination was removed from the settings — the
                        # pending upload is cancelled; the file stays local
                        # (retention applies from now on)
                        entry["files"].pop(kind, None)
                        changed = True
                        LOG.info(
                            "buffer: destination %s removed — %s stays local",
                            kind,
                            fname,
                        )
                        report_incident(
                            f"cameras: destination {kind} removed — buffered {fname} stays local (retention applies)"
                        )
                        continue
                    try:
                        _UPLOADERS[kind](fpath, _state["storage"])
                        entry["files"].pop(kind, None)
                        changed = True
                        LOG.info("buffer flushed: %s → %s", fname, kind)
                        report_incident(
                            f"cameras: storage reachable again — buffered {fname} uploaded to {kind}"
                        )
                    except Exception as err:
                        entry["files"][kind]["error"] = str(err)[:120]
                        changed = True
                if not entry["files"]:
                    idx.pop(fname, None)
            if changed:
                _buffer_save(idx)
        except Exception as err:
            LOG.error("buffer flush failed: %s", err)


def _gdrive_service(storage):
    """Drive service from either the OAuth account (the same Connect
    button family as google_docs — refresh token + client creds) or the legacy
    pasted service-account JSON."""
    from googleapiclient.discovery import build

    conf = storage["drive"]
    if conf.get("mode") == "oauth" and conf.get("refreshToken"):
        from google.oauth2.credentials import Credentials

        creds = Credentials(
            token=None,
            refresh_token=conf["refreshToken"],
            client_id=conf["clientId"],
            client_secret=conf["clientSecret"],
            token_uri="https://oauth2.googleapis.com/token",
            scopes=["https://www.googleapis.com/auth/drive"],
        )
    else:
        from google.oauth2.service_account import Credentials

        creds = Credentials.from_service_account_info(
            json.loads(conf["serviceAccountJson"]),
            scopes=["https://www.googleapis.com/auth/drive.file"],
        )
    return build("drive", "v3", credentials=creds, cache_discovery=False, num_retries=2)


def _drive_folder_id(service, conf):
    """Resolve the upload folder: the configured FOLDER NAME wins —
    it is found (or created) inside the account, nested in the pinned
    folderId when set; without a name the legacy folder id is used."""
    name = (conf.get("folderName") or "").strip()
    if not name:
        return conf.get("folderId") or None
    parent = conf.get("folderId") or None
    key = (name.lower(), parent)
    if key in _state["driveFolders"]:
        return _state["driveFolders"][key]

    def quote(s):
        return str(s).replace("'", r"\'")

    q = f"name = '{quote(name)}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
    if parent:
        q += f" and '{parent}' in parents"
    res = service.files().list(q=q, fields="files(id)", pageSize=5).execute()
    items = res.get("files", [])
    if items:
        fid = items[0]["id"]
    else:
        body = {"name": name, "mimeType": "application/vnd.google-apps.folder"}
        if parent:
            body["parents"] = [parent]
        fid = service.files().create(body=body, fields="id").execute()["id"]
    _state["driveFolders"][key] = fid
    return fid


def upload_gdrive(path: Path, storage):
    from googleapiclient.http import MediaFileUpload

    service = _gdrive_service(storage)
    config = storage["drive"]
    meta = {"name": path.name}
    parent = _drive_folder_id(service, config)
    if parent:
        meta["parents"] = [parent]
    file = (
        service.files()
        .create(body=meta, media_body=MediaFileUpload(str(path)), fields="id")
        .execute()
    )
    register_for_retention(
        "drive",
        file["id"],
        path.name,
        lambda: _gdrive_service(storage).files().delete(fileId=file["id"]).execute(),
    )


def upload_ftp(path: Path, storage):
    conf = storage["ftp"]
    dest = (conf.get("dir") or "").rstrip("/")
    with FTP(conf["host"], conf.get("user"), conf.get("password"), timeout=30) as ftp:
        if dest:
            try:
                ftp.cwd(dest)
            except Exception:
                try:
                    ftp.mkd(dest)
                    ftp.cwd(dest)
                except Exception as err:
                    raise RuntimeError(f"ftp dir '{dest}' unusable: {err}")
        with open(path, "rb") as f:
            ftp.storbinary(f"STOR {path.name}", f)
    target = f"{dest}/{path.name}".lstrip("/")
    register_for_retention("ftp", target, path.name, lambda: _ftp_delete(conf, target))


def _ftp_delete(conf, target):
    with FTP(conf["host"], conf.get("user"), conf.get("password"), timeout=30) as ftp:
        ftp.delete(target)


def upload_s3(path: Path, storage):
    import boto3
    from botocore.client import Config

    conf = storage["s3"]
    s3 = boto3.client(
        "s3",
        endpoint_url=conf.get("endpoint") or None,
        region_name=conf.get("region") or "us-east-1",
        aws_access_key_id=conf["accessKey"],
        aws_secret_access_key=conf["secretKey"],
        config=Config(
            signature_version="s3v4",
            connect_timeout=15,
            read_timeout=120,
            retries={"max_attempts": 2},
        ),
    )
    key = (conf.get("prefix") or "").strip().strip("/")
    key = f"{key}/{path.name}" if key else path.name
    s3.upload_file(str(path), conf["bucket"], key)
    register_for_retention(
        "s3",
        key,
        path.name,
        lambda: s3.delete_object(Bucket=conf["bucket"], Key=key),
    )


_UPLOADERS = {"drive": upload_gdrive, "ftp": upload_ftp, "s3": upload_s3}


def register_for_retention(kind, key, stamp, fn):
    """An uploaded object joins the retention sweep (deletes after N days)."""
    with _cloud_lock:
        _cloud_index.setdefault(kind, {})[key] = (stamp, fn)


# -------------------------------------------------------------------- detection
def load_model():
    if _state["model"] is not None or _state["model_fail"] is not None:
        return _state["model"]
    try:
        LOG.info(
            "loading detection model %s (first start may download it)…",
            _state["model_name"],
        )
        _state["model"] = YOLO(_state["model_name"])
        _state["model_fail"] = None
        LOG.info("detection model ready (%s)", _state["model_name"])
    except Exception as err:
        _state["model_fail"] = str(err)
        LOG.error("model load failed: %s", err)
    return _state["model"]


def labels(model, idx):
    try:
        return model.names[int(idx)]
    except Exception:
        return "object"


def start_recorder(rtsp, path: Path):
    """Event recorder: an ffmpeg child writing the camera stream into a
    Matroska file with `-c copy` — audio (e.g. RTSP pcm_alaw) survives and
    the clip duration is EXACTLY the wall-clock window (unlike OpenCV
    frame-buffering whose effective read rate made clips slow-motion).
    Returns the process, or None when ffmpeg is unavailable — camera_loop
    then falls back to the legacy OpenCV recorder."""
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None
    try:
        return subprocess.Popen(
            [
                exe,
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-rtsp_transport",
                "tcp",
                "-use_wallclock_as_timestamps",
                "1",
                "-i",
                rtsp,
                "-map",
                "0",
                "-c",
                "copy",
                "-f",
                "matroska",
                "-t",
                str(MAX_EVENT_SECONDS),
                str(path),
            ],
            stdin=subprocess.PIPE,
        )
    except Exception as err:
        LOG.warning("event recorder (ffmpeg) start failed: %s — OpenCV fallback", err)
        return None


def stop_recorder(proc, timeout=5.0):
    """Gracefully finish an ffmpeg event recording ('q' lets it write the
    container index); hard-kill only as the last resort."""
    if proc is None:
        return
    try:
        if proc.poll() is None:
            proc.stdin.write(b"q")
            proc.stdin.flush()
    except Exception:
        pass
    try:
        proc.wait(timeout=timeout)
        return
    except Exception:
        pass
    try:
        proc.kill()
        proc.wait(timeout=2)
    except Exception:
        pass


def camera_loop(cam):
    cam_id, name = cam["id"], cam["name"]
    stop = _state["camStop"][cam_id] = threading.Event()
    latest = _state["latest"][cam_id] = {
        "frame": None,
        "lock": threading.Lock(),
        "ts": 0.0,  # wall time of the newest captured frame (freshness gate)
        "connected": False,
    }
    # offline notification state: one 'offline' report after
    # OFFLINE_NOTIFY_AFTER of CONTINUOUS failure, one 'online' on recovery
    offline_since = None
    offline_notified = False
    model = load_model()
    if model is None:
        LOG.error("[%s] no model available — camera thread exits", name)
        return
    # one YOLO instance PER camera: the tracker (when on) holds per-stream
    # state inside the model — sharing one instance across cameras would mix
    # the streams' track ids
    cam_model = model if TRACKER == "none" else YOLO(_state["model_name"])
    if TRACKER != "none":
        LOG.info("[%s] tracker: %s", name, TRACKER)
    seen_tracks = {}  # track id -> last-seen time; events open on NEW ids
    # track positions (id -> (cx, cy, ts), normalized): the motion gate
    # compares consecutive sightings — static objects never qualify
    track_hist = {}
    # ids already reported as "static candidate suppressed" (log once each)
    static_logged = set()
    # id -> first-seen time: the persistence gate (settings.persist) — a track
    # id must live ≥ N seconds before an event may open (snow flakes pass the
    # motion gate but their ids die after a sample or two)
    track_born = {}
    # ROI — the user-painted polygon (normalized [x,y] points): detections
    # outside it do not exist for this camera. The contour is rebuilt when
    # the frame size changes (streams can renegotiate resolution).
    roi_pts = cam.get("roi") or None
    roi_contour = None
    frame_w = frame_h = 0
    last_infer = 0.0
    last_clip = 0.0
    event = None  # open full-recording event: {path, rec, writer, first_frame, objects, since, last_seen}
    tmp_dir = MEDIA / cam_id

    def end_event(now, min_secs, cap_hit):
        """The object left the frame (EVENT_GRACE s without a sighting —
        detection blips must not chop a recording), the stream dropped or
        the recording cap fired: decide against detectionTime — qualified
        events are transcoded + stored, shorter ones are deleted (no
        upload, no event)."""
        nonlocal event, last_clip
        ev, event = event, None
        if ev.get("rec") is not None:
            stop_recorder(ev["rec"])
        if ev.get("writer") is not None:
            ev["writer"].release()
        dur = now - ev["since"]
        last_clip = now
        # release the ids this event covered: the movement episode is fully
        # recorded, so if the object moves again (resumed after a stop, or
        # re-entered the frame) it is a NEW visit and may trigger at once —
        # without this the same track id would stay silent for TRACK_TTL
        for tid in ev.get("tracks", ()):
            seen_tracks.pop(tid, None)
        qualified = min_secs <= 0 or dur >= min_secs
        if not cap_hit and not qualified:
            try:
                ev["path"].unlink(missing_ok=True)
            except Exception as err:
                LOG.warning("[%s] discard of %.1f s event failed: %s", name, dur, err)
            LOG.info(
                "[%s] event %.1f s < min %s s — discarded (nothing stored)",
                name,
                dur,
                min_secs,
            )
            return
        threading.Thread(
            target=record_clip,
            args=(cam, ev["path"], ev["first_frame"], ev["objects"], dur),
            daemon=True,
        ).start()

    while not stop.is_set():
        cap = cv2.VideoCapture(cam["rtsp"])
        cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
        if not cap.isOpened():
            LOG.warning("[%s] rtsp unavailable, retry in 5 s", name)
            with latest["lock"]:
                latest["connected"] = False
            if offline_since is None:
                offline_since = time.time()
            elif (
                not offline_notified
                and time.time() - offline_since >= OFFLINE_NOTIFY_AFTER
            ):
                offline_notified = True
                report_camera_status(cam, "offline")
            stop.wait(5)
            continue
        LOG.info("[%s] rtsp connected", name)
        if offline_notified:
            report_camera_status(cam, "online")
        offline_since = None
        offline_notified = False
        with latest["lock"]:
            latest["connected"] = True
        warm_until = time.time() + WARMUP
        while not stop.is_set():
            ok, frame = cap.read()
            if not ok:
                LOG.warning("[%s] stream lost, reconnecting…", name)
                cap.release()
                with latest["lock"]:
                    latest["connected"] = False
                if event is not None:
                    end_event(
                        time.time(),
                        float(_state["settings"].get("detectTime", 0) or 0),
                        True,
                    )
                break
            with latest["lock"]:
                latest["frame"] = frame
                latest["ts"] = time.time()

            # ROI contour follows the stream's resolution (renegotiation-safe)
            if roi_pts is None:
                roi_contour = None
            elif (frame.shape[1], frame.shape[0]) != (frame_w, frame_h):
                frame_w, frame_h = frame.shape[1], frame.shape[0]
                try:
                    roi_contour = np.array(
                        [
                            [float(p[0]) * frame_w, float(p[1]) * frame_h]
                            for p in roi_pts
                        ],
                        dtype=np.float32,
                    )
                except Exception:
                    roi_contour = None

            now = time.time()
            min_secs = float(_state["settings"].get("detectTime", 0) or 0)
            # a running event: the ffmpeg copy recorder writes the stream by
            # itself; the legacy OpenCV fallback buffers every frame here —
            # either way the clip covers the appearance → disappearance window
            if event is not None:
                if event.get("writer") is not None:
                    event["writer"].write(frame)
                cap_secs = MAX_EVENT_SECONDS
                if now - event["since"] >= cap_secs:
                    end_event(now, min_secs, True)  # safety cap → keep storing
                    continue
            if now - last_infer < DETECT_INTERVAL:
                time.sleep(0.01)
                continue
            last_infer = now
            try:
                if cam_model is not None and TRACKER != "none":
                    results = cam_model.track(
                        frame,
                        persist=True,
                        tracker=f"{TRACKER}.yaml",
                        verbose=False,
                    )
                else:
                    results = cam_model.predict(frame, verbose=False)
                boxes = results[0].boxes if results else []
                objects = []
                for b in list(boxes):
                    o = {
                        "label": labels(cam_model, int(b.cls[0])),
                        "score": round(float(b.conf[0]), 2),
                    }
                    # the ROI test wants the box CENTER in normalized coords
                    try:
                        xyn = b.xyxyn[0]  # normalized [x1, y1, x2, y2] of this box
                        o["cx"] = (float(xyn[0]) + float(xyn[2])) / 2.0
                        o["cy"] = (float(xyn[1]) + float(xyn[3])) / 2.0
                        o["area"] = (float(xyn[2]) - float(xyn[0])) * (
                            float(xyn[3]) - float(xyn[1])
                        )  # box area, fraction of the frame
                        o["diag"] = (
                            (float(xyn[2]) - float(xyn[0])) ** 2
                            + (float(xyn[3]) - float(xyn[1])) ** 2
                        ) ** 0.5  # box diagonal, frame fraction
                    except Exception:
                        o["cx"] = o["cy"] = None
                    if getattr(b, "id", None) is not None:
                        try:
                            o["id"] = int(b.id[0])  # track id (stable across frames)
                        except Exception:
                            pass
                    objects.append(o)
            except Exception as err:
                LOG.warning("[%s] inference failed: %s", name, err)
                continue

            # precision: drop boxes under the configured min score
            prec = float(_state["settings"].get("precision", 25)) / 100.0
            objects = [o for o in objects if o["score"] >= prec]

            # per-camera discard list: clips holding these labels are NOT
            # stored — live view keeps working, only storage changes
            if cam.get("excludeLabels"):
                excluded = {
                    str(x).strip().lower()
                    for x in cam["excludeLabels"]
                    if str(x).strip()
                }
                objects = [o for o in objects if o["label"].lower() not in excluded]

            # ROI — region of interest: only boxes whose CENTER lies inside
            # the user's polygon count at all (no event, no "empty" — the
            # yard beyond the fence simply does not exist for this camera);
            # a center we could not compute is kept (degrade, don't lose it)
            if roi_contour is not None:
                kept = []
                for o in objects:
                    if o["cx"] is None:
                        kept.append(o)
                        continue
                    px, py = o["cx"] * frame_w, o["cy"] * frame_h
                    if cv2.pointPolygonTest(roi_contour, (px, py), False) >= 0:
                        kept.append(o)
                objects = kept
            # size + motion gates: a box under minArea (fraction of the
            # frame, snow flakes / insects / a cat far away) does not exist;
            # with ignoreStatic an object must also MOVE between two samples
            # to count — a parked car is furniture, not a visit. A track
            # without history yet (first sighting) waits one sample: the
            # next one reveals whether it moves. With the tracker on, a box
            # that cannot be judged (no track id — association churn, or no
            # coordinates) is NOT evidence of movement either: wind-swayed
            # branches and detector noise live exactly there, so such a box
            # never opens an event; a real moving object reappears with its
            # stable id one sample later. Only in the tracker-less mode the
            # per-frame detector has no ids at all — boxes stay (degrade).
            min_area = float(_state["settings"].get("minArea", 0.3) or 0) / 100.0
            ignore_static = _state["settings"].get("ignoreStatic", True) is not False
            track_age = float(_state["settings"].get("persist", 0) or 0)
            if min_area > 0 or ignore_static or track_age > 0:
                kept = []
                for o in objects:
                    tid = o.get("id")
                    if tid is not None:
                        track_born.setdefault(tid, now)  # persistence gate input
                    if (
                        min_area > 0
                        and o.get("area") is not None
                        and o["area"] < min_area
                    ):
                        continue
                    if (
                        ignore_static
                        and TRACKER != "none"
                        and (tid is None or o.get("cx") is None)
                    ):
                        continue  # unjudgeable box — never proof of movement
                    if ignore_static and tid is not None and o.get("cx") is not None:
                        prev = track_hist.get(tid)
                        track_hist[tid] = (o["cx"], o["cy"], now)
                        if prev is None:
                            continue  # first sighting — movement unknown yet
                        moved = (
                            (o["cx"] - prev[0]) ** 2 + (o["cy"] - prev[1]) ** 2
                        ) ** 0.5
                        # a BIG box needs proportionally more travel: IR/codec
                        # jitter on a parked pickup is a few % of the frame but
                        # never a tenth of the box's own diagonal
                        need = MOTION_MIN
                        if o.get("diag") is not None:
                            need = max(need, MOTION_BOX * o["diag"])
                        if moved < need:
                            if tid not in static_logged:
                                static_logged.add(tid)
                                LOG.info(
                                    "[%s] static candidate suppressed (id %s, %s, moved %.3f < %.3f)",
                                    name,
                                    tid,
                                    o["label"],
                                    moved,
                                    need,
                                )
                            continue  # did not move since the last sample
                    kept.append(o)
                objects = kept
                if len(track_hist) > 256 or len(track_born) > 256:
                    # ids churn — drop the long unseen
                    cutoff_t = now - 600
                    track_hist = {
                        k: v for k, v in track_hist.items() if v[2] >= cutoff_t
                    }
                    static_logged = {t for t in static_logged if t in track_hist}
                    track_born = {
                        k: v for k, v in track_born.items() if k in track_hist
                    }
            for o in objects:
                o.pop("cx", None)
                o.pop("cy", None)
                o.pop("area", None)
                o.pop("diag", None)
            objects.sort(key=lambda o: -o["score"])  # best first → file initials
            objects = objects[:6]

            if not objects:
                # nothing seen this sample; an open event ends only after a
                # full EVENT_GRACE without ANY sighting (not after 2 samples:
                # one occlusion or score dip must not chop the recording)
                if event is not None:
                    if now - event["last_seen"] >= max(
                        EVENT_GRACE, 3 * DETECT_INTERVAL
                    ):
                        end_event(now, min_secs, False)
                continue
            # one physical object = one event: the event opens on a NEW track
            # id only (a parked car must not re-trigger every cooldown); ids
            # are marked ONLY when an event opens — a fresh visitor spotted
            # during the cooldown of a previous clip must still be recorded
            # once the cooldown passes, not silently suppressed until it
            # leaves for TRACK_TTL seconds.
            fresh = [
                o
                for o in objects
                if o.get("id") is None
                or now - seen_tracks.get(o["id"], 0.0) > TRACK_TTL
            ]
            if track_age > 0 and TRACKER != "none":
                # persistence gate: the id must have LIVED ≥ track_age seconds
                # — snow flakes/insects pass the motion gate (they really do
                # move) but their track ids die young, a real visitor stays
                # on screen longer and opens the event on a later sample
                fresh = [
                    o
                    for o in fresh
                    if o.get("id") is None
                    or now - track_born.get(o["id"], now) >= track_age
                ]
            if event is not None:
                event["last_seen"] = now  # any sighting keeps the window alive
                # every id sighted during the event belongs to it — end_event
                # releases them all, so a resumed movement triggers at once
                for o in objects:
                    if o.get("id") is not None:
                        event["tracks"].add(o["id"])
            if not fresh:
                continue
            # with the motion gate on, only a PROVEN mover reaches this point
            # (a fresh event cannot open otherwise) — the cooldown exists for
            # the gate-less mode; applying it here would swallow the resumed
            # movement after a short stop
            if now - last_clip <= COOLDOWN and not ignore_static:
                continue  # chill-off between two recordings
            if event is None:
                if now < warm_until:
                    continue  # tracker still settling after (re)connect
                # first sighting — open the event; store decision happens
                # at disappearance (or on the recording cap). Recorder of
                # choice: ffmpeg stream-copy (audio + exact wall duration);
                # the OpenCV frame writer stays as the fallback.
                tmp_dir.mkdir(parents=True, exist_ok=True)
                # the temp name is unique per EVENT: a lingering file of an
                # unfinished previous event must never collide (a blocked
                # "overwrite?" prompt silently records nothing)
                path = tmp_dir / f"event-{cam_id[:8]}-{int(time.time() * 1000)}.mkv"
                rec = start_recorder(cam["rtsp"], path)
                time.sleep(0.3)  # an instantly dying recorder → fallback
                if rec is not None and rec.poll() is not None:
                    rec = None
                event = {
                    "path": path,
                    "rec": rec,
                    "writer": None,
                    "first_frame": frame.copy(),
                    "objects": objects,
                    "since": now,
                    "last_seen": now,
                    "tracks": {o["id"] for o in fresh if o.get("id") is not None},
                }
                if rec is None:
                    event["path"] = (
                        tmp_dir / f"event-{cam_id[:8]}-{int(time.time() * 1000)}.mp4"
                    )
                    h, w = frame.shape[:2]
                    writer = cv2.VideoWriter(
                        str(event["path"]),
                        cv2.VideoWriter_fourcc(*"mp4v"),
                        15.0,
                        (w, h),
                    )
                    if not writer.isOpened():
                        LOG.error("[%s] recorder start failed", name)
                        event = None
                        continue
                    event["writer"] = writer
                    LOG.info(
                        "[%s] event opened (%s, cv2 fallback)",
                        name,
                        objects[0]["label"],
                    )
                else:
                    LOG.info(
                        "[%s] event opened (%s, ffmpeg copy)", name, objects[0]["label"]
                    )
                last_clip = now
                for o in fresh:
                    if o.get("id") is not None:
                        seen_tracks[o["id"]] = now
        cap.release()
        if event is not None:
            # loop stop / reconnect while an event is open: release the
            # recorder and store whatever is inside it (the cap path stores too)
            end_event(time.time(), min_secs, True)
        if not stop.is_set():
            stop.wait(1)
    LOG.info("[%s] camera loop ended", name)


def first_frame_snapshot(frame):
    # kept for compatibility; records via the event buffer now
    return frame.copy()


def _reencode_h264(path: Path):
    """Re-encode a recorded clip to H.264+AAC in place (fallback only).

    Browsers cannot decode the mp4v codec or HEVC reliably (the Drive web
    preview absorbs it, the holai clip player would show nothing), so a clip
    that could NOT be converted to webm gets one fast H.264 pass instead —
    the camera's audio track (if any) goes along as AAC. Returns the final
    path (renamed to .mp4) or None when ffmpeg is not importable — degrade,
    don't fail.
    """
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None
    tmp = path.with_suffix(".tmp.mp4")
    try:
        run = subprocess.run(
            [
                exe,
                "-y",
                "-loglevel",
                "error",
                "-i",
                str(path),
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-c:v",
                "libx264",
                "-preset",
                "veryfast",
                "-crf",
                "24",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-b:a",
                "48k",
                "-movflags",
                "faststart",
                str(tmp),
            ],
            capture_output=True,
            timeout=90,
        )
        if run.returncode == 0 and tmp.is_file() and tmp.stat().st_size > 1024:
            final = path.with_suffix(".mp4")
            tmp.replace(final)
            if final != path:
                path.unlink(missing_ok=True)
            return final
    except Exception:
        pass
    try:
        tmp.unlink(missing_ok=True)
    except Exception:
        pass
    return None


def _to_webm(path: Path):
    """Re-encode a recorded clip to VP9 + Opus WebM (size reduction).

    VP9 needs far fewer bytes than the intermediate H.264 for the same
    quality and plays natively in browsers + Drive; the camera's own audio
    track (if any) rides along as Opus instead of being dropped with `-an`.
    Falls back to VP8 if VP9 is unavailable; when neither codec (or ffmpeg
    itself) is present None is returned and the caller keeps the original —
    degrade, don't fail.
    """
    try:
        import imageio_ffmpeg

        exe = imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None
    if path.stat().st_size <= 1024:
        return None  # recording was broken — converting cannot help
    settings = {
        "libvpx-vp9": [
            "-b:v",
            "0",
            "-crf",
            "26",
            "-deadline",
            "realtime",
            "-cpu-used",
            "5",
        ],
        "libvpx": ["-qmin", "10", "-qmax", "42", "-b:v", "700k"],
    }
    for codec, extra in settings.items():
        tmp = path.with_suffix(".tmp.webm")
        try:
            run = subprocess.run(
                [
                    exe,
                    "-y",
                    "-loglevel",
                    "error",
                    "-i",
                    str(path),
                    "-map",
                    "0:v:0",
                    "-map",
                    "0:a:0?",
                    "-c:v",
                    codec,
                ]
                + extra
                + ["-c:a", "libopus", "-b:a", "48k", "-pix_fmt", "yuv420p", str(tmp)],
                capture_output=True,
                timeout=120,
            )
            # a bigger file is a worse deal — the source (stream-copy H.265
            # from the camera) is efficient, so realtime VP9 must actually
            # shrink it; otherwise the H.264/AAC fallback takes over
            if (
                run.returncode == 0
                and tmp.is_file()
                and 1024 < tmp.stat().st_size < path.stat().st_size
            ):
                target = path.with_suffix(".webm")
                tmp.replace(target)
                LOG.info(
                    "clip re-encoded to webm: %.0f kB → %.0f kB (video %s, audio opus)",
                    path.stat().st_size / 1024,
                    target.stat().st_size / 1024,
                    codec,
                )
                return target
        except Exception:
            pass
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
    return None


def _finalize_clip(path: Path) -> Path:
    """Prepare a finished recording for storage: webm first, H.264 fallback.

    Returns the final path — the name carries the codec's extension from
    here on (ingest, uploads, buffering, retention, media proxy)."""
    webm = _to_webm(path)
    if webm is not None:
        try:
            path.unlink(missing_ok=True)
        except Exception:
            pass
        return webm
    h264 = _reencode_h264(path)
    return h264 if h264 is not None else path


def _slug(text):
    """File-name-safe slug: keeps unicode letters/digits (camera names are
    not always latin), replaces everything else with a single dash."""
    import re

    slug = re.sub(r"[^\w-]+", "-", str(text), flags=re.UNICODE).strip("-_")
    return slug[:48] or "cam"


def _encode_snapshot(path: Path, frame):
    """Detection snapshot: WebP (far smaller than the default-Q95 JPEG).
    Falls back to JPEG 80 if this OpenCV build has no webp encoder — degrade,
    don't fail. Returns the actual written path."""
    ok, buf = False, None
    try:
        ok, buf = cv2.imencode(".webp", frame, [cv2.IMWRITE_WEBP_QUALITY, 75])
    except Exception:
        pass
    if ok and buf is not None:
        buf.tofile(path)
        return path
    path = path.with_suffix(".jpg")
    cv2.imwrite(str(path), frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
    return path


def record_clip(cam, temp_path: Path, first_frame, objects, wall_seconds):
    """Finalize a COMPLETED event recording: the camera loop already wrote
    everything from the object's first appearance into `temp_path` (ffmpeg
    stream-copy Matroska, or the legacy OpenCV mp4v in the fallback) and
    released it; here the temp gets its final name, the webm transcode and
    the snapshot, then uploads + ingest."""
    cam_id, name = cam["id"], cam["name"]
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    dir_ = MEDIA / cam_id
    dir_.mkdir(parents=True, exist_ok=True)
    # <camera>-<date>-<first detection (best score)> — readable at a glance
    top = (objects or [{}])[0].get("label", "movement")
    stem = f"{_slug(name)}-{stamp}-{_slug(top)}"
    # a stream that dropped instantly leaves a stub recording — nothing to
    # store, no snapshot (the snapshot of a broken event is misleading)
    try:
        recorded = temp_path.stat().st_size
    except Exception:
        recorded = 0
    if recorded <= 1024:
        try:
            temp_path.unlink(missing_ok=True)
        except Exception:
            pass
        LOG.warning(
            "[%s] event %.1f s — recording empty/stub, nothing stored",
            name,
            wall_seconds,
        )
        return
    clip_path = dir_ / f"{stem}{temp_path.suffix}"
    try:
        temp_path.replace(clip_path)
    except Exception as err:
        LOG.error("[%s] temp rename failed: %s", name, err)
        return
    snap_path = _encode_snapshot(dir_ / f"{stem}.webp", first_frame)
    # transcode before anything is stored/uploaded: VP9 webm (audio → Opus)
    # first, H.264/AAC mp4 as the fallback — both play in browsers; if
    # neither codec works the original container stays
    clip_path = _finalize_clip(clip_path)
    LOG.info(
        "[%s] event %.1f s — clip + snapshot saved (%d object(s))",
        name,
        wall_seconds,
        len(objects),
    )

    # destinations — every failure is buffered locally (default) and
    # reported as an incident; the flush loop retries automatically
    stored = []
    dests = [
        k
        for k, v in _state["storage"].items()
        if v and k != "buffer" and k in _UPLOADERS
    ]
    for kind in dests:
        for file_path in (clip_path, snap_path):
            try:
                _UPLOADERS[kind](file_path, _state["storage"])
                stored.append(f"{kind}:{file_path.name}")
                LOG.info("[%s] uploaded %s → %s", name, file_path.name, kind)
            except Exception as err:
                LOG.error(
                    "[%s] upload %s → %s failed: %s", name, kind, file_path.name, err
                )
                if _state["settings"].get("bufferLocal", True):
                    buffer_add(file_path, cam_id, kind, err)

    # report to the core (ingest → admin gallery + phone push)
    try:
        requests.post(
            INGEST_URL,
            json={
                "camId": cam_id,
                "ts": int(time.time() * 1000),
                "objects": objects,
                "clip": clip_path.name,
                "snapshot": snap_path.name,
                "stored": stored,
            },
            headers={"authorization": f"Bearer {make_machine_token()}"},
            timeout=10,
        ).raise_for_status()
    except Exception as err:
        LOG.warning(
            "[%s] core ingest failed (media stays in the container): %s", name, err
        )


# -------------------------------------------------------------------- retention
def purge_it():
    """Sweep: local media + every configured cloud destination."""
    days = max(1, int(_state["retentionDays"]))
    cutoff = time.time() - days * 86400
    removed = 0

    if MEDIA.exists():
        buffered = {Path(k).name for k in _buffer_load()}  # handled by buffer_flush
        for cam_dir in MEDIA.iterdir():
            if not cam_dir.is_dir():
                continue
            for f in cam_dir.iterdir():
                try:
                    if f.name in buffered:
                        continue  # buffered uploads are retention-capped by the flush loop
                    if f.is_file() and f.stat().st_mtime < cutoff:
                        f.unlink()
                        removed += 1
                except Exception as err:
                    LOG.warning("purge %s failed: %s", f, err)

    # cloud objects uploaded earlier (index survives restarts only per run;
    # cloud dirs are additionally re-listed for the big platforms in a follow-up)
    for kind in list(_cloud_index):
        if not _state["storage"].get(kind):
            continue
        for key, (stamp, fn) in list(_cloud_index[kind].items()):
            try:
                created = (
                    datetime.strptime(stamp, "%Y%m%d-%H%M%S")
                    .replace(tzinfo=timezone.utc)
                    .timestamp()
                )
            except ValueError:
                continue
            if created < cutoff:
                with _cloud_lock:
                    _cloud_index[kind].pop(key, None)
                try:
                    fn()
                    removed += 1
                except Exception as err:
                    LOG.warning("cloud purge %s/%s failed: %s", kind, key, err)

    if removed:
        LOG.info("retention (%s days): purged %d object(s)", days, removed)


def purge_loop():
    while not threading.Event().wait(6 * 3600):
        try:
            purge_it()
        except Exception as err:
            LOG.error("retention sweep failed: %s", err)


purge_thread = threading.Thread(target=purge_loop, daemon=True)
purge_thread.start()
buffer_thread = threading.Thread(target=buffer_flush, daemon=True)
buffer_thread.start()


# ------------------------------------------------------------------- lifecycle
def apply_config(cfg):
    """The core pushed the full desired state — swap camera threads cleanly."""
    cameras = {c["id"]: c for c in (cfg.get("cameras") or []) if c.get("enabled", True)}
    _state["retentionDays"] = int(cfg.get("retentionDays") or 90)
    _state["storage"] = cfg.get("storage") or {}
    s = cfg.get("settings") or {}
    _state["settings"] = {
        "precision": max(0.0, min(100.0, float(s.get("precision", 25) or 0))),
        "detectTime": max(0.0, min(120.0, float(s.get("detectionTime", 0) or 0))),
        # min object size (box area, % of the frame): smaller detections are
        # ignored at all — falling snow, insects; 0 disables the size gate
        "minArea": max(0.0, min(50.0, float(s.get("minArea", 0.3) or 0))),
        # an object must MOVE between two samples to matter: a parked car
        # never does, a walking person does within one DETECT_INTERVAL step
        "ignoreStatic": s.get("ignoreStatic", True) is not False,
        # persistence gate: a track id must live this many seconds before an
        # event may open. Precipitation passes the motion gate (a flake falls
        # fast) but its ids die after a sample or two — a real visitor stays
        # on screen longer. 0 = off.
        "persist": max(0.0, min(30.0, float(s.get("persist", 0) or 0))),
        # buffer failed uploads locally and retry when the destination is up
        "bufferLocal": s.get("bufferLocal", True) is not False,
    }
    # detector weights switch (yolov8n ↔ yolov8s …): drop every cached YOLO
    # instance — the threads restart below and load the new file (the first
    # start may download it; a broken name falls back to the current one)
    model = str(s.get("model") or "").strip()
    if model and model != _state["model_name"] and MODEL_RE.fullmatch(model):
        LOG.info("switching detection model %s → %s", _state["model_name"], model)
        _state["model_name"] = model
        _state["model"] = None
        _state["model_fail"] = None
    _state["cameras"] = cameras
    _state["driveFolders"] = {}  # re-resolve destination folder names

    for ev in _state["camStop"].values():
        ev.set()  # stop everything…
    for cam_id in list(_state["threads"]):
        try:
            _state["threads"][cam_id].join(timeout=3)
        except Exception:
            pass
        _state["threads"].pop(cam_id, None)
        _state["latest"].pop(cam_id, None)
    for cam_id, cam in cameras.items():  # …and (re)start the wanted ones
        if cam_id in _state["threads"] and _state["threads"][cam_id].is_alive():
            continue
        t = threading.Thread(target=camera_loop, args=(cam,), daemon=True)
        _state["threads"][cam_id] = t
        t.start()
        LOG.info("camera %s (%s) starting", cam.get("name"), cam_id[:8])


# ----------------------------------------------------------------------- HTTP
FRESH_FRAME = 10.0  # seconds — an older frame is a frozen stream, never show it


def offline_card(cam_name):
    """Dark placeholder for the live view while the capture loop cannot reach
    the camera — a frozen last frame would look like a working stream."""
    card = np.zeros((360, 640, 3), dtype=np.uint8)
    card[:] = (24, 24, 27)
    cv2.putText(
        card,
        f"{cam_name}: offline - reconnecting...",
        (30, 185),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.7,
        (200, 200, 200),
        1,
        cv2.LINE_AA,
    )
    return card


def mjpeg_frames(cam_id):
    latest = _state["latest"].get(cam_id)
    if latest is None:
        raise HTTPException(status_code=404, detail="camera not connected (enabled?)")
    cam_name = (_state["cameras"].get(cam_id) or {}).get("name", cam_id[:8])
    while True:
        with latest["lock"]:
            frame = latest["frame"]
            fresh = time.time() - latest.get("ts", 0.0) < FRESH_FRAME
        if frame is None or not fresh:
            stale = offline_card(cam_name)
            ok, jpg = cv2.imencode(".jpg", stale, [cv2.IMWRITE_JPEG_QUALITY, 70])
            if ok:
                yield (
                    b"--frame\r\nContent-Type: image/jpeg\r\n\r\n"
                    + jpg.tobytes()
                    + b"\r\n"
                )
            time.sleep(1.0)
            continue
        ok, jpg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 70])
        if ok:
            yield (
                b"--frame\r\nContent-Type: image/jpeg\r\n\r\n" + jpg.tobytes() + b"\r\n"
            )
        time.sleep(max(DETECT_INTERVAL, 0.15))


@app.get("/health")
def health(request: Request):
    require_auth(request)
    if _state["model"] is None and _state["model_fail"] is None:
        load_model()
    cameras = []
    for c in _state["cameras"].values():
        latest = _state["latest"].get(c["id"]) or {}
        with latest.get("lock", threading.Lock()):
            connected = bool(latest.get("connected"))
            age = time.time() - latest.get("ts", 0.0) if latest.get("ts") else None
        cameras.append(
            {
                "id": c["id"],
                "name": c["name"],
                "connected": connected,
                "lastFrameAge": round(age, 1) if age is not None else None,
            }
        )
    return {
        "ok": True,
        # honest streaming count: a thread being alive does not mean the
        # camera answers — the count reflects the ACTUAL rtsp connections
        "running": len([c for c in cameras if c["connected"]]),
        "model": _state["model_name"],
        "modelReady": _state["model"] is not None,
        "modelError": _state["model_fail"],
        "tracker": TRACKER if TRACKER != "none" else None,
        "buffered": len(_buffer_load()),
        "cameras": cameras,
    }


@app.post("/config")
async def config(request: Request):
    require_auth(request)
    apply_config(await request.json())
    threading.Thread(target=purge_it, daemon=True).start()
    return {"ok": True, "applied": True, "cameras": len(_state["cameras"])}


@app.get("/cam/{cam_id}/stream.mjpg")
def stream(cam_id: str, request: Request):
    require_auth(request)
    return StreamingResponse(
        mjpeg_frames(cam_id), media_type="multipart/x-mixed-replace; boundary=frame"
    )


@app.get("/cam/{cam_id}/snap.jpg")
def snap(cam_id: str, request: Request):
    require_auth(request)
    latest = _state["latest"].get(cam_id)
    frame = (latest or {}).get("frame") if latest else None
    if frame is None:
        raise HTTPException(status_code=404, detail="no frame yet")
    with latest["lock"]:
        ok, jpg = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 80])
    if not ok:
        raise HTTPException(status_code=500, detail="encode failed")
    return Response(
        content=jpg.tobytes(),
        media_type="image/jpeg",
        headers={"cache-control": "no-store"},
    )


@app.get("/media/{cam_id}/{name}")
def media(cam_id, name: str, request: Request):
    require_auth(request)
    target = MEDIA / Path(cam_id).name / Path(name).name
    if not target.is_file():
        raise HTTPException(status_code=404, detail="not found (or already purged)")
    ctype = {
        ".webm": "video/webm",
        ".mp4": "video/mp4",
        ".webp": "image/webp",
        ".jpg": "image/jpeg",
    }.get(target.suffix.lower(), "application/octet-stream")
    return FileResponse(target, media_type=ctype)


@app.delete("/media/{cam_id}/{name}")
def media_delete(cam_id, name: str, request: Request):
    require_auth(request)
    target = MEDIA / Path(cam_id).name / Path(name).name
    if not target.is_file():
        # 404 counts as success for bulk deletes (already purged)
        raise HTTPException(status_code=404, detail="not found (or already purged)")
    try:
        target.unlink()
    except OSError as err:
        raise HTTPException(status_code=500, detail=f"delete failed: {err}")
    return {"ok": True, "deleted": target.name}


@app.get("/usage")
def usage(request: Request):
    """Media storage usage for the admin page: file count + bytes under
    MEDIA, and shutil.disk_usage for the volume it lives on."""
    require_auth(request)
    files = 0
    media_bytes = 0
    for p in MEDIA.rglob("*"):
        if p.is_file():
            try:
                media_bytes += p.stat().st_size
                files += 1
            except OSError:
                pass  # purged while walking — fine
    total, used, free = shutil.disk_usage(MEDIA)
    return {
        "files": files,
        "mediaBytes": media_bytes,
        "total": total,
        "used": used,
        "free": free,
    }


@app.get("/")
def root(request: Request):
    require_auth(request)
    return {"service": "holai camera detector", "media": str(MEDIA)}
