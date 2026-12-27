# syntax=docker/dockerfile:1
FROM golang:1.26.12-alpine AS build
WORKDIR /app
COPY go.mod go.sum ./
RUN --mount=type=cache,target=/go/pkg/mod go mod download
COPY . .
# -trimpath -s -w: no local paths, symbol table or DWARF in the binary (smaller image).
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags='-s -w' -o /out/api ./cmd/api

# Alpine, not distroless/scratch: the k8s copy-migrations initContainer runs `sh -c cp` in this
# image, and ca-certificates are needed for Azure and the LLM APIs.
# Runs as root: the audio volume (k8s PVC, Compose volume) already holds root-owned files and
# the pod sets no fsGroup, so a non-root user could not write to it.
# Same Alpine release as the web image (frontend/Dockerfile).
FROM alpine:3.25
RUN apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=build /out/api ./api
COPY db/migrations ./db/migrations
EXPOSE 8080
# For Docker / Compose (Kubernetes uses its own probes). busybox wget is in the base image;
# /healthz answers 200 without auth. PORT is the API's listen port (default 8080).
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8080}/healthz" || exit 1
ENTRYPOINT ["./api"]
