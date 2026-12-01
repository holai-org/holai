"""Capture, VAD, wav packing and playback — pure stdlib, no numpy.

The mic stream is an ``arecord`` subprocess producing raw 16-bit frames; the
2-Mic HAT captures stereo and the channels are downmixed to mono (the
pipeline contract is wav 16 kHz mono PCM).
"""

import io
import logging
import os
import struct
import subprocess
import tempfile
import threading
import time
import wave

log = logging.getLogger("speaker.audio")

FRAME_SAMPLES = 1280  # 80 ms at 16 kHz — aligns with openWakeWord frames
DEFAULT_PREROLL_MS = 320
CUE_GUARD_MS = 400  # beep tail + room echo decay after the confirmation cue


def downmix(raw, channels, mode="avg"):
    """Fold stereo/multichannel int16 frames to mono int16 bytes.

    ``mode="avg"`` averages the channels; ``mode="left"``/``"right"`` take
    a single channel — needed when a codec outputs the mic with inverted
    polarity on one channel, where averaging cancels the signal to silence.
    """
    if channels <= 1:
        return raw
    block = 2 * channels
    count = len(raw) // block
    if not count:
        return b""
    if mode in ("left", "right"):
        offset = 0 if mode == "left" else 2 * (channels - 1)
        values = struct.unpack(f"<{count * channels}h", raw[: count * block])
        return struct.pack(
            f"<{count}h", *(values[i * channels + offset] for i in range(count))
        )
    values = struct.unpack(f"<{count * channels}h", raw[: count * block])
    return struct.pack(
        f"<{count}h",
        *(
            sum(values[i * channels : (i + 1) * channels]) // channels
            for i in range(count)
        ),
    )


def rms(frame):
    """Root mean square of mono int16 bytes — the energy metric for the VAD."""
    if not frame:
        return 0
    values = struct.unpack(f"<{len(frame) // 2}h", frame)
    return int((sum(v * v for v in values) / len(values)) ** 0.5)


