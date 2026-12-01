# holai smart speaker bridge

Voice terminal for a Raspberry Pi + ReSpeaker 2-Mic HAT: local wake word
(openWakeWord) → command recording → `POST /voice` to the holai core → the
spoken answer plays on the HAT's line-out. Status shows on the HAT's APA102
LEDs. Full documentation (how it works, configuration reference, install,
troubleshooting): **[docs/speaker.md](../docs/speaker.md)**.

Quick start on the Pi (one script does everything — buses, Seeed driver,
dependencies, first-run `config.yaml`, systemd; re-run it when asked, e.g.
after the reboot it requests):

```bash
cd speaker
bash install.sh
sudo systemctl enable --now holai-speaker
```

Hardware-free test suite: `python3 tests/test_speaker.py`
