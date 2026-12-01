"""openWakeWord wrapper — lazy import so the bridge imports without it.

The model runs on the raw mic frames (16 kHz mono int16); scores are
compared against ``wake.threshold`` in the caller. The inference backend is
auto-detected: tflite-runtime when importable, otherwise onnxruntime
(tflite-runtime has no wheels for Python >= 3.13, e.g. Raspberry Pi OS
Trixie) — with onnxruntime the model resolves to its .onnx variant.
"""

import logging
import os
import time

log = logging.getLogger("speaker.wake")


class WakeDetector:
    def __init__(self, model="hey_jarvis", threshold=0.5):
        self.threshold = threshold
        self._peak = 0.0
        self._last_log = time.monotonic()
        self._model = None
        try:
            import numpy as np
            from openwakeword.model import Model

            self._np = np
            framework, spec = self._pick_backend(model)
            self._model = Model(
                wakeword_models=[spec],
                inference_framework=framework,
            )
            log.info(
                "wake word model loaded: %s (%s, threshold %.2f)",
                spec,
                framework,
                threshold,
            )
        except Exception as exc:  # hardware-free imports and bad installs land here
            log.error("wake word engine unavailable: %s", exc)
            raise

    @staticmethod
    def _pick_backend(model):
        """Return (framework, model spec) for the best available backend."""
        spec = model
        if spec.endswith(".onnx"):
            return "onnx", spec
        if spec.endswith(".tflite"):
            try:
                import tflite_runtime

                return "tflite", spec
            except ImportError:
                raise ValueError(
                    f"tflite model '{spec}' needs tflite-runtime, which has "
                    "no wheels for Python >= 3.13 — use an .onnx model instead"
                )
        # a bare name: a custom .onnx/.tflite next to config.yaml (cwd) wins,
        # then a bundled pretrained name; the backend follows the file
        if os.path.exists(spec + ".onnx"):
            return "onnx", spec + ".onnx"
        hint = ""
        if os.path.exists(spec + ".tflite"):
            try:
                import tflite_runtime

                return "tflite", spec + ".tflite"
            except ImportError:
                # .tflite file exists but cannot run here — try bundled,
                # and tell the user their local file was found but unusable
                hint = (
                    f" (local {model}.tflite exists but tflite-runtime "
                    "is not installable on this Python — rename it to "
                    f"{model}.onnx or give the path to an .onnx model)"
                )
        try:
            import tflite_runtime

            return "tflite", spec
        except ImportError:
            pass
        try:
            import onnxruntime  # noqa: F401
            import openwakeword

            paths = openwakeword.get_pretrained_model_paths("onnx")
        except ImportError:
            raise ValueError(
                f"could not resolve wake model '{model}': no local "
                f"{model}.onnx found and openwakeword/onnxruntime are not "
                "installed" + hint
            )
        wanted = model.replace(" ", "_")
        matches = [p for p in paths if wanted in os.path.basename(p)]
        if not matches:
            raise ValueError(
                f"could not resolve wake model '{model}': not a local file "
                f"({model}.onnx next to config.yaml) and not a bundled name" + hint
            )
        return "onnx", matches[0]

    def feed(self, mono_frame):
        """Feed one mono int16 frame; True when the wake word fires.

        The peak score of each 3 s window is logged at INFO when it passes
        0.05 — tune wake.threshold against the logged peaks.
        """
        if self._model is None:
            raise RuntimeError("wake word engine was not loaded")
        chunk = self._np.frombuffer(mono_frame, dtype=self._np.int16)
        scores = self._model.predict(chunk)
        if scores:
            peak = max(scores.values())
            now = time.monotonic()
            if peak > self._peak:
                self._peak = peak
            if now - self._last_log >= 3.0:
                if self._peak >= 0.05:
                    log.info("wake scores peak %.2f over the last 3 s", self._peak)
                self._peak = 0.0
                self._last_log = now
        for score in scores.values():
            if score >= self.threshold:
                self._model.reset()
                self._peak = 0.0
                self._last_log = time.monotonic()
                return True
        return False
