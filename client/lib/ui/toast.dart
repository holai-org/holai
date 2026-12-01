import 'package:flutter/material.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

/// One notification channel for the app: floating shadcn toast at the top
/// (replaces raw Material SnackBars). Safe against a missing toaster — a
/// broken ShadAppBuilder must never break the flow itself.
void appToast(BuildContext context, String message) {
  final messenger = ScaffoldMessenger.maybeOf(context);
  final toasterAvailable = context.findAncestorWidgetOfExactType<ShadToaster>() != null;
  if (toasterAvailable) {
    ShadToaster.of(context).show(ShadToast(description: Text(message)));
    return;
  }
  messenger?.showSnackBar(SnackBar(content: Text(message)));
}
