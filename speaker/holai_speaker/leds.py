"""APA102 status LEDs on the ReSpeaker 2-Mic HAT (graceful degradation).

The HAT exposes its 3 LEDs on ``/dev/spidev0.1`` (bus 0.0 is taken by the
wm8960 codec). If spidev is missing or the device is not writable the strip
becomes a no-op and the bridge keeps running.
"""

import logging

log = logging.getLogger("speaker.leds")

COLORS = {
    "idle": (255, 255, 255),
    "recording": (0, 0, 255),
    "dictating": (128, 0, 255),
    "thinking": (255, 140, 0),
    "speaking": (0, 255, 0),
    "followup": (0, 120, 0),
    "error": (255, 0, 0),
    "off": (0, 0, 0),
}

BRIGHTNESS = {  # APA102 5-bit global brightness per state
    "idle": 2,
    "recording": 31,
    "dictating": 31,
    "thinking": 31,
    "speaking": 31,
    "followup": 4,
    "error": 31,
    "off": 0,
}


class LedStrip:
    def __init__(self, enabled=True, spi_bus=0, spi_dev=1, count=3, brightness=31):
        self.count = count
        self._max_brightness = brightness
        self.state = "off"
        self._spi = None
        if not enabled:
            log.info("LEDs disabled in config")
            return
        try:
            import spidev

            self._spi = spidev.SpiDev()
            self._spi.open(spi_bus, spi_dev)
            self._spi.max_speed_hz = 8000000
            self._spi.mode = 0
            log.info("LED strip on spidev%d.%d (%d px)", spi_bus, spi_dev, count)
        except Exception as exc:
            log.warning("LEDs unavailable (%s) — running without status feedback", exc)
            self._spi = None

    def set(self, state):
        self.state = state
        if not self._spi:
            return
        color = COLORS.get(state, COLORS["off"])
        level = min(BRIGHTNESS.get(state, 0), self._max_brightness)
        frame = b"\x00\x00\x00\x00"
        for _ in range(self.count):
            frame += bytes([0xE0 | (level & 0x1F), color[2], color[1], color[0]])
        frame += b"\xff" * ((self.count + 1) // 2) + b"\x00" * self.count
        try:
            self._spi.xfer2(list(frame))
        except Exception as exc:
            log.warning("LED write failed (%s) — disabling strip", exc)
            self.close()

    def close(self):
        if self._spi:
            try:
                self._spi.close()
            except Exception:
                pass
            self._spi = None
