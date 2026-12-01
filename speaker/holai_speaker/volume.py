"""Local volume control — the bridge intercepts volume commands on the STT
transcript and adjusts its own ALSA output mixer directly (no core round
trip). After the change the new level is confirmed via the core's /tts.
"""

import logging
import re
import subprocess

log = logging.getLogger("speaker.volume")

STEP = 10  # percent points per "louder" / "quieter" (capped at 100 / 0)

# (action, pattern) — ru + en spoken forms
PATTERNS = [
    (
        "up",
        re.compile(
            r"\b(громче|погромче|громкость выше|сделай громче|volume up|louder|turn it up)\b",
            re.I,
        ),
    ),
    (
        "down",
        re.compile(
            r"\b(тише|потише|громкость ниже|убавь|volume down|quieter|turn it down)\b",
            re.I,
        ),
    ),
    (
        "max",
        re.compile(
            r"\b(максимальная громкость|громкость на максимум|max(imum)? volume)\b",
            re.I,
        ),
    ),
    (
        "min",
        re.compile(
            r"\b(минимальная громкость|громкость на минимум|min(imum)? volume)\b", re.I
        ),
    ),
    (
        "set",
        re.compile(
            r"\b(?:громкость(?: на| =)?|volume(?: to)?|звук на)\s*(\d{1,3})"
            r"(?:\s*(?:процент\S*|%|percent))?",
            re.I,
        ),
    ),
]


def match(text):
    """(action, value) for a volume command on the transcript, else None.

    An absolute percent ("громкость 40", "volume 30") clamps into 0..100 —
    "volume 150" is loud enough anyway: it becomes 100 instead of being
    ignored.
    """
    if not text:
        return None
    for action, pattern in PATTERNS:
        m = pattern.search(text)
        if m:
            value = None
            if action == "set" and m.group(1):
                value = max(0, min(100, int(m.group(1))))
            return action, value
    return None


class OutputVolume:
    """Reads and applies the 'PCM' playback volume of the bridge's output card."""

    def __init__(self, play_device):
        self.card = self._card_index(play_device)
        self.pct = self._read()

    def _card_index(self, play_device):
        m = re.search(r"CARD=([^,]+)", play_device or "")
        if not m:
            return None
        name = m.group(1)
        try:
            out = subprocess.run(
                ["aplay", "-l"], capture_output=True, text=True, timeout=5
            )
        except (OSError, subprocess.TimeoutExpired):
            return None
        for line in (out.stdout or "").splitlines():
            mm = re.match(rf"card (\d+): {re.escape(name)} \[", line)
            if mm:
                return int(mm.group(1))
        return None

    def _read(self):
        if self.card is None:
            return 70
        try:
            out = subprocess.run(
                ["amixer", "-c", str(self.card), "sget", "PCM"],
                capture_output=True,
                text=True,
                timeout=5,
            )
            m = re.search(r"\[(\d{1,3})%\]", out.stdout or "")
            return int(m.group(1)) if m else 70
        except (OSError, subprocess.TimeoutExpired):
            return 70

    def apply(self, action, value=None):
        """Apply a volume action; returns the new percentage (None = failed).

        Relative steps are ±STEP (10 points) and clamp at 100 / 0; an
        absolute percent clamps the same way.
        """
        if action == "up":
            target = self.pct + STEP
        elif action == "down":
            target = self.pct - STEP
        elif action == "max":
            target = 100
        elif action == "min":
            target = 0
        elif action == "set":
            if value is None:
                return None
            target = int(value)
        else:
            return None
        target = max(0, min(100, target))
        if self.card is not None:
            try:
                subprocess.run(
                    [
                        "amixer",
                        "-c",
                        str(self.card),
                        "sset",
                        "PCM",
                        str(round(target * 127 / 100)),
                    ],
                    capture_output=True,
                    timeout=5,
                    check=True,
                )
            except (
                OSError,
                subprocess.TimeoutExpired,
                subprocess.CalledProcessError,
            ) as exc:
                log.warning("volume set failed: %s", exc)
                return None
        self.pct = target
        return self.pct

    def phrase(self, lang):
        """Confirmation text, spoken through the core's /tts."""
        if lang and lang.startswith("ru"):
            return f"Громкость {self.pct} процентов"
        return f"Volume {self.pct} percent"
