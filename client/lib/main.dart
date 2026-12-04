import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shadcn_ui/shadcn_ui.dart';

import 'screens/home_screen.dart';
import 'screens/login_screen.dart';
import 'screens/offline_screen.dart';
import 'screens/setup_screen.dart';
import 'state/app.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // the client is voice-first and portrait-only (docs/client.md)
  await SystemChrome.setPreferredOrientations([DeviceOrientation.portraitUp]);
  final controller = AppController();
  await controller.init();
  // red screens must be diagnosable from a screenshot alone: show the
  // exception, the error-causing widget and the stack — scrollable, because
  // a cropped photo without the stack has sent us hunting twice already
  ErrorWidget.builder = (details) {
    final stack = details.stack == null
        ? ''
        : '\n\n${details.stack.toString().split('\n').take(24).join('\n')}';
    return Container(
      color: Colors.red.shade900,
      padding: const EdgeInsets.all(12),
      child: SingleChildScrollView(
        child: Text(
          '${details.exception}$stack',
          style: const TextStyle(color: Colors.yellow, fontSize: 11, height: 1.3),
        ),
      ),
    );
  };
  runApp(HolaiApp(controller));
}

class HolaiApp extends StatelessWidget {
  final AppController controller;

  const HolaiApp(this.controller, {super.key});

  @override
  Widget build(BuildContext context) {
    // shadcn-style component layer under a Material app: screens keep the
    // Material scaffolds, user-facing controls render as ShadButton /
    // ShadInput / ShadCard / ShadDialog / ShadToast (docs/client.md)
    return ShadApp.custom(
      themeMode: ThemeMode.light,
      theme: ShadThemeData(
        brightness: Brightness.light,
        colorScheme: const ShadSlateColorScheme.light(
          primary: Color(0xFF3949AB),
          primaryForeground: Color(0xFFFFFFFF),
        ),
        radius: const BorderRadius.all(Radius.circular(14)),
      ),
      appBuilder: (context) {
        return MaterialApp(
          title: 'holai',
          debugShowCheckedModeBanner: false,
          theme: ThemeData(
            useMaterial3: true,
            colorScheme: ColorScheme.fromSeed(seedColor: Colors.indigo),
            // home-management app look: soft, airy, rounded — talking to your
            // own house, not filling out a form
            textTheme: const TextTheme(
              // most of the client surface is chat prose: comfortable line height
              bodyMedium: TextStyle(height: 1.45),
              bodySmall: TextStyle(height: 1.3),
            ),
            cardTheme: const CardThemeData(
              // chat bubbles default to a nearly square rounded rect — friendly
              // 16 px speech-blub rounding instead
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(16))),
              elevation: 0,
              margin: EdgeInsets.zero,
            ),
            snackBarTheme: const SnackBarThemeData(
              behavior: SnackBarBehavior.floating,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(14))),
            ),
          ),
          // ShadAppBuilder injects shadcn's overlay widgets (toaster, tooltip
          // popover) around the Material tree
          builder: (context, child) => ShadAppBuilder(child: child!),
          home: ListenableBuilder(
            listenable: controller,
            builder: (context, _) {
              // flow (docs/client.md): setup → offline gate (when nothing
              // answers) → login (or guest) → home.
              final Widget screen;
              if (!controller.hasServer) {
                screen = SetupScreen(controller: controller);
              } else if (controller.reachability == Reachability.dead) {
                // the full sweep confirmed NO transport answers: login and
                // guest are both pointless — and an authenticated session on
                // a dead transport gets kicked here too; the watch returns
                // the user automatically on recovery (the token is kept)
                screen = OfflineScreen(controller: controller);
              } else if (controller.isAuthenticated) {
                screen = HomeScreen(controller: controller);
              } else {
                screen = LoginScreen(controller: controller);
              }
              return KeyedSubtree(
                key: ValueKey(screen.runtimeType.toString()),
                child: AnimatedSwitcher(
                  duration: const Duration(milliseconds: 250),
                  child: screen,
                ),
              );
            },
          ),
        );
      },
    );
  }
}
