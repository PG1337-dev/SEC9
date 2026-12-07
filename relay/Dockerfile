# syntax=docker/dockerfile:1

FROM golang:1.24-alpine AS builder
WORKDIR /src

COPY go.mod go.sum ./
RUN go mod download

COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/sec9-relay ./cmd/relay

FROM scratch
COPY --from=builder /out/sec9-relay /sec9-relay
EXPOSE 8080
ENTRYPOINT ["/sec9-relay"]
