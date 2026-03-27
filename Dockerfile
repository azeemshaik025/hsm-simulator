FROM rust:1.82-alpine AS builder

WORKDIR /app
RUN apk add --no-cache musl-dev openssl-dev openssl-libs-static pkgconfig

COPY Cargo.toml Cargo.lock ./
COPY src/ src/

RUN cargo build --release

FROM alpine:3.20

RUN apk add --no-cache ca-certificates

WORKDIR /app

COPY --from=builder /app/target/release/hsm_simulator .
COPY Settings.example.toml Settings.toml

EXPOSE 3001

ENTRYPOINT ["./hsm_simulator", "--non-interactive"]
