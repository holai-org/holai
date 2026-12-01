import 'package:flutter/material.dart';

/// A server instance ("house") discovered/added by the user. Rendered with its
/// name and accent color in the setup screen and the settings server list.
class FoundServer {
  final String url;
  final String? name;
  final String? color;

  const FoundServer({required this.url, this.name, this.color});

  Color? get colorOrNull {
    final c = color;
    if (c == null || !RegExp(r'^#[0-9a-fA-F]{6}$').hasMatch(c)) return null;
    try {
      return Color(int.parse('0xFF${c.substring(1)}'));
    } catch (_) {
      return null;
    }
  }
}
