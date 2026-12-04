# The updater sidecar: runs the host-updater script against the HOST docker
# daemon (socket bind) so a dashboard-staged update applies itself — the
# "Update" button becomes fully one-click, no console needed.
FROM docker:cli
# bash: the updater script; curl: the health check
RUN apk add --no-cache bash curl
