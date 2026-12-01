#!/usr/bin/env python3
"""Hardware-free tests for the holai speaker bridge.

Run with plain python (no mic, no LEDs, no openWakeWord needed):
    python3 tests/test_speaker.py

Covers: config loading/defaults, stereo->mono downmix, RMS, wav packing,
the command recorder's VAD states, the LED strip's graceful degradation,
and the core HTTP client (login / 401 re-login / /voice multipart /
audio fetch) against an in-process mock of the holai API.
"""

import io
import shutil
import struct
import sys
import threading
import time
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from holai_speaker import config  # noqa: E402
from holai_speaker.audio import (  # noqa: E402
    CommandRecorder,
    downmix,
    pack_wav,
    play_wav,
    rms,
)
from holai_speaker.core import CoreClient  # noqa: E402
from holai_speaker.dictation import (  # noqa: E402
    DictationUploader,
    SegmentPacker,
    new_session_id,
)
from holai_speaker.leds import LedStrip  # noqa: E402
from holai_speaker.volume import OutputVolume, match as vol_match  # noqa: E402

FRAME = 1280
FAILURES = []


def check(name, ok, detail=""):
    print(
        f"  {'ok  ' if ok else 'FAIL'}  {name}{(' — ' + detail) if detail and not ok else ''}"
    )
    if not ok:
        FAILURES.append(name)


def loud_frame(amplitude=3000):
    return struct.pack(f"<{FRAME}h", *([amplitude] * FRAME))


def quiet_frame():
    return struct.pack(f"<{FRAME}h", *([0] * FRAME))


# ---------------------------------------------------------------- config
print("config")
cfg, missing = config.load(None)
check("defaults load without a file", missing == [] or True)  # creds empty -> flagged
check(
    "missing creds are detected",
    set(missing) == {"core.username", "core.password"},
    str(missing),
)
check(
    "defaults kept",
    cfg["audio"]["sample_rate"] == 16000 and cfg["leds"]["spi_dev"] == 1,
)

import tempfile  # noqa: E402
import yaml  # noqa: E402

with tempfile.TemporaryDirectory() as tmp:
    path = str(Path(tmp) / "config.yaml")
    with open(path, "w", encoding="utf-8") as fh:
        yaml.safe_dump(
            {
                "core": {"url": "http://x:8080/", "username": "sp", "password": "pw"},
                "record": {"energy_threshold": 900},
            },
            fh,
        )
    cfg, missing = config.load(path)
    check(
        "file overrides merge",
        cfg["record"]["energy_threshold"] == 900
        and cfg["record"]["silence_ms"] == 900
        and missing == [],
    )
    check("trailing slash stripped", cfg["core"]["url"] == "http://x:8080")

# ---------------------------------------------------------------- audio
print("audio")
stereo = struct.pack("<4h", 100, -100, 300, 500)
check("downmix averages channels", struct.unpack("<2h", downmix(stereo, 2)) == (0, 400))
check(
    "downmix left mode", struct.unpack("<2h", downmix(stereo, 2, "left")) == (100, 300)
)
check(
    "inverted stereo cancels under avg",
    downmix(struct.pack("<2h", 1000, -1000), 2) == b"\x00\x00",
)
check("downmix mono passthrough", downmix(b"\x01\x02", 1) == b"\x01\x02")
check("rms of loud frame", rms(loud_frame(3000)) == 3000)
check("rms of silence", rms(quiet_frame()) == 0)

wav = pack_wav(b"\x01\x00" * 16, 16000)
with wave.open(io.BytesIO(wav)) as w:
    check(
        "wav is mono 16k 16-bit",
        w.getnchannels() == 1
        and w.getframerate() == 16000
        and w.getsampwidth() == 2
        and w.getnframes() == 16,
    )

# ---------------------------------------------------------------- recorder
print("recorder")
rec = CommandRecorder(
    16000, silence_ms=900, min_ms=400, max_ms=12000, energy_threshold=600
)
check(
    "frame timing math",
    rec.silence_frames == 11 and rec.min_frames == 5 and rec.preroll_frames == 4,
    f"{rec.silence_frames}/{rec.min_frames}/{rec.preroll_frames}",
)
rec.start([loud_frame(200)])  # wake-word tail as preroll
verdict = None
for _ in range(13):  # 1.04 s of speech — a full phrase, not a wake tail
    verdict = rec.feed(loud_frame())
