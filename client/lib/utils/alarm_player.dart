import 'package:flutter/foundation.dart' show debugPrint;
import 'package:just_audio/just_audio.dart';

/// The ALARM-priority siren: the bundled two-tone loop plays at full volume
/// and repeats until someone stops it — a fire alarm is not a "ding once"
/// (docs/client.md "Event priorities"). One shared player; starting a new
/// alarm just keeps the loop running.
class AlarmPlayer {
  static final AlarmPlayer instance = AlarmPlayer._();

  AlarmPlayer._();

  AudioPlayer? _player;
  bool playing = false;

  Future<void> start() async {
    if (playing) return;
    try {
      final p = _player ??= AudioPlayer();
      await p.setLoopMode(LoopMode.one);
      await p.setVolume(1.0);
      await p.setAsset('assets/alarm.wav');
      await p.play();
      playing = true;
    } catch (e) {
      debugPrint('alarm playback failed: $e');
    }
  }

  Future<void> stop() async {
    if (!playing) return;
    playing = false;
    try {
      final p = _player;
      if (p != null) {
        await p.stop();
        await p.setLoopMode(LoopMode.off);
      }
    } catch (e) {
      debugPrint('alarm stop failed: $e');
    }
  }
}
