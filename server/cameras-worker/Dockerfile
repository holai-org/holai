# holai camera detector — any OS, Docker, opt-in profile:
#   docker compose --profile cameras up -d --build
# CPU by default. Optional GPU (nvidia runtime present): un-comment the GPU
# reservation block in docker-compose.yml — ultralytics detects CUDA
# automatically.
#
# NOTE — Google Coral USB Edge TPU is NO LONGER baked in: Google deleted the
# GCP project hosting its apt repo (packages.cloud.google.com/apt
# coral-edgetpu-stable — "Project ... has been deleted"), so the
# libedgetpu1-std runtime cannot be installed from there anymore. The CPU/GPU
# build is unaffected. If you actually own a stick, un-comment the COPY block
# below and drop the matching libedgetpu1-std_*.deb you trust (downloaded
# beforehand, e.g. from Google's official Coral release archive) next to this
# Dockerfile — the worker then auto-uses it when CAMERAS_MODEL points at a
# compiled *-edgetpu.tflite:
# COPY libedgetpu1-std_*.deb /tmp/
# RUN dpkg -i /tmp/libedgetpu1-std_*.deb && rm /tmp/libedgetpu1-std_*.deb
FROM python:3.10-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
      libgl1 \
      libglib2.0-0 \
      usbutils \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
# tflite-runtime is needed for EdgeTPU models; CPU/GPU use torch via ultralytics
RUN pip install --no-cache-dir tflite-runtime || echo "tflite-runtime skipped (not for this arch)"
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py .

ENV MEDIA_DIR=/media \
    WORKER_PORT=8000
VOLUME /media

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
