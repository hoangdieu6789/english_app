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
FROM alpine:3.20
RUN apk add --no-cache ca-certificates
WORKDIR /app
COPY --from=build /out/api ./api
COPY db/migrations ./db/migrations
EXPOSE 8080
ENTRYPOINT ["./api"]
