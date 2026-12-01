import 'package:barcode_scan2/barcode_scan2.dart';
import 'package:flutter/material.dart' show BuildContext;

/// Camera QR scan (Android/iOS/macOS): the plugin opens its own full-screen
/// scanner (pure zxing — FOSS, F-Droid-buildable) and returns the decoded
/// content; dismissing the scanner returns a cancelled result → null.
/// [context] is unused — the scanner is a native activity, not a dialog.
Future<String?> qrScanCode(BuildContext context) async {
  try {
    final result = await BarcodeScanner.scan();
    final code = result.rawContent.trim();
    return code.isEmpty ? null : code;
  } catch (_) {
    return null; // camera denied / cancelled / backend missing
  }
}
