"""Consent watcher — the speaker's voice for AI permission requests.

The core's AI permission gate (docs/architecture.md "AI permissions &
consent") pauses an actuating tool call or an external provider call until
the user answers. On the phones the answer is a dialog; here the watcher
SPEAKS the question and captures a spoken yes/no answer, then posts it to
POST /consent/respond.

Requests for the speaker user appear only while the main thread waits
inside POST /voice — the shared mic stream is idle then, so the watcher
may read frames from it directly (the capture callback provided by
__main__). Without STT (core returns 502) or a capture failure the
request is DENIED — never silently allowed.
"""

import io
import logging
import threading
import wave

from .audio import play_wav

log = logging.getLogger("speaker.consent")

# safety-first parsing: an unclear answer is a NO
_YES = {
    "yes",
    "yeah",
    "yep",
    "sure",
    "ok",
    "okay",
    "please",
    "do it",
    "go ahead",
    "allow",
    "да",
    "давай",
    "хорошо",
    "ладно",
    "угу",
    "конечно",
    "разрешаю",
    "включи",
    "ja",
    "gerne",
    "einverstanden",
    "mach",
    "sí",
    "si",
    "claro",
    "vale",
    "adelante",
    "permite",
    "tak",
    "dobrze",
    "okej",
    "ok",
    "włączaj",
    "oui",
    "d'accord",
    "d'accord",
    "vas-y",
    "autorisé",
    "ja",
    "graag",
    "prima",
    "doen",
}
_NO = {
    "no",
    "nope",
    "don't",
    "dont",
    "stop",
    "cancel",
    "never",
    "нет",
    "не надо",
    "нельзя",
    "отмена",
    "стоп",
    "nein",
    "nicht",
    "stopp",
    "abbrechen",
    "no",
    "pare",
    "para",
    "cancela",
    "nunca",
    "nie",
    "nie wolno",
    "zatrzymaj",
    "anuluj",
    "non",
    "pas",
    "arrête",
    "annule",
    "jamais",
    "nee",
    "niet",
    "stop",
    "annuleer",
    "nooit",
}


def parse_yes_no(text):
    """True/False/None — None means 'could not understand' (→ deny)."""
    t = (text or "").lower().strip()
    if not t:
        return None
    has_yes = any(w in t for w in _YES)
    has_no = any(w in t for w in _NO)
    if has_no:
        return False  # a "no, ... but yes" muddle is a NO
    if has_yes:
        return True
    return None


class ConsentWatcher(threading.Thread):
    daemon = True

    def __init__(
        self, core, capture, answer_seconds=5.0, poll_seconds=2.0, play_device="default"
    ):
        super().__init__(name="consent-watcher", daemon=True)
        self.core = core
        self.capture = capture  # callable(seconds) -> wav bytes | None
        self.answer_seconds = max(2.0, float(answer_seconds))
        self.poll = max(1.0, float(poll_seconds))
        self.device = play_device
        self._stop = threading.Event()
        self._stt_dead_logged = False

    def stop(self):
        self._stop.set()

    def run(self):
        log.info("consent watcher polling every %.0fs", self.poll)
        while not self._stop.wait(self.poll):
            try:
                requests = self.core.consent_pending()
            except Exception as exc:  # noqa: BLE001 — the watcher never dies
                msg = str(exc)
                if "502" in msg or "404" in msg or "Connection" in msg:
                    # an older core (no consent endpoints) or the core down —
                    # do not spam the log for a feature that is simply absent
                    if not self._stt_dead_logged:
                        log.info("consent endpoints unavailable (%s) — idling", msg)
                        self._stt_dead_logged = True
                    continue
                log.warning("consent poll error: %s", exc)
                continue
            self._stt_dead_logged = False
            for req in requests:
                self.answer(req)

    def answer(self, req):
        name = str(req.get("name") or req.get("key") or "this action")
        rid = str(req.get("id") or "")
        if not rid:
            return
        log.info("consent request %s: %s — asking aloud", rid[:8], name)
        wav = self.core.tts(f"Permission request. May I use {name}? Say yes or no.")
        if wav:
            try:
                play_wav(wav, device=self.device)
            except OSError as exc:
                log.warning("consent question playback failed: %s", exc)
        answer_wav = self.capture(self.answer_seconds)
        decision = None
        if answer_wav:
            try:
                res = self.core.stt(answer_wav)
                decision = parse_yes_no(res.get("text"))
                log.info("consent answer heard: %r → %s", res.get("text"), decision)
            except Exception as exc:  # noqa: BLE001
                log.warning("consent STT failed: %s", exc)
        allow = decision is True  # unclear → deny, never guess
        try:
            self.core.consent_respond(rid, allow)
        except Exception as exc:  # noqa: BLE001
            log.warning("consent respond failed: %s", exc)
            return
        if not allow:
            note = self.core.tts("Not allowed. You can approve it in the app.")
            if note:
                try:
                    play_wav(note, device=self.device)
                except OSError:
                    pass

    @staticmethod
    def wav_bytes_from_frames(frames, sample_rate=16000):
        """Pack raw 16-bit mono frames into a wav container."""
        buf = io.BytesIO()
        with wave.open(buf, "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(sample_rate)
            w.writeframes(b"".join(frames))
        return buf.getvalue()
