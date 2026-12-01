# holai flutter client

Voice-first client for the holai smart home core (docs/client.md).
Targets **Android, iOS and Web** from a single codebase.

## Feature map

| Spec requirement | Where |
|---|---|
| Setup screen first (address entry **or** LAN scan by signature) | `lib/screens/setup_screen.dart` + `lib/utils/network_scan_io.dart` (mobile only — browsers can't probe the LAN) |
| Center microphone: tap → speak → tap → stop & send | `lib/screens/home_screen.dart` (`_MicPanel`, `VoiceRecorder`) |
| Server answers voice + text | `POST /api/v1/voice` (wav upload → JSON `{transcript, result, audioId}`), playback via `/api/v1/audio/:id` |
| "Play all times" or "mute" (read-only) | settings switch → `playbackVoice`, enforced in `AppController._send()` |
| Long press on mic → text field (just chatting) | `_ChatSheet` → `POST /api/v1/chat` |
| Chat attachments: 🖼 gallery · 📷 camera photo · 🎥 record video | same sheet — sent as multipart `media` with the text (docs/api.md); the core stores the file under `data/media/` and the Agent sees an attachment note |
| Connect via QR code (remote access) | Client settings → paste the `holai://connect?…` code or **Scan** (mobile camera via `mobile_scanner`); the code comes from the admin dashboard's *Remote access* screen; calls then ride the hub tunnel (docs/hub.md) |
| 4 programmed quick buttons | `_QuickCommands` → `POST /api/v1/chat` with predefined (editable) text |
| Cogs top right → client settings | `lib/screens/settings_screen.dart` (external URI, playback mode, quick commands, sign out, change server) |
| Audit log (admin / `audit:read` scope) | app bar receipt icon → `lib/screens/audit_screen.dart` — paged list (loads on scroll) with tool/user filters, a From/To calendar range and a free-text search; entries unfold into user + request args + response. Hidden when the role lacks the permission |
| Login/password **or** skip → guest role | `lib/screens/login_screen.dart` → `/auth/login` or `/auth/guest` |

## Build the client — all Flutter platforms

> There is **no Flutter SDK on the repo machine** — the Dart sources are
> hand-written and never compiled here. Follow the steps below on a machine
> with the [Flutter SDK](https://docs.flutter.dev/get-started/install) and the
> per-platform toolchains.

### 0. One-time scaffolding

The repo contains only `lib/`, `web/` and `pubspec.yaml` — the platform folders
(`android/`, `ios/`, `windows/`, …) are generated locally:

```bash
cd client
flutter create .                      # generates android/, ios/, linux/, macos/, windows/
flutter pub get
```

### 1. Android (APK)

```bash
flutter devices                       # emulator or a phone with USB debugging
flutter run                           # pick the device in the prompt
```

Release APK:

```bash
flutter build apk                     # android/app/build/outputs/apk/release/app-release.apk
flutter build apk --split-per-abi     # smaller per-ABI APKs (arm64 in most cases)
flutter install                       # push the built release to the connected device
```

- Signing: debug builds are signed automatically; for distribution set up
  `key.properties` → `android signingConfig` (standard Flutter guide:
  [deploy Android](https://docs.flutter.dev/deployment/android)).
- **INTERNET permission** is already needed by the `record` package; if the
  generated manifest lacks it, add
  `<uses-permission android:name="android.permission.INTERNET"/>` to
  `android/app/src/main/AndroidManifest.xml`. On Android 9+ cleartext HTTP is
  blocked — for `http://<core>:8080` access on physical devices either use
  HTTPS on the core or add `android:usesCleartextTraffic="true"` to the
  `<application>` tag (LAN/Lab deployments).
- Microphone: the app requests the RECORD_AUDIO permission at first use.
- Photos / videos (chat attachments): gallery picking uses the system photo
  picker (no permission needed); taking a picture or recording video via
  `image_picker` — the gitignored `android/` folder needs
  `<uses-permission android:name="android.permission.CAMERA"/>` in
  `app/src/main/AndroidManifest.xml`, and iOS needs `NSCameraUsageDescription`
  / `NSPhotoLibraryUsageDescription` in `Info.plist` (deprecated-but-required
  `NSPhotoLibraryAddUsageDescription` is not needed for reading).

### 2. iOS

Requires macOS with Xcode + the iOS toolchain:

```bash
flutter run -d <iPhone>               # simulator or device
flutter build ipa                     # build/*.ipa for TestFlight/App Store
```

- `ios/Runner/Info.plist` — add `NSMicrophoneUsageDescription`
  ("talk to your holai home") and, for chat photo/video attachments,
  `NSCameraUsageDescription` + `NSPhotoLibraryUsageDescription`
  if the generated project lacks them.
- App Store deployment: standard
  [deploy iOS](https://docs.flutter.dev/deployment/ios) flow.

### 3. Web

```bash
flutter run -d chrome                 # dev server, hot reload
flutter build web                     # build/web — deployable static bundle
```

- Browsers only allow microphone access from **https** or **localhost** —
  use `localhost:8080` for local cores, or serve the core behind TLS.
- LAN Wi-Fi scanning (sound signature discovery) is disabled in the browser
  sandbox — enter the core URI manually in the setup screen.
- If the built `/build/web` bundle is served from a different origin than the
  core, rely on the core CORS headers (already enabled).

### 4. Windows desktop

Requires Visual Studio 2022 with "Desktop development with C++":

```bash
flutter run -d windows
flutter build windows                 # build/windows/x64/runner/Release (zip the folder)
```

### 5. macOS desktop

Requires Xcode; entitlements need audio input to actually work:

```bash
flutter run -d macos
flutter build macos                   # build/macos/Build/Products/Release/holai.app
```

- If the mic is blocked, enable
  `com.apple.security.device.audio-input` in
  `macos/Runner/*.entitlements` / Xcode signing settings.

### 6. Linux desktop (primary dev machines are Linux containers only)

```bash
sudo apt-get install clang cmake ninja-build pkg-config libgtk-3-dev -y
flutter run -d linux
flutter build linux                   # build/linux/x64/release/bundle/
```

### Connecting to the core

Every build auto-discovers any holai core on the LAN (port 8080, the
`app: "holai-core"` signature from `GET /api/v1/health`) in the setup screen —
or type an address manually: `192.168.1.20:8080`, `localhost:8080` (web/desktop).

## Server requirements this client relies on

- `GET /api/v1/health` returns the discovery signature `app: "holai-core"`
- `POST /api/v1/auth/guest` — passwordless guest token
- `POST /api/v1/chat` — text variant of the voice pipeline (both added to the core)
- CORS headers (for the Flutter web build served from a different origin)

## Run (quick start)

```bash
cd client
flutter create . && flutter pub get
flutter run
```

Full per-platform build instructions (Android APK/iPA, iOS, web,
Windows/macOS/Linux desktop, permissions) →
[Build the client — all Flutter platforms](#build-the-client--all-flutter-platforms).


