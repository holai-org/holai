"""Tiny HTTP compile service around the esphome CLI.

Used by the holai esphome plugin when it runs as a container:

    POST   /compile/:id        body {yaml, secrets?} -> runs in build order
                               (serialized), returns {device, files:{name:size}}
                               or {error, log}
    GET    /artifact/:id/:file — raw build output binary
    DELETE /build/:id          — remove the build dir
    GET    /health             — {"ok": true}

All state lives under $BUILD_ROOT (a mounted volume, so the espressif/platformio
toolchain cache persists between compiles of different devices).
"""

import asyncio
import re
import shutil
from pathlib import Path

from aiohttp import web

BUILD_ROOT = Path(__import__("os").environ.get("BUILD_ROOT", "/config/builds"))

lock = asyncio.Lock()
routes = web.RouteTableDef()


def safe(name: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", name)[0:64]


def build_dir(base: Path) -> tuple[Path | None, str | None]:
    """The device build dir — legacy `.pioenvs/<dev>` or modern
    `.esphome/build/<dev>/build` (esphome >= 2025 writes here). Returns
    (bin_dir, device_name)."""
    pio = base / ".pioenvs"
    if pio.exists():
        devs = sorted(d for d in pio.iterdir() if d.is_dir())
        if devs:
            return devs[0], devs[0].name
    esph = base / ".esphome" / "build"
    if esph.exists():
        devs = sorted(d for d in esph.iterdir() if d.is_dir())
        if devs:
            inner = devs[0] / "build"
            return (inner if inner.is_dir() else devs[0]), devs[0].name
    return None, None


def device_name(base: Path, log: str) -> str | None:
    m = re.search(r"INFO.*?location of the device config: .*?\.pioenvs[/\\]([\w-]+)", log)
    if m:
        return m.group(1)
    m = re.search(r"\.esphome[/\\]build[/\\]([\w-]+)", log)
    if m:
        return m.group(1)
    _, dev = build_dir(base)
    return dev


@routes.post("/compile/{bid}")
async def compile_cfg(request: web.Request) -> web.Response:
    body = await request.json()
    yaml_text = str(body.get("yaml") or "").lstrip().replace("\r\n", "\n")
    if not yaml_text:
        raise web.HTTPBadRequest(reason="'yaml' required")
    bid = safe(request.match_info["bid"])
    base = BUILD_ROOT / bid
    base.mkdir(parents=True, exist_ok=True)
    (base / f"{bid}.yaml").write_text(yaml_text, encoding="utf-8")
    sp = base / "secrets.yaml"
    secrets = str(body.get("secrets") or "")
    if secrets:
        # always take the CURRENT secrets from the caller — a kept file would
        # silently reuse stale Wi-Fi/token values from an earlier compile
        sp.write_text(secrets, encoding="utf-8")
    elif not sp.exists():
        sp.write_text(
            'wifi_ssid: "YOUR_WIFI"\n'
            'wifi_password: "YOUR_PASSWORD"\n'
            'api_key: "YOUR_API_KEY"\n',
            encoding="utf-8",
        )
    async with lock:  # one compile at a time (shared toolchain)
        try:
            log = ""
            proc = await asyncio.create_subprocess_exec(
                "esphome", "compile", f"{bid}.yaml",
                cwd=base, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
            )
        except Exception as err:  # esphome CLI missing
            raise web.HTTPServerError(
                text=json.dumps({"error": f"esphome CLI not runnable: {err}"}),
                content_type="application/json",
            )
        # esphome prints everything to stdout; grab the tail as the error log
        chunks = []
        while True:
            chunk = await proc.stdout.read(65536)
            if not chunk:
                break
            chunks.append(chunk)
        await proc.wait()
        log = b"".join(chunks).decode("utf-8", "replace")
    if proc.returncode != 0:
        return web.json_response({"error": "compile failed", "log": log[-8000:]}, status=502)
    dev, devname = build_dir(base)
    if not dev:
        return web.json_response({"error": "no build output", "log": log[-8000:]}, status=502)
    files = {f.name: f.stat().st_size for f in dev.iterdir() if f.is_file()}
    return web.json_response({"device": devname or dev.name, "files": files})


@routes.get("/artifact/{bid}/{fname}")
async def artifact(request: web.Request) -> web.Response:
    bid = safe(request.match_info["bid"])
    fname = safe(request.match_info["fname"])
    dev, _ = build_dir(BUILD_ROOT / bid)
    path = dev / fname if dev else None
    if not path or not path.is_file():
        raise web.HTTPNotFound(text=json.dumps({"error": "artifact not found"}),
                               content_type="application/json")
    return web.FileResponse(path)


@routes.delete("/build/{bid}")
async def rm_build(request: web.Request) -> web.Response:
    base = BUILD_ROOT / safe(request.match_info["bid"])
    if base.exists():
        shutil.rmtree(base, ignore_errors=True)
    return web.json_response({"ok": True})


@routes.get("/health")
async def health(_: web.Request) -> web.Response:
    return web.json_response({"ok": True})


def main() -> None:
    BUILD_ROOT.mkdir(parents=True, exist_ok=True)
    app = web.Application(client_max_size=8 * 1024 * 1024)
    app.add_routes(routes)
    web.run_app(app, host="0.0.0.0", port=8009, print=lambda *a: None)


if __name__ == "__main__":
    main()