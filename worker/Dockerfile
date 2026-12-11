FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    WORKER_TMP_DIR=/tmp/aitam_worker

# Archive extraction utilities for RAR / nested archives (unar handles RARv4/v5 cleanly on Debian)
RUN apt-get update && apt-get install -y --no-install-recommends \
    unar \
    p7zip-full \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY worker/requirements.txt /app/worker/requirements.txt
RUN pip install --no-cache-dir -r /app/worker/requirements.txt

COPY worker /app/worker

RUN mkdir -p /tmp/aitam_worker && useradd -m -u 10001 worker && chown -R worker:worker /app /tmp/aitam_worker
USER worker

EXPOSE 8080
CMD ["python", "-m", "worker.worker"]
