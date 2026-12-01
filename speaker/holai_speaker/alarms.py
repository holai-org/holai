"""Alarm watcher — the speaker's ear for dangerous and targeted events.

The core tags every published event with a priority (normal / moderate /
alarm — rules are set manually in the dashboard, docs/speaker.md
"Alarms"). The watcher polls GET /events/alarms every few seconds:

- every ALARM-priority event (a danger rule, e.g. fire) is spoken through
  the TTS pipeline at playback volume with an "Alarm! " prefix — a fire
  alarm must reach ears that are not looking at a phone, so every speaker
  announces it;
- moderate events carrying `speak: true` (orbit alarms/timers set by voice)
  are spoken WITHOUT the prefix — and only on the speaker the alarm
  targets (payload `speaker`, matched against this device's configured
  name); untargeted ones play on every speaker. Plain moderate pushes
  stay on the phones — the speaker remains quiet for them.
"""

import logging
import threading
import time

from .audio import play_wav

log = logging.getLogger("speaker.alarms")


class AlarmWatcher(threading.Thread):
    daemon = True

    def __init__(self, core, poll_seconds=5.0, play_device="default", own_name=""):
        super().__init__(name="alarm-watcher", daemon=True)
        self.core = core
        self.poll = max(1.0, float(poll_seconds))
        self.device = play_device
        self.own_name = (own_name or "").strip().lower()
        self._since = ""  # ISO ts of the last seen alarm event
        self._stop = threading.Event()

    def stop(self):
        self._stop.set()

    def _targets_me(self, ev):
        """A speak-event without a target addresses every speaker; a
        targeted one announces only on the matching device (substring
        match both ways, so 'kit' hits a speaker named 'kitchen')."""
        target = str(ev.get("speaker") or "").strip().lower()
        if not target:
            return True
        if not self.own_name:
            return False
        return target in self.own_name or self.own_name in target

    def run(self):
        log.info("alarm watcher polling every %.0fs", self.poll)
        while not self._stop.wait(self.poll):
            try:
                events = self.core.alarms_since(self._since)
            except Exception as exc:  # noqa: BLE001 — the watcher never dies
                log.warning("alarm poll error: %s", exc)
                continue
            for ev in events:
                ts = str(ev.get("ts") or "")
                if ts > self._since:
                    self._since = ts
                if ev.get("priority") == "alarm":
                    self.announce(str(ev.get("text") or ""), alarm=True)
                    continue
                if not ev.get("speak"):
                    continue  # a plain moderate push belongs to the phones
                if not self._targets_me(ev):
                    continue  # another speaker's timer
                self.announce(str(ev.get("text") or ""))

    def announce(self, text, alarm=False):
        """Speak immediately — synthesize then play, loud. A danger alarm
        gets the "Alarm! " prefix; a targeted timer/alarm is spoken as-is."""
        if not text.strip():
            return
        try:
            wav = self.core.tts(f"Alarm! {text}" if alarm else text)
            if not wav:
                log.warning("alarm TTS unavailable — announcement skipped")
                return
            play_wav(wav, device=self.device)
            log.info("alarm announced: %s", text[:120])
        except Exception as exc:  # noqa: BLE001
            log.error("alarm announcement failed: %s", exc)
