"""Configuration loading for the speaker bridge.

Defaults cover the stock ReSpeaker 2-Mic HAT setup; every key in
config.yaml overrides exactly one default (deep merge).
"""

import os
import yaml

DEFAULTS = {
    "core": {
        "url": "http://holai.local:8080",
        "username": "",
        "password": "",
        "timeout": 45,
    },
    "audio": {
        "mic_device": "plughw:CARD=aic3104soundcar,DEV=0",
        "play_device": "default",
        "channels": 2,
        "sample_rate": 16000,
        "cue": True,
        "debug_dump": False,
    },
    "wake": {
        "model": "hey_jarvis",
        "threshold": 0.5,
    },
    "record": {
        "silence_ms": 900,
        "min_ms": 400,
        "max_ms": 12000,
        "energy_threshold": 600,
        "min_level": 600,
        "min_speech_ms": 1000,
        "max_gap_ms": 2500,
        "no_speech_ms": 2500,
    },
    "followup": {
        "window_ms": 10000,
        "energy_threshold": 800,
        "echo_ms": 500,
    },
    "dictation": {
        "chunk_seconds": 120,
    },
    "alarms": {
        "enabled": True,
        "poll_seconds": 5,
    },
    "speaker": {
        # this device's own name — targeted alarms/timers ("timer in the
        # kitchen") announce only on the matching speaker; empty = this
        # speaker plays broadcast events (danger alarms, untargeted alarms)
        "name": "",
    },
    "consent": {
        "enabled": True,
        "poll_seconds": 2,
        "answer_seconds": 5,
    },
    "leds": {
        "enabled": True,
        "spi_bus": 0,
        "spi_dev": 1,
        "count": 3,
        "brightness": 31,
    },
}


def _merge(base, extra):
    out = dict(base)
    for key, value in (extra or {}).items():
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _merge(out[key], value)
        else:
            out[key] = value
    return out


def load(path):
    """Read a config.yaml; returns (config, missing_keys).

    ``config`` carries the merged defaults; ``missing_keys`` lists required
    settings that are still empty so the caller can fail with a helpful
    message instead of a 401 loop.
    """
    data = {}
    if path and os.path.exists(path):
        with open(path, "r", encoding="utf-8") as fh:
            data = yaml.safe_load(fh) or {}
    cfg = _merge(DEFAULTS, data)
    cfg["core"]["url"] = str(cfg["core"]["url"]).rstrip("/")
    # where config.yaml lives — bare wake-model filenames are resolved here
    cfg["_config_dir"] = os.path.dirname(os.path.abspath(path)) if path else os.getcwd()
    missing = []
    if not cfg["core"]["url"]:
        missing.append("core.url")
    if not str(cfg["core"]["username"] or "").strip():
        missing.append("core.username")
    if not str(cfg["core"]["password"] or "").strip():
        missing.append("core.password")
    return cfg, missing
