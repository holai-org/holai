"""Long dictation for the speaker bridge.

The wake word STARTS a dictation via the normal /voice pipeline (the server
answers `tool: dictation`); from then on frames stream into wav SEGMENTS
(`chunk_seconds`, default 2 min) that a background thread uploads to
`POST /dictation` — the STT transcribes each chunk while the user keeps
talking. The wake word STOPS the dictation: the partial segment is flushed
as the final chunk, the core delivers the transcript to the target
(conversation feed / Google Doc / Obsidian note) and the spoken
confirmation comes back in the final response.
"""

import logging
import queue
import threading

from .audio import pack_wav

log = logging.getLogger("speaker.dictation")

RETRY_UPLOADS = 1  # one silent retry per segment
MAX_CONSECUTIVE_FAILS = 3  # then the dictation is aborted locally


class SegmentPacker:
    """Folds a frame stream into chunk_seconds wav segments."""

    def __init__(self, chunk_seconds=120, sample_rate=16000):
        self.frame_ms = 80  # FRAME_SAMPLES at 16 kHz
        self.max_frames = max(1, chunk_seconds * 1000 // self.frame_ms)
        self._frames = []

    def feed(self, frame):
        """Returns the finished segment wav or None."""
        self._frames.append(frame)
        if len(self._frames) >= self.max_frames:
            out = pack_wav(b"".join(self._frames))
            self._frames = []
            return out
        return None

    def flush(self):
        """The partial segment (or None when nothing recorded yet)."""
        if not self._frames:
            return None
        out = pack_wav(b"".join(self._frames))
        self._frames = []
        return out


class DictationUploader:
    """Background uploader: segments are queued and POSTed one at a time
    (the server transcribes synchronously, so uploads must not overlap).

    The thread feeds back through `result` — set when a response carries
    `final: true` (either the user-stopped final chunk or a server-forced
    cap finalization) — and `failed` after too many consecutive failures.
    """

    def __init__(self, core, session_id, target):
        self.core = core
        self.session_id = session_id
        self.target = target
        self.result = None  # the FINAL response JSON (reply, text, …)
        self.failed = False
        self._queue = queue.Queue()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def submit(self, wav_bytes, final=False):
        self._queue.put((wav_bytes, final))

    def wait(self, timeout=180):
        """Block until the queue drains and a result (or failure) exists."""
        import time

        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if self.result or self.failed:
                return
            time.sleep(0.2)

    def _run(self):
        fails = 0
        while True:
            item = self._queue.get()
            if item is None:
                return
            wav, final = item
            ok = False
            for attempt in range(1 + RETRY_UPLOADS):
                try:
                    resp = self.core.dictation(self.session_id, wav, self.target, final)
                    ok = True
                    fails = 0
                    if resp.get("final"):
                        self.result = resp
                    elif resp.get("forced"):
                        self.result = resp  # the server finalized at its cap
                    break
                except Exception as exc:
                    log.warning(
                        "dictation chunk upload failed (attempt %d): %s",
                        attempt + 1,
                        exc,
                    )
            if not ok:
                fails += 1
                if fails >= MAX_CONSECUTIVE_FAILS:
                    log.error(
                        "dictation aborted — %d consecutive upload failures", fails
                    )
                    self.failed = True
                    return


def new_session_id():
    import uuid

    return uuid.uuid4().hex