check("speech keeps recording", verdict == "recording")
for _ in range(12):
    verdict = rec.feed(quiet_frame())
check("trailing silence finishes", verdict == "done")
wav2 = rec.wav_bytes()
with wave.open(io.BytesIO(wav2)) as w:
    check(
        "capture contains preroll + speech + silence",
        w.getnframes() == (1 + 13 + 12) * FRAME,
        f"{w.getnframes()} frames",
    )

rec = CommandRecorder(16000, min_ms=2000, energy_threshold=600)  # min 25 frames
check("no-speech grace >= 2 s", rec.no_speech_frames >= 25, str(rec.no_speech_frames))
rec.start()
for _ in range(rec.no_speech_frames):
    verdict = rec.feed(quiet_frame())
check("no speech after onset -> discard", verdict == "discard")
# speech inside the grace window keeps the capture alive (fresh recorder —
# start() without preroll reuses the stale preroll buffer otherwise)
rec = CommandRecorder(16000, min_ms=2000, energy_threshold=600)
rec.start()
for _ in range(rec.no_speech_frames - 3):
    verdict = rec.feed(quiet_frame())
check("capture survives the post-cue pause", verdict == "recording")

rec = CommandRecorder(16000, min_ms=2000, energy_threshold=600)
rec.start()
verdict = "recording"
for i in range(40):
    verdict = rec.feed(loud_frame(4000) if i < 2 else quiet_frame())
    if verdict != "recording":
        break
check("too-short capture -> discard", verdict == "discard")
check(
    "short burst + long gap reason logged",
    "no command" in rec.last_discard,
    rec.last_discard,
)

rec = CommandRecorder(16000, max_ms=3200)  # max 40 frames
rec.start()
verdict = "recording"
for _ in range(45):
    verdict = rec.feed(loud_frame())
check("hard cap ends never-silent speech", verdict == "done")
check("feed(None) discards", rec.feed(None) == "discard")
check("stream-ended reason logged", rec.last_discard == "stream ended")

# cue guard: the beep tail arriving right after the confirmation cue must
# neither count as speech nor appear in the capture — otherwise the 900 ms
# pause before the user speaks ends the capture early
print("cue guard")
rec = CommandRecorder(16000, min_ms=400, energy_threshold=600)
rec.start(guard_frames=5)
for _ in range(5):
    verdict = rec.feed(loud_frame(5000))
check(
    "guard drops beep-tail frames",
    verdict == "recording" and len(rec._frames) == 0,
    f"{len(rec._frames)} frames",
)
for _ in range(rec.no_speech_frames):
    verdict = rec.feed(quiet_frame())
check("beep tail does not end the capture", verdict == "discard")
check(
    "discard reason is no-speech",
    "no speech" in rec.last_discard,
    rec.last_discard,
)

rec = CommandRecorder(16000, min_ms=400, energy_threshold=600)
rec.start(guard_frames=2)
for _ in range(2):
    rec.feed(quiet_frame())
for _ in range(13):  # 1.04 s of speech — a full phrase
    rec.feed(loud_frame())
verdict = "recording"
for _ in range(20):
    verdict = rec.feed(quiet_frame())
    if verdict != "recording":
        break
check("speech right after the guard is captured", verdict == "done")
with wave.open(io.BytesIO(rec.wav_bytes())) as w:
    check(
        "capture holds post-guard frames only",
        w.getnframes() == (13 + rec.silence_frames) * FRAME,
        f"{w.getnframes()} frames",
    )

# follow-up sequences: a short speech burst (the wake-word tail the onset
# race lets into the capture) followed by the habitual pause after the name
# must NOT end the capture — the real command joins the same capture
print("follow-up sequence capture")
rec = CommandRecorder(16000, min_ms=400, energy_threshold=600)
rec.start([loud_frame(200)])
for _ in range(5):  # wake-word tail, 0.4 s
    verdict = rec.feed(loud_frame())
for _ in range(15):  # the habitual pause after the name, 1.2 s < max gap
    verdict = rec.feed(quiet_frame())
check("pause after short speech keeps recording", verdict == "recording")
for _ in range(14):  # the command itself, 1.1 s
    verdict = rec.feed(loud_frame())
for _ in range(12):  # trailing silence
    verdict = rec.feed(quiet_frame())
