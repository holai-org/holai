import 'package:flutter/material.dart';

/// QR scan stub for platforms without a camera plugin build (web browsers):
/// returns null immediately — the settings screen falls back to the paste
/// field there.
Future<String?> qrScanCode(BuildContext context) async => null;
