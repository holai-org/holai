<!--TEMPLATE FOR NEW APP INCLUSION! For updates or other types of MRs replace the text below-->

## Abstract for new app inclusion

**holai** is the phone client for a self-hosted smart-home core. You hold the talk button, speak a command, and your home answers with a generated voice: lights, scenarios, cameras, weather, music, reminders. It also shows a home dashboard with live device widgets, camera snapshots and scenarios, delivers detections and important home events as real notifications (alarms wake a locked phone), keeps conversations per house locally on the device, and provides remote access through the user's own hub with end-to-end encryption (QR-pairing; the hub never sees plaintext).

Screenshots (from the upstream fastlane metadata):

![screenshot 1](https://raw.githubusercontent.com/holai-org/holai/main/client/fastlane/metadata/android/en-US/images/phoneScreenshots/1.png)
![screenshot 2](https://raw.githubusercontent.com/holai-org/holai/main/client/fastlane/metadata/android/en-US/images/phoneScreenshots/2.png)
![screenshot 3](https://raw.githubusercontent.com/holai-org/holai/main/client/fastlane/metadata/android/en-US/images/phoneScreenshots/3.png)
![screenshot 4](https://raw.githubusercontent.com/holai-org/holai/main/client/fastlane/metadata/android/en-US/images/phoneScreenshots/4.png)

**Why I wrote it:** I wanted a voice-first smart home that never sends a word to the cloud. Existing smart-home clients (Google Home, Alexa, and even most self-hosted ones) either depend on a proprietary cloud service or are dashboard-first with voice bolted on. holai is voice-first: the recognition, language model and speech synthesis all run on the user's own server (faster-whisper, a local LLM, piper), and the client is only the interface. **Unique points over similar F-Droid apps:**

- Hold-to-talk voice commands with a spoken reply, fully offline from any cloud — the phone sends nothing anywhere except the user's own home server
- The server side (holai core) is itself FOSS in the same repo (Node.js core, admin dashboard, voice services) — one repository contains client and server
- Remote access through the user's own hosted hub with per-home end-to-end encryption (scan-once QR keys, hub-blind: the hub stores only key hashes and relays encrypted frames)
- Home events (camera detections, alarms) arrive as real Android notifications; missed events are caught up after being offline
- 7 UI languages (en, de, es, fr, nl, pl, ru) with fastlane metadata to match

## Checklist

### Policy

**Please check if the app meets all the policies before opening the MR**

* [x] The app complies with the [inclusion policy](https://f-droid.org/docs/Inclusion_Policy). **We require the app the be actively maintained for at least 6 month in public.** If the exceptions apply here, please declare that. — **Declared exception:** the public repository only went public on 2026-12-01, so it cannot yet show 6 months of public history. The app has been in continuous active development throughout that time (12+ tags v0.1.0–v0.1.6, daily commits), it is actively maintained by the author (me), and I intend to keep it that way. There is no proprietary counterpart — this is the primary distribution channel.
* [x] The original app author has been notified (and does not oppose the inclusion). If you are not the author, please paste the link of the reply from the author. — I am the author; I submitted this myself.
* [x] The upstream app source code repo contains the app metadata in a [Fastlane](https://gitlab.com/snippets/1895688) or [Triple-T](https://gitlab.com/snippets/1901490) folder structure. The summary and description must be included and images, icon, and changelog should also be provided for better user experience. The `en-US` locale must be included. — `client/fastlane/metadata/android/` in the upstream repo: en-US plus de-DE, es-ES, fr-FR, nl-NL, pl-PL, ru-RU, each with short/full descriptions and changelogs; en-US has icon.png (512×512), 4 phoneScreenshots and title.txt.

### Docs

* [x] Please read [the guide](https://gitlab.com/fdroid/fdroiddata/-/blob/master/CONTRIBUTING.md) first if this is your first contribution.
* [x] Please make sure your metadata follows the best practice in [our templates](https://gitlab.com/fdroid/fdroiddata/tree/master/templates).
* [x] Please read the [Build Metadata Reference](https://f-droid.org/docs/Build_Metadata_Reference/) and make sure your metadata is valid.
* [x] Please read the [Quick Start Guide](https://f-droid.org/en/docs/Submitting_to_F-Droid_Quick_Start_Guide/).

### Merge Request Setup

* [x] The title of this merge request should follow "New app: app name" format.
* [x] Please make sure your fdroiddata fork is public and your branch is not protected. See <https://docs.gitlab.com/user/project/repository/branches/protected/>. — Fork `logvik/fdroiddata` is public; branch `org.holai.client` is a freshly created branch, not protected.
* [x] Please read [our Git guide](https://gitlab.com/fdroid/wiki/-/wikis/Tips-for-fdroiddata-contributors/Git-Usage) if you don't know how to rebase your branch. Don't rebase your branch if there is no conflict.
* [x] All related [fdroiddata](https://gitlab.com/fdroid/fdroiddata/issues) and [RFP issues](https://gitlab.com/fdroid/rfp/issues) have been referenced in this merge request — no existing issue relates to this app.
* [x] Please only submit one app in one MR.

### Metadata

* [x] Metadata must be put in `metadata/<applicationId>.yml`.
* [x] Metadata must be a valid YAML file.
* [x] Metadata must use LF as line ending.
* [x] Don't add summary/description/changelog/images or anything that should be provided in upstream repo. Please check the Changes tab to make sure there is no other unrelated files added in the MR. — only `metadata/org.holai.client.yml` is added; descriptions/changelog/images all come from the upstream fastlane folder.
* [x] Releases are tagged and auto update is enabled unless there is a special reason. — `AutoUpdateMode: Version`, `UpdateCheckMode: Tags`, `UpdateCheckData` reads `version: X.Y.Z+N` from pubspec.yaml.
* [x] There is an issue tracker and contact info of the author so that we can report bugs and contact the author. — https://github.com/holai-org/holai/issues ; also a Discussions tab on the repo.
* [x] An AuthorName must be added. It doesn't need to be the real name. — `AuthorName: holai-org` (the GitHub organization of the author).
* [x] External repos are added as git submodules instead of srclibs. You can update git submodules without opening an MR in this repo and the submodule is covered by our scanner. — **Deviation:** flutter is pinned via the `flutter` srclib (`flutter@3.47.9`), following the official `templates/build-flutter.yml`, which explicitly supports the srclib method as an alternative to a submodule ("Only choose one method between flutter submodule and srclib"). The flutter SDK is tooling, not app source; the scanner ignores `.flutter/bin/cache` via the template's `scanignore`/`scandelete` mechanism, and dart packages are scanned from the in-repo `.pub-cache`. If you still prefer a submodule, tell me and I'll restructure.
* [ ] Enable [Reproducible Builds](https://f-droid.org/docs/Reproducible_Builds). We'll use your signature for improved security/reliability, also allowing users to switch between different channels. Do note that if you don't enable reproducible build then the apk will be signed with our key so you can't enable it later. If you can't enable this, please add the reasons here. — **Not enabled for this first build; reasons:** the app is pure-Dart Flutter (no native code of our own), but we have not yet done the diff-and-fix loop for the flutter toolchain artifacts. I plan to attempt a reproducible build right after inclusion is confirmed, and before that I'll publish a `--target-platform`-pinned comparison build on GitHub releases to diff against F-Droid's. I accept that enabling later means changing the signing channel as documented.
* [ ] Setup abi split if the APK is large and the splitted ones can be much smaller. — The APK is a pure-Dart universal build (~25 MB), no sizeable native libs of our own; per the F-Droid practice that split is "not a hard requirement" and only encouraged when it reduces size effectively, I start with the universal APK. If you consider the size worth splitting, I'll add the per-ABI build blocks with proper VercodeOperation.
* [x] Only the latest versions should be kept in the metadata before it's merged. If you update the metadata, please replace the old versions with the new ones. — single build block (0.1.6).
* [x] Don't add any disabled versions in the metadata.
* [x] The `commit` field should be the full hash. Please don't use tag or branch in commit. — `af29e4a82ff8ea5fd16535041fccb816a97ce14a` (tag v0.1.6).
* [x] Choose exact categories from the [list](https://gitlab.com/fdroid/fdroiddata/-/blob/master/config/categories.yml). **Please avoid those wide categories if possible.** They'll be removed in the future. — `Remote Controller` (smart home control); I initially had `Connectivity` and replaced it per this rule.

### Pipeline

**Please check the pipelines and the reports.**

* [ ] All pipelines should pass.
* [ ] All warnings and errors in the Reports tab should be fixed or explained.
* [x] F-Droid CI runners are under GitLab's FOSS program, so there's no need for you to pay for any CI time. If Gitlab starts asking for phone numbers or credit cards don't submit anything, just leave a note in the MR so we know we need to trigger the CI.

---------------------

/label ~"New App"