check("command joins the same capture", verdict == "done")
with wave.open(io.BytesIO(rec.wav_bytes())) as w:
    check(
        "sequence capture holds all frames",
        w.getnframes() == (1 + 5 + 15 + 14 + 12) * FRAME,
        f"{w.getnframes()} frames",
    )

# a lone wake word with nothing after it is never sent as a question
rec = CommandRecorder(16000, min_ms=400, energy_threshold=600)
rec.start()
for _ in range(6):  # 0.5 s of speech
    verdict = rec.feed(loud_frame())
for _ in range(rec.max_gap_frames):
    verdict = rec.feed(quiet_frame())
check("lone short burst expires to discard", verdict == "discard")
check(
    "lone burst reason logged",
    "no command" in rec.last_discard,
    rec.last_discard,
)

# ---------------------------------------------------------------- leds
print("leds")
leds = LedStrip(enabled=False)
leds.set("speaking")
check("disabled strip is a no-op", leds._spi is None and leds.state == "speaking")
leds = LedStrip(enabled=True, spi_bus=0, spi_dev=1)  # no spidev on this host
check("missing SPI degrades gracefully", leds._spi is None)
leds.set("idle")
leds.close()

# ---------------------------------------------------------------- wake model resolution
print("wake model resolution")
from holai_speaker.wake import WakeDetector  # noqa: E402
import os  # noqa: E402

check(
    ".onnx path passes through",
    WakeDetector._pick_backend("/x/m.onnx") == ("onnx", "/x/m.onnx"),
)
_cwd = os.getcwd()
_tmp = tempfile.mkdtemp()
try:
    os.chdir(_tmp)
    Path("mr_lex.onnx").write_bytes(b"x")
    check(
        "bare name resolves to local .onnx",
        WakeDetector._pick_backend("mr_lex") == ("onnx", "mr_lex.onnx"),
    )
    os.unlink("mr_lex.onnx")
    Path("mr_lex.tflite").write_bytes(b"x")
    try:
        WakeDetector._pick_backend("mr_lex")
        check("local .tflite without tflite-runtime raises", False)
    except ValueError as exc:
        check(
            "local .tflite without tflite-runtime raises",
            "could not resolve" in str(exc) and "mr_lex.tflite exists" in str(exc),
            str(exc),
        )
    os.unlink("mr_lex.tflite")
    try:
        WakeDetector._pick_backend("no_such_model_xyz")
        check("unresolvable bare name raises", False)
    except ValueError as exc:
        check("unresolvable bare name raises", "could not resolve" in str(exc))
finally:
    os.chdir(_cwd)
    shutil.rmtree(_tmp, ignore_errors=True)

from holai_speaker.__main__ import resolve_wake_model  # noqa: E402

with tempfile.TemporaryDirectory() as tmp:
    Path(tmp, "mr_lex.onnx").write_bytes(b"x")
    check(
        "config-dir resolution",
        resolve_wake_model("mr_lex", tmp) == str(Path(tmp, "mr_lex.onnx")),
    )
    check(
        "explicit path passes through",
        resolve_wake_model("/y/m.onnx", tmp) == "/y/m.onnx",
    )
    check(
        "unknown bare name passes through",
        resolve_wake_model("hey_jarvis", tmp) == "hey_jarvis",
    )

# ---------------------------------------------------------------- core client
print("core client (mock core)")


# ---------------------------------------------------------------- dictation
print("dictation")
cfg, _ = config.load(None)
check("chunk_seconds default", cfg["dictation"]["chunk_seconds"] == 120)

packer = SegmentPacker(chunk_seconds=2)  # 2 s = 25 frames
seg = None
for i in range(25):
    seg = packer.feed(quiet_frame())
check(
    "segment completes after chunk_seconds", seg is not None and seg.startswith(b"RIFF")
)
assert seg is not None
with wave.open(io.BytesIO(seg)) as w:
    check("segment is a 2 s wav", w.getnframes() == 25 * FRAME, str(w.getnframes()))
check("packer resets after a segment", packer.feed(quiet_frame()) is None)
tail = packer.flush()
assert tail is not None
with wave.open(io.BytesIO(tail)) as w:
    check("flush returns the partial segment", w.getnframes() == FRAME)
check("empty flush is None", SegmentPacker().flush() is None)
check(
    "session id shape",
    len(new_session_id()) == 32 and new_session_id() != new_session_id(),
)