class MicStream:
    """Streaming capture from arecord; ``read_frame`` yields raw mono bytes."""

    def __init__(
        self, device, sample_rate=16000, channels=2, frame_samples=FRAME_SAMPLES
    ):
        self.device = device
        self.sample_rate = sample_rate
        self.channels = channels
        self.frame_samples = frame_samples
        self.frame_bytes = frame_samples * 2 * channels
        self.proc = subprocess.Popen(
            [
                "arecord",
                "-D",
                device,
                "-f",
                "S16_LE",
                "-r",
                str(sample_rate),
                "-c",
                str(channels),
                "-t",
                "raw",
                "-q",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        self._out = self.proc.stdout
        self._downmix_mode = "avg"
        self._check_frames = 0
        self._stereo_acc = 0
        self._mono_acc = 0
        self._stderr_lines = []
        self._stderr_thread = threading.Thread(target=self._drain_stderr, daemon=True)
        self._stderr_thread.start()
        log.info("mic stream started (%s, %d Hz, %d ch)", device, sample_rate, channels)

    def _drain_stderr(self):
        if self.proc.stderr is None:
            return
        for line in iter(self.proc.stderr.readline, b""):
            self._stderr_lines.append(line.decode("utf-8", "replace").strip())
            self._stderr_lines = self._stderr_lines[-10:]

    def error_text(self):
        """The last arecord stderr lines — why the stream died."""
        return " | ".join(self._stderr_lines[-3:]) or "arecord produced no error output"

    def read_frame(self):
        """One raw capture frame or None on stream end — blocking."""
        if self._out is None:
            return None
        buf = self._out.read(self.frame_bytes)
        if len(buf) < self.frame_bytes:
            return None
        mono = downmix(buf, self.channels, self._downmix_mode)
        # during the first seconds of capture, watch for cancelling channels:
        # the interleaved stereo is loud but the mono average is silent →
        # the codec outputs inverted L/R and averaging erases the signal
        if self._downmix_mode == "avg" and self.channels > 1:
            self._check_frames += 1
            self._stereo_acc += rms(buf)
            self._mono_acc += rms(mono)
            if self._check_frames >= 50:
                if self._stereo_acc > 1000 and self._mono_acc < self._stereo_acc / 20:
                    self._downmix_mode = "left"
                    log.warning(
                        "stereo channels cancel out (inverted L/R, stereo rms "
                        "%d vs mono %d) — using the left channel only",
                        self._stereo_acc // self._check_frames,
                        self._mono_acc // self._check_frames,
                    )
                self._check_frames = 0
                self._stereo_acc = 0
                self._mono_acc = 0
        return mono

    def close(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        try:
            self._stderr_thread.join(timeout=1)
        except RuntimeError:
            pass


class CommandRecorder:
    """Turns frame-level energy into a finished command capture.

    Feed mono frames starting at speech onset; ``feed`` returns
    ``"recording"`` while capturing, then ``"done"`` (a usable capture) or
    ``"discard"`` (too short — a bump or click, not speech).
    """

    def __init__(
        self,
        sample_rate,
        silence_ms=900,
        min_ms=400,
        max_ms=12000,
        energy_threshold=600,
        preroll_ms=DEFAULT_PREROLL_MS,
        min_speech_ms=1000,
        max_gap_ms=2500,
        no_speech_ms=2500,
    ):
        self.frame_bytes = FRAME_SAMPLES * 2
        self.frame_ms = FRAME_SAMPLES * 1000 // sample_rate
        self.silence_frames = max(1, silence_ms // self.frame_ms)
        self.min_frames = max(1, min_ms // self.frame_ms)
        self.max_frames = max(1, max_ms // self.frame_ms)
        self.preroll_frames = max(1, preroll_ms // self.frame_ms)
        # speech shorter than this is a wake-word tail or a false onset —
        # the first silence after it must NOT end the capture: in the
        # follow-up window the user says the wake word, breathes, and only
        # then gives the command (the capture holds both)
        self.min_speech_frames = max(1, min_speech_ms // self.frame_ms)
        # how long a capture may stay quiet after a SHORT speech burst
        # before it is given up — nothing followed, so it is discarded
        # (a lone wake word is never sent to the pipeline as a question)
        self.max_gap_frames = max(self.silence_frames, max_gap_ms // self.frame_ms)
        # how long a capture may run with NO speech at all before it is
        # dropped — must cover the natural pause after the confirmation cue
        # (the user hears the beep and only then starts talking)
        self.no_speech_frames = max(
            self.preroll_frames * 2, no_speech_ms // self.frame_ms
        )
        self.energy_threshold = energy_threshold
        self._preroll = []
        self._frames = []
        self._speech_frames = 0
        self._quiet_frames = 0
        self._guard = 0
        self.last_discard = "stream ended"

    def start(self, preroll=None, guard_frames=0):
        """Begin capturing; ``preroll`` carries the frames just before onset
        (the tail of the wake word) so they are not lost, ``guard_frames``
        drops the first frames after the cue beep (its tail and room echo
        are loud enough to count as speech and would end the capture
        before the user starts talking)."""
        self._frames = list(preroll or self._preroll[-self.preroll_frames :])
        self._speech_frames = 0
        self._quiet_frames = 0
        self._guard = guard_frames

    def feed(self, frame):
        if frame is None:
            self.last_discard = "stream ended"
            return "discard"
        if self._guard > 0:
            self._guard -= 1
            return "recording"  # beep tail — dropped entirely
        self._frames.append(frame)
        self._preroll = (self._preroll + [frame])[-self.preroll_frames :]
        if rms(frame) >= self.energy_threshold:
            self._speech_frames += 1
            self._quiet_frames = 0
        else:
            self._quiet_frames += 1
        total = len(self._frames)
        if self._speech_frames and self._quiet_frames >= self.silence_frames:
            if self._speech_frames >= self.min_speech_frames:
                # a real phrase finished — the trailing silence ends it
                if total >= self.min_frames:
                    return "done"
                self.last_discard = "too short ({:.1f} s < min {:.1f} s)".format(
                    total * self.frame_ms / 1000, self.min_frames * self.frame_ms / 1000
                )
                return "discard"
            if self._quiet_frames >= self.max_gap_frames:
                # short speech + long gap — a lone wake word / click that
                # never grew into a command: never a question, discard
                self.last_discard = "no command after {:.1f} s of speech".format(
                    self._speech_frames * self.frame_ms / 1000
                )
                return "discard"
            # short speech + short gap — keep listening: the command may
            # follow after the user's breath
        if total >= self.max_frames:
            return "done"
        if not self._speech_frames and total >= self.no_speech_frames:
            self.last_discard = "no speech within {:.1f} s".format(
                self.no_speech_frames * self.frame_ms / 1000
            )
            return "discard"  # no real speech followed the onset
        return "recording"

    def wav_bytes(self):
        return pack_wav(b"".join(self._frames), 16000)

    def stats(self):
        """(duration_seconds, rms) of the captured audio — quality diagnostics."""
        data = b"".join(self._frames)
        return len(data) / 2 / 16000, rms(data)


def pack_wav(mono_bytes, sample_rate=16000):
    """Wrap raw mono int16 PCM in a wav container (the /voice contract)."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(mono_bytes)
    return buf.getvalue()


def make_cue(sample_rate=16000):
    """Short two-tone 'ready' cue played after the wake word so the user
    knows the speaker is recording."""
    import math

    beeps = []
    for freq, ms in ((880, 90), (1175, 120)):
        n = sample_rate * ms // 1000
        vals = [
            int(11000 * math.sin(2 * math.pi * freq * i / sample_rate))
            for i in range(n)
        ]
        beeps.append(struct.pack(f"<{n}h", *vals))
        beeps.append(b"\x00" * (sample_rate * 40 // 1000 * 2))
    return pack_wav(b"".join(beeps), sample_rate)


def play_wav(wav_bytes, device="default"):
    """Play reply audio on the HAT's line-out; blocks until finished."""
    tmp = tempfile.NamedTemporaryFile(
        prefix="holai-reply-", suffix=".wav", delete=False
    )
    try:
        tmp.write(wav_bytes)
        tmp.close()
        subprocess.run(
            ["aplay", "-D", device, "-q", tmp.name],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    finally:
        try:
            os.unlink(tmp.name)
        except OSError:
            pass
