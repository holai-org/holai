FROM esphome/esphome:latest
COPY server.py /server.py
ENV BUILD_ROOT=/config/builds
EXPOSE 8009
ENTRYPOINT ["python3", "/server.py"]
