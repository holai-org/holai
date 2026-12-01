"""Entry point + main state loop of the holai speaker bridge.

States: idle → wake word → recording → thinking → speaking →
follow-up window → idle. Every command goes through `POST /voice`
exactly like the Flutter client's voice button.
"""

import argparse
import logging
import os
import signal
import subprocess
import sys
import time

from . import config
from .audio import (
    CUE_GUARD_MS,
    CommandRecorder,
    FRAME_SAMPLES,
    MicStream,
    make_cue,
    play_wav,
    rms,
)
from .core import CoreClient, CoreError
from .dictation import DictationUploader, SegmentPacker, new_session_id
from .leds import LedStrip
from . import volume
from .alarms import AlarmWatcher
from .consent import ConsentWatcher

log = logging.getLogger("speaker")

ERROR_MS = 4000  # how long the red state burns after a failure


def run(cfg):
    leds = LedStrip(
        enabled=cfg["leds"]["enabled"],
        spi_bus=int(cfg["leds"]["spi_bus"]),
        spi_dev=int(cfg["leds"]["spi_dev"]),
        count=int(cfg["leds"]["count"]),
        brightness=int(cfg["leds"]["brightness"]),
    )
    core = CoreClient(
        cfg["core"]["url"],
        cfg["core"]["username"],
        cfg["core"]["password"],
        timeout=int(cfg["core"]["timeout"]),
    )
    stream = MicStream(
        cfg["audio"]["mic_device"],
        sample_rate=int(cfg["audio"]["sample_rate"]),
        channels=int(cfg["audio"]["channels"]),
        frame_samples=FRAME_SAMPLES,
    )
    # the wake engine is the heaviest import — load it last so mic/LED
    # misconfigurations are visible before it
    from .wake import WakeDetector

    wake = WakeDetector(
        resolve_wake_model(cfg["wake"]["model"], cfg["_config_dir"]),
        float(cfg["wake"]["threshold"]),
    )
    recorder = CommandRecorder(
        int(cfg["audio"]["sample_rate"]),
        silence_ms=int(cfg["record"]["silence_ms"]),
        min_ms=int(cfg["record"]["min_ms"]),
        max_ms=int(cfg["record"]["max_ms"]),
        energy_threshold=int(cfg["record"]["energy_threshold"]),
        min_speech_ms=int(cfg["record"]["min_speech_ms"]),
        max_gap_ms=int(cfg["record"]["max_gap_ms"]),
        no_speech_ms=int(cfg["record"]["no_speech_ms"]),
    )
    out_volume = volume.OutputVolume(cfg["audio"]["play_device"])
    min_level = int(cfg["record"]["min_level"])

    # alarm watcher — ALARM-priority events are spoken out loud the moment
    # they appear (docs/speaker.md "Alarms"); targeted alarms/timers
    # (payload speak+speaker) ring only on the matching device. Starts
    # after the first login.
    if cfg["alarms"]["enabled"]:
        AlarmWatcher(
            core,
            poll_seconds=float(cfg["alarms"]["poll_seconds"]),
            play_device=cfg["audio"]["play_device"],
            own_name=cfg.get("speaker", {}).get("name", ""),
        ).start()

    # consent watcher — AI permission requests are SPOKEN and answered with
    # a yes/no capture (docs/speaker.md "Consent"). Requests for the speaker
    # user appear only while the main thread waits inside core.voice(), so
    # the shared mic stream is free and the watcher reads it directly.
    if cfg["consent"]["enabled"]:

        def capture_answer(seconds):
            frames = []
            end = time.monotonic() + float(seconds)
            while time.monotonic() < end:
                frame = stream.read_frame()
                if frame is None:
                    break  # mic died mid-answer — treat as unclear (deny)
                frames.append(frame)
            if not frames:
                return None
            return ConsentWatcher.wav_bytes_from_frames(
                frames, int(cfg["audio"]["sample_rate"])
            )

        ConsentWatcher(
            core,
            capture=capture_answer,
            answer_seconds=float(cfg["consent"]["answer_seconds"]),
            poll_seconds=float(cfg["consent"]["poll_seconds"]),
            play_device=cfg["audio"]["play_device"],
        ).start()

    # dictation session — set when the core answers a spoken start command
    dict_packer = None
    dict_uploader = None

    def finalize_dictation(resp):
        """Play the saved-confirmation and return to the normal flow.

        resp['audioId'] is the FULL recording's media id — replaying it
        would take an hour; the confirmation is the `reply` text, fetched
        from the TTS cache (confirmAudioId) or synthesized on the spot.
        """
        nonlocal dict_packer, dict_uploader, following, state_until
        dict_packer = None
        dict_uploader = None
        if not resp:
            log.warning("dictation ended without a confirmation response")
            open_followup()
            return
        log.info(
            "dictation saved: %s min, %s chars, target %s",
            resp.get("minutes"),
            resp.get("chars"),
            (resp.get("delivered") or {}).get("target"),
        )
        reply = resp.get("reply")
        confirm = resp.get("confirmAudioId")
        wav = None
        if confirm:
            wav = core.audio(confirm)
        if not wav and reply:
            wav = core.tts(reply, resp.get("language"))
        if wav:
            set_state("speaking")
            try:
                play_wav(wav, cfg["audio"]["play_device"])
            except (OSError, KeyboardInterrupt) as exc:
                log.warning("dictation confirmation playback failed: %s", exc)
        open_followup()

    state = "idle"
    state_until = 0.0  # error / followup deadlines
    hold_until = 0.0  # follow-up echo guard (reverb right after a reply)
    following = False  # a follow-up window is open
    cue_wav = (
        make_cue(int(cfg["audio"]["sample_rate"])) if cfg["audio"]["cue"] else None
    )

    def set_state(name):
        nonlocal state, state_until
        state = name
        leds.set(name)
        if name == "error":
            state_until = time.monotonic() + ERROR_MS / 1000

    def idle():
        nonlocal following
        following = False
        set_state("idle")

    def open_followup():
        """Open the follow-up window after an ANSWER — playback just ended,
        so a short echo guard keeps the reply's reverb (and any buffered
        echo frames) from starting a phantom capture."""
        nonlocal following, state_until, hold_until
        window = int(cfg["followup"]["window_ms"])
        if window > 0:
            following = True
            set_state("followup")
            state_until = time.monotonic() + window / 1000
            hold_until = time.monotonic() + int(cfg["followup"]["echo_ms"]) / 1000
        else:
            idle()

    set_state("idle")
    log.info("speaker bridge running (core %s)", cfg["core"]["url"])

    running = True

    def stop(_sig, _frame):
        nonlocal running
        running = False

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)

    preroll = []
    mic_diag_logged = False
    while running:
        frame = stream.read_frame()
        if frame is None:  # arecord died — restart it rather than spin
            err = stream.error_text()
            log.error("mic stream ended (%s) — restarting capture", err)
            if (
                "Unknown PCM" in err or "No such file or directory" in err
            ) and not mic_diag_logged:
                mic_diag_logged = True
                try:
                    cards = subprocess.run(
                        ["arecord", "-l"],
                        capture_output=True,
                        text=True,
                        timeout=5,
                    )
                    listing = (cards.stdout + cards.stderr).strip()
                    log.error(
                        "unknown ALSA device %r — available capture cards:\n%s",
                        cfg["audio"]["mic_device"],
                        listing or "(none listed)",
                    )
                except Exception as exc:
                    log.error("could not list capture cards: %s", exc)
            stream.close()
            try:
                stream.__init__(
                    cfg["audio"]["mic_device"],
                    sample_rate=int(cfg["audio"]["sample_rate"]),
                    channels=int(cfg["audio"]["channels"]),
                    frame_samples=FRAME_SAMPLES,
                )
            except Exception as exc:
                log.error("mic restart failed: %s", exc)
                set_state("error")
            time.sleep(2)  # backoff — a broken device must not hot-loop
            continue

        preroll = (preroll + [frame])[-recorder.preroll_frames :]
        now = time.monotonic()

        if state == "error":
            if now >= state_until:
                idle()
            continue

        if state == "idle":
            if wake.feed(frame):
                log.info("wake word detected")
                # confirmation cue — the user hears the two-tone beep and
                # knows recording started
                played = False
                if cue_wav:
                    try:
                        play_wav(cue_wav, cfg["audio"]["play_device"])
                        played = True
                    except OSError as exc:
                        log.warning("cue playback failed: %s", exc)
                if played:
                    # the beep's tail and its room echo are loud enough to
                    # count as speech — drop them, or the capture ends
                    # before the user starts talking
                    recorder.start(
                        guard_frames=max(1, CUE_GUARD_MS // recorder.frame_ms)
                    )
                else:
                    recorder.start(preroll[:-1])
                set_state("recording")
            continue

        if state == "followup":
            if now < hold_until:
                continue  # echo guard — the reply's reverb is still ringing
            # speech onset opens the recording; the wake word ALSO works and
            # wins the race if the model fires first (fresh command)
            if wake.feed(frame):
                recorder.start(preroll[:-1])
                set_state("recording")
                continue
            # a simple two-frame onset check keeps TV noise mostly out
            if rms(frame) >= int(cfg["followup"]["energy_threshold"]):
                recorder.start(preroll[:-1])
                set_state("recording")
                continue
            if now >= state_until:
                idle()
            continue

        if state == "dictating":
            if not dict_packer or not dict_uploader:
                idle()  # stale state — never possible, but stay safe
                continue
            # every frame goes to BOTH the wake detector (it ends the
            # dictation) and the segment packer (chunks upload in the
            # background while the user keeps talking)
            segment = dict_packer.feed(frame)
            if segment:
                dict_uploader.submit(segment)
            if dict_uploader.failed:
                log.error("dictation aborted (uploads keep failing)")
                dict_packer = None
                dict_uploader = None
                set_state("error")
                continue
            if dict_uploader.result:
                # the server finalized on its own (duration cap reached)
                finalize_dictation(dict_uploader.result)
                continue
            if wake.feed(frame):
                log.info("wake word detected — ending dictation")
                final_segment = dict_packer.flush()
                if final_segment:
                    dict_uploader.submit(final_segment, final=True)
                dict_uploader.wait()
                finalize_dictation(
                    None if dict_uploader.failed else dict_uploader.result
                )
            continue

        if state == "recording":
            verdict = recorder.feed(frame)
            if verdict == "recording":
                continue
            if verdict == "discard":
                log.info("capture discarded (%s)", recorder.last_discard)
                set_state("followup" if following else "idle")
                if following:
                    state_until = (
                        time.monotonic() + int(cfg["followup"]["window_ms"]) / 1000
                    )
                continue
            # a full capture — quality gate: near-silent captures make the
            # STT hallucinate ("you", "thank you") and the provider answers
            # phantom questions
            set_state("thinking")
            duration, level = recorder.stats()
            if level < min_level:
                log.info("capture discarded (too quiet: rms %d < %d)", level, min_level)
                set_state("followup" if following else "idle")
                if following:
                    state_until = (
                        time.monotonic() + int(cfg["followup"]["window_ms"]) / 1000
                    )
                continue
            log.info("capture ready: %.1f s, rms %d", duration, level)
            wav_bytes = recorder.wav_bytes()
            if cfg["audio"]["debug_dump"]:
                try:
                    with open("/tmp/holai-last-command.wav", "wb") as fh:
                        fh.write(wav_bytes)
                    log.info("capture dumped to /tmp/holai-last-command.wav")
                except OSError as exc:
                    log.warning("capture dump failed: %s", exc)
            try:
                # announce who is asking — a media play command defaults to
                # THIS speaker's player ("play some jazz" in the kitchen)
                own = (cfg.get("speaker", {}) or {}).get("name", "")
                response = core.voice(
                    wav_bytes, fields={"speaker": own} if own else None
                )
            except (CoreError, OSError) as exc:
                log.error("voice request failed: %s", exc)
                set_state("error")
                continue
            # DICTATION start — the spoken "dictation" command came back as
            # a tool answer; switch to the long-recording state
            start_result = response.get("result") or {}
            if (
                response.get("tool") == "dictation"
                and start_result.get("action") == "start"
            ):
                target = start_result.get("target") or "message"
                dict_packer = SegmentPacker(int(cfg["dictation"]["chunk_seconds"]))
                dict_uploader = DictationUploader(core, new_session_id(), target)
                log.info(
                    "dictation started (target %s, id %s) — the wake word ends it",
                    target,
                    dict_uploader.session_id,
                )
                audio_id = response.get("audioId")
                if audio_id:
                    wav = core.audio(audio_id)
                    if wav:
                        set_state("speaking")
                        try:
                            play_wav(wav, cfg["audio"]["play_device"])
                        except (OSError, KeyboardInterrupt) as exc:
                            log.warning("start confirmation playback failed: %s", exc)
                set_state("dictating")
                continue
            # LOCAL volume commands — the volume lives on this device's ALSA
            # mixer; intercepted after the transcript comes back, before the
            # pipeline reply is played
            vol_cmd = volume.match(response.get("transcript"))
            if vol_cmd:
                action, value = vol_cmd
                new_pct = out_volume.apply(action, value)
                log.info("volume %s → %s%%", action, new_pct)
                set_state("speaking")
                if new_pct is not None:
                    confirm = core.tts(
                        out_volume.phrase(response.get("language")),
                        response.get("language"),
                    )
                    if confirm:
                        try:
                            play_wav(confirm, cfg["audio"]["play_device"])
                        except OSError as exc:
                            log.warning("volume confirm playback failed: %s", exc)
                open_followup()
                continue
            result = response.get("result") or {}
            reply = (
                response.get("reply")
                or result.get("message")
                or (result.get("data") or {}).get("message")
                or ""
            )
            log.info(
                "transcript=%r (stt lang %s) tool=%s reply=%r",
                str(response.get("transcript"))[:80],
                response.get("sttLanguage"),
                response.get("tool"),
                str(reply)[:100],
            )
            audio_id = response.get("audioId")
            if audio_id:
                wav = core.audio(audio_id)
                if wav:
                    set_state("speaking")
                    try:
                        play_wav(wav, cfg["audio"]["play_device"])
                    except (OSError, KeyboardInterrupt) as exc:
                        log.warning("playback failed: %s", exc)
            # any answered command opens the follow-up window
            open_followup()

    stream.close()
    leds.set("off")
    leds.close()
    log.info("speaker bridge stopped")


def resolve_wake_model(model, config_dir):
    """Bare custom-model filenames resolve against the config's folder.

    An explicit path, or a bundled name with no local file, passes through.
    """
    if model.endswith((".onnx", ".tflite")) or os.path.exists(model):
        return model
    for ext in (".onnx", ".tflite"):
        cand = os.path.join(config_dir, model + ext)
        if os.path.exists(cand):
            log.info("wake model file: %s", cand)
            return cand
    return model


def main(argv=None):
    parser = argparse.ArgumentParser(description="holai smart speaker bridge")
    parser.add_argument("--config", default="config.yaml", help="path to config.yaml")
    parser.add_argument("--verbose", action="store_true", help="debug logging")
    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    cfg, missing = config.load(args.config)
    if missing:
        log.error("config.yaml is missing: %s", ", ".join(missing))
        sys.exit(2)
    run(cfg)


if __name__ == "__main__":
    main()
