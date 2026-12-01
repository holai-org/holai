FROM python:3.12-slim
# libgomp1 is needed by onnxruntime; the retry loop tolerates flaky networks
RUN set -eux; \
    for i in 1 2 3 4 5; do \
      apt-get update && \
      apt-get install -y --no-install-recommends libgomp1 && break || sleep 5; \
    done; rm -rf /var/lib/apt/lists/*
# pip has built-in retries; long timeouts + a second full attempt cover network flake
RUN pip install --default-timeout=60 --retries 10 --no-cache-dir "piper-tts[http]" || \
    pip install --default-timeout=60 --retries 10 --no-cache-dir "piper-tts[http]"

WORKDIR /voices
ENV PIPER_DATA_DIR=/voices \
    PIPER_PORT=5000 \
    PIPER_VOICES=en_US-lessac-medium

# Start-up ( step 5): install EVERY voice requested in PIPER_VOICES
# into the data dir (persisted via the compose volume). PIPER_VOICES accepts
# comma or space separation. A voice that does not exist on the voice hub
# (typo, or the comma bug in older .env files) is SKIPPED with a log line
# instead of crashing the container; the first successfully available voice
# becomes the server's default model.
CMD ["sh", "-ec", "mkdir -p \"$PIPER_DATA_DIR\"; VOICES=$(echo \"$PIPER_VOICES\" | tr ',' ' '); ok=0; default=''; for v in $VOICES; do if [ -f \"$PIPER_DATA_DIR/$v.onnx\" ] || python3 -m piper.download_voices --data-dir \"$PIPER_DATA_DIR\" \"$v\"; then [ -z \"$default\" ] && default=\"$v\"; ok=$((ok+1)); else echo \"piper: voice '$v' could not be installed (404/not found) - SKIPPING\"; fi; done; if [ \"$ok\" = 0 ]; then echo 'piper: none of the requested voices installed - installing the default en_US-lessac-medium'; python3 -m piper.download_voices --data-dir \"$PIPER_DATA_DIR\" en_US-lessac-medium && default=en_US-lessac-medium; fi; exec python3 -m piper.http_server --data-dir \"$PIPER_DATA_DIR\" --host 0.0.0.0 --port \"$PIPER_PORT\" -m \"$default\""]
