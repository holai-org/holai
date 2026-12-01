import 'package:flutter/foundation.dart' show debugPrint, kIsWeb, defaultTargetPlatform, TargetPlatform;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import '../i18n.dart';

/// Local notifications for server-pushed events with a priority
/// (docs/client.md "Event priorities"):
///   moderate — a plain notification (person on camera),
///   alarm    — a HIGH-importance notification that heads the siren.
/// Graceful no-ops where local notifications do not exist (web).
class EventNotifications {
  static final EventNotifications instance = EventNotifications._();

  EventNotifications._();

  final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  bool _ready = false;
  int _seq = 0;

  Future<void> ensure() async {
    if (_ready || kIsWeb) return;
    if (defaultTargetPlatform != TargetPlatform.android &&
        defaultTargetPlatform != TargetPlatform.iOS) {
      return; // desktop/web: no notification backend wired — silent no-op
    }
    try {
      await _plugin.initialize(
        const InitializationSettings(
          android: AndroidInitializationSettings('@mipmap/ic_launcher'),
          iOS: DarwinInitializationSettings(),
        ),
      );
      // Android 13+ needs a runtime permission; iOS asks with the settings call
      await _plugin
          .resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()
          ?.requestNotificationsPermission();
      await _plugin
          .resolvePlatformSpecificImplementation<IOSFlutterLocalNotificationsPlugin>()
          ?.requestPermissions(alert: true, sound: true, badge: false);
      _ready = true;
    } catch (e) {
      debugPrint('notifications unavailable: $e');
    }
  }

  /// Shows a notification; `alarm` raises the importance/urgency so it
  /// heads the siren on the lock screen. The channel names are translated —
  /// they surface in the system notification settings (a locale switch
  /// creates a fresh channel, the old one stays behind harmlessly).
  Future<void> show({required String title, required String body, bool alarm = false}) async {
    await ensure();
    if (!_ready) return;
    final id = 1000 + (++_seq % 5000);
    try {
      await _plugin.show(
        id,
        title,
        body,
        NotificationDetails(
          android: AndroidNotificationDetails(
            alarm ? 'holai-alarms' : 'holai-events',
            alarm ? t('channelAlarms') : t('channelEvents'),
            channelDescription: alarm ? t('channelAlarmsDesc') : t('channelEventsDesc'),
            importance: alarm ? Importance.max : Importance.high,
            priority: alarm ? Priority.max : Priority.high,
            playSound: true,
            fullScreenIntent: alarm,
            ongoing: alarm,
            autoCancel: !alarm,
          ),
          iOS: const DarwinNotificationDetails(presentSound: true, presentAlert: true),
        ),
      );
    } catch (e) {
      debugPrint('notification failed: $e');
    }
  }

  Future<void> cancelAll() async {
    if (!_ready) return;
    try {
      await _plugin.cancelAll();
    } catch (_) {}
  }
}