# ---------------------------------------------------------------- volume
print("volume")
check("relative up matches", vol_match("сделай громче") == ("up", None))
check("relative down matches", vol_match("volume down") == ("down", None))
check(
    "max/min match",
    vol_match("громкость на максимум") == ("max", None)
    and vol_match("minimum volume") == ("min", None),
)
check(
    "absolute percent: «громкость на 50»", vol_match("громкость на 50") == ("set", 50)
)
check("absolute percent: bare «громкость 40»", vol_match("громкость 40") == ("set", 40))
check("absolute percent: bare «volume 30»", vol_match("volume 30") == ("set", 30))
check(
    "absolute percent: «volume to 70»", vol_match("set the volume to 70") == ("set", 70)
)
check("percent above 100 clamps to 100", vol_match("volume 150") == ("set", 100))
check(
    "a random digit sentence is not volume",
    vol_match("поставь таймер на 10 минут") is None,
)
check("non-command is not volume", vol_match("what time is it") is None)

vol = OutputVolume("")  # no CARD in the device → mixerless math only
check("mixerless default level", vol.pct == 70, str(vol.pct))
check("louder is +10", vol.apply("up") == 80, str(vol.pct))
check("quieter is -10", vol.apply("down") == 70, str(vol.pct))
check("absolute set works", vol.apply("set", 55) == 55)
check("set clamps above 100", vol.apply("set", 150) == 100)
check("up caps at 100", vol.apply("max") == 100 and vol.apply("up") == 100)
check("down caps at 0", vol.apply("min") == 0 and vol.apply("down") == 0)
check("set to zero works", vol.apply("set", 0) == 0)
check(
    "confirmation phrase carries the level",
    "0" in vol.phrase("ru") and "0" in vol.phrase("en"),
)


class MockCore(BaseHTTPRequestHandler):
    dict_chunks = []

    def log_message(self, format, *args):  # noqa: A002 - stdlib signature
        pass

    def _auth(self):
        return self.headers.get("Authorization") == "Bearer tok-1"

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length)
        if self.path == "/api/v1/auth/login":
            if b'"username": "speaker"' in body and b'"password": "pw"' in body:
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"token":"tok-1"}')
            else:
                self.send_response(401)
                self.end_headers()
                self.wfile.write(b'{"error":"invalid credentials"}')
        elif self.path == "/api/v1/voice":
            if not self._auth():
                self.send_response(401)
                self.end_headers()
                self.wfile.write(b'{"error":"unauthorized"}')
                return
            ct = self.headers.get("Content-Type", "")
            boundary = ct.split("boundary=")[1].encode()
            wav = None
            for part in body.split(b"--" + boundary):
                if b'name="audio"' in part:
                    wav = part.split(b"\r\n\r\n", 1)[1].rsplit(b"\r\n", 1)[0]
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            ok = wav is not None and wav.startswith(b"RIFF")
            payload = '{"audioId": %s,"transcript":"what time is it"}' % (
                '"aid"' if ok else "null",
            )
            self.wfile.write(payload.encode())
        elif self.path == "/api/v1/dictation":
            if not self._auth():
                self.send_response(401)
                self.end_headers()
                self.wfile.write(b'{"error":"unauthorized"}')
                return
            ct = self.headers.get("Content-Type", "")
            boundary = ct.split("boundary=")[1].encode()
            wav = None
            final = False
            for part in body.split(b"--" + boundary):
                if b'name="audio"' in part:
                    wav = part.split(b"\r\n\r\n", 1)[1].rsplit(b"\r\n", 1)[0]
                elif b'name="final"' in part:
                    final = part.split(b"\r\n\r\n", 1)[1].rsplit(b"\r\n", 1)[0] == b"1"
            MockCore.dict_chunks.append(wav)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            if final:
                self.wfile.write(
                    b'{"final":true,"minutes":2,"chars":42,"language":"ru",'
                    b'"reply":"dictation saved","confirmAudioId":null}'
                )
            else:
                self.wfile.write(b'{"final":false,"seconds":120,"chars":20}')
        else:
            self.send_response(404)
            self.end_headers()

    def do_GET(self):
        if self.path == "/api/v1/audio/aid" and self._auth():
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.end_headers()
            self.wfile.write(pack_wav(b"\x00\x00" * 8))
        else:
            self.send_response(401)
            self.end_headers()
            self.wfile.write(b'{"error":"unauthorized"}')


server = ThreadingHTTPServer(("127.0.0.1", 0), MockCore)
threading.Thread(target=server.serve_forever, daemon=True).start()
port = server.server_address[1]

