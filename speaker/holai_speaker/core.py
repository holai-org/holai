"""HTTP client for the holai core — the same endpoints the Flutter client uses.

`POST /auth/login` → Bearer token (transparent re-login on 401),
`POST /voice` (multipart `audio`) → pipeline JSON with `audioId`,
`GET /audio/:id` → wav bytes of the TTS reply.
"""

import logging

import requests

log = logging.getLogger("speaker.core")


class CoreError(RuntimeError):
    """A request the bridge cannot recover from (auth failure, HTTP error)."""


class CoreClient:
    def __init__(self, base_url, username, password, timeout=45):
        self.api = base_url.rstrip("/") + "/api/v1"
        self.username = username
        self.password = password
        self.timeout = timeout
        self.session = requests.Session()
        # the core is a LAN host — never route it through an env proxy
        self.session.trust_env = False
        self.token = None

    def _login(self):
        res = self.session.post(
            f"{self.api}/auth/login",
            json={"username": self.username, "password": self.password},
            timeout=self.timeout,
        )
        if res.status_code != 200:
            raise CoreError(f"login failed ({res.status_code}): {res.text[:200]}")
        self.token = res.json().get("token")
        if not self.token:
            raise CoreError("login response has no token")
        log.info("logged in as %s", self.username)

    def _headers(self):
        if not self.token:
            self._login()
        return {"Authorization": f"Bearer {self.token}"}

    def voice(self, wav_bytes, fields=None):
        """POST /voice — full pipeline; returns the response JSON."""
        data = dict(fields or {})
        files = {"audio": ("command.wav", wav_bytes, "audio/wav")}
        return self._request("POST", "/voice", data=data, files=files)

    def audio(self, audio_id):
        """GET /audio/:id — the TTS reply wav bytes (None if gone)."""
        res = self.session.get(
            f"{self.api}/audio/{audio_id}",
            headers=self._headers(),
            timeout=self.timeout,
        )
        if res.status_code == 401:
            self.token = None
            res = self.session.get(
                f"{self.api}/audio/{audio_id}",
                headers=self._headers(),
                timeout=self.timeout,
            )
        if res.status_code != 200:
            log.warning("audio fetch %s failed (%s)", audio_id, res.status_code)
            return None
        return res.content

    def tts(self, text, language=None):
        """POST /tts — raw wav bytes of the synthesized text (local
        confirmations like the volume announcement); None on failure."""
        res = self.session.post(
            f"{self.api}/tts",
            json={"text": text, "language": language or "en"},
            headers=self._headers(),
            timeout=self.timeout,
        )
        if res.status_code == 401:
            self.token = None
            res = self.session.post(
                f"{self.api}/tts",
                json={"text": text, "language": language or "en"},
                headers=self._headers(),
                timeout=self.timeout,
            )
        if res.status_code != 200:
            log.warning("tts failed (%s)", res.status_code)
            return None
        return res.content

    def alarms_since(self, since=""):
        """GET /events/alarms — moderate/alarm events newer than the ISO
        timestamp `since` (the alarm watcher polls this); [] on any failure."""
        try:
            res = self.session.get(
                f"{self.api}/events/alarms",
                params={"since": since},
                headers=self._headers(),
                timeout=15,
            )
        except requests.RequestException as exc:
            log.warning("alarm poll failed: %s", exc)
            return []
        if res.status_code != 200:
            log.warning("alarm poll failed (%s)", res.status_code)
            return []
        return (res.json() or {}).get("events", [])

    def dictation(self, session_id, wav_bytes, target, final):
        """POST /dictation — one wav chunk of the long dictation session.

        The server transcribes the chunk synchronously (a 2-min chunk can
        take a while on the STT container) — a longer timeout applies.
        """
        data = {"id": session_id, "target": target, "final": "1" if final else "0"}
        files = {"audio": ("chunk.wav", wav_bytes, "audio/wav")}
        return self._request("POST", "/dictation", data=data, files=files, timeout=300)

    def consent_pending(self):
        """GET /consent/pending — open AI permission requests for THIS
        user (the consent watcher polls this). Network trouble → [] (the
        watcher idles); an HTTP error raises with the status in the text
        (a 404 = core without the consent feature → watcher idles too)."""
        try:
            res = self.session.get(
                f"{self.api}/consent/pending",
                headers=self._headers(),
                timeout=10,
            )
        except requests.RequestException:
            return []
        if res.status_code != 200:
            raise CoreError(f"GET /consent/pending → {res.status_code}")
        return (res.json() or {}).get("requests", [])

    def consent_respond(self, request_id, allow):
        """POST /consent/respond — answer a pending AI permission request
        (always=False: a spoken yes is one-time; "always" lives in the app)."""
        res = self.session.post(
            f"{self.api}/consent/respond",
            json={"id": request_id, "allow": allow, "always": False},
            headers=self._headers(),
            timeout=10,
        )
        if res.status_code == 401:
            self.token = None
            res = self.session.post(
                f"{self.api}/consent/respond",
                json={"id": request_id, "allow": allow, "always": False},
                headers=self._headers(),
                timeout=10,
            )
        if res.status_code >= 400:
            raise CoreError(
                f"POST /consent/respond → {res.status_code}: {res.text[:200]}"
            )
        return res.json()

    def stt(self, wav_bytes):
        """POST /stt — bare transcription (the consent watcher's yes/no)."""
        files = {"audio": ("answer.wav", wav_bytes, "audio/wav")}
        res = self.session.post(
            f"{self.api}/stt",
            files=files,
            headers=self._headers(),
            timeout=30,
        )
        if res.status_code == 401:
            self.token = None
            res = self.session.post(
                f"{self.api}/stt",
                files=files,
                headers=self._headers(),
                timeout=30,
            )
        if res.status_code >= 400:
            raise CoreError(f"POST /stt → {res.status_code}: {res.text[:200]}")
        return res.json()

    def _request(self, method, path, data=None, files=None, timeout=None):
        url = f"{self.api}{path}"
        res = self.session.request(
            method,
            url,
            data=data,
            files=files,
            headers=self._headers(),
            timeout=timeout or self.timeout,
        )
        if res.status_code == 401:  # token expired → one transparent re-login
            self.token = None
            res = self.session.request(
                method,
                url,
                data=data,
                files=files,
                headers=self._headers(),
                timeout=self.timeout,
            )
        if res.status_code >= 500:
            raise CoreError(f"{method} {path} → {res.status_code}: {res.text[:200]}")
        if res.status_code >= 400:
            raise CoreError(f"{method} {path} → {res.status_code}: {res.text[:200]}")
        return res.json()