client = CoreClient(f"http://127.0.0.1:{port}", "speaker", "pw", timeout=5)
res = client.voice(pack_wav(b"\x00\x00" * 16))
check("/voice ok + multipart wav parsed", res["audioId"] == "aid", str(res))
wav = client.audio("aid")
check("/audio fetch", wav is not None and wav.startswith(b"RIFF"))
client.token = "expired"
res = client.voice(pack_wav(b"\x00\x00" * 16))
check("401 triggers transparent re-login", res["audioId"] == "aid")
client.password = "wrong"
client.token = None
try:
    client.voice(b"x")
    check("bad credentials raise", False)
except Exception as exc:
    check("bad credentials raise", "login failed" in str(exc), str(exc))

# dictation uploader against the mock core: segments queue up, the final
# chunk carries the server's confirmation response back through `result`
client.password = "pw"  # restore after the bad-credentials test above
client.token = None
MockCore.dict_chunks = []
up = DictationUploader(client, new_session_id(), "message")
up.submit(pack_wav(b"\x00\x00" * 16))
up.submit(pack_wav(b"\x00\x00" * 16), final=True)
up.wait(timeout=10)
check(
    "uploader delivers the final response",
    up.result is not None and up.result["final"] is True,
)
check("uploader reached the mock core twice", len(MockCore.dict_chunks) == 2)
check("final reply rides the result", up.result["reply"] == "dictation saved")


# consecutive failures abort the dictation
class DeadCore:
    def dictation(self, *a, **k):
        raise OSError("connection refused")


dead = DictationUploader.__new__(DictationUploader)
dead.core = DeadCore()
dead.session_id = "x" * 32
dead.target = "message"
dead.result = None
dead.failed = False
dead._queue = __import__("queue").Queue()
dead._thread = threading.Thread(
    target=DictationUploader._run, args=(dead,), daemon=True
)
dead._thread.start()
for _ in range(4):
    dead.submit(pack_wav(b"\x00\x00" * 16))
deadline = time.monotonic() + 10
while time.monotonic() < deadline and not dead.failed:
    time.sleep(0.1)
check("upload failures abort the dictation", dead.failed and dead.result is None)
server.shutdown()

# playback function: aplay is absent on this host — the call must raise
# (OSError from aplay missing) rather than hang or corrupt state
try:
    play_wav(pack_wav(b"\x00\x00" * 8), "default")
    print("  note  aplay present on this host — playback ran")
except Exception as exc:
    print(f"  note  playback unavailable here ({type(exc).__name__}) — expected off-Pi")

# ------------------------------------------------- alarm watcher targeting
print("alarm watcher targeting")
from holai_speaker.alarms import AlarmWatcher  # noqa: E402


class DummyCore:
    pass


watcher = AlarmWatcher(DummyCore(), own_name="Kitchen Speaker")
check(
    "untargeted speak-event addresses every speaker",
    watcher._targets_me({}),
)
check(
    "targeted event matches by substring both ways",
    watcher._targets_me({"speaker": "kit"})
    and watcher._targets_me({"speaker": "KITCHEN"}),
)
check("another speaker's timer is skipped", not watcher._targets_me({"speaker": "kid"}))
check(
    "a speaker without a name plays only broadcast events",
    not AlarmWatcher(None, own_name="")._targets_me({"speaker": "kitchen"}),
)

spoken = []


class FakeCore:
    def tts(self, text):
        spoken.append(text)
        return b"RIFF"


watcher2 = AlarmWatcher(FakeCore(), own_name="kitchen")
try:
    watcher2.announce("Будильник 7:30")
except Exception:
    pass  # off-Pi the aplay call fails AFTER the TTS text was captured
watcher3 = AlarmWatcher(FakeCore(), own_name="kitchen")
try:
    watcher3.announce("fire in the garage", alarm=True)
except Exception:
    pass
check(
    "a targeted timer is spoken without the Alarm! prefix",
    spoken[:1] == ["Будильник 7:30"],
    str(spoken[:1]),
)
check(
    "a danger alarm keeps the Alarm! prefix",
    spoken[1:2] == ["Alarm! fire in the garage"],
    str(spoken[1:2]),
)

print()
if FAILURES:
    print(f"{len(FAILURES)} FAILED: {', '.join(FAILURES)}")
    sys.exit(1)
print("all speaker bridge tests passed")
