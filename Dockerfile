ARG MEDIA_PROFILE=full
FROM ghcr.io/astral-sh/uv:0.12.20@sha256:100047e74f30778ab704942321a09750d6158739573ff58bf3924085cc6cd2d8 AS uv
FROM node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8 AS node
FROM node AS dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS base

# Optional headless build from authenticated Debian source archives.
FROM base AS compile-media
COPY scripts/build-media.sh /build-media.sh
RUN sh /build-media.sh

FROM base AS media-compact
RUN --mount=from=compile-media,source=/out,target=/out \
    apt-get update && apt-get install -y --no-install-recommends /out/*.deb \
    && rm -rf /var/lib/apt/lists/*

FROM base AS media-full
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

FROM media-${MEDIA_PROFILE} AS runtime
COPY --from=node /usr/local/bin/node /usr/local/bin/node
ENV PATH="/opt/venv/bin:${PATH}" PYTHONDONTWRITEBYTECODE=1 MCP_OFFLINE_GUARD=1
WORKDIR /app
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
    && apt-get install -y --no-install-recommends python3 ca-certificates tini libstdc++6 libatomic1 libseccomp2 \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 node && useradd --uid 1000 --gid node --create-home node \
    && install -d -m 0700 -o node -g node /app/downloads
# Check the copied Node binary with the libraries in the final runtime.
RUN node --version
COPY src/offline.py ./src/
RUN python3 -I src/offline.py ffprobe -version >/dev/null \
    && python3 -I src/offline.py python3 -c 'import socket; exec("try: socket.socket()\nexcept PermissionError: pass\nelse: raise SystemExit(1)")'
COPY pyproject.toml uv.lock ./
ARG ENABLE_AI=false
RUN --mount=from=uv,source=/uv,target=/usr/local/bin/uv \
    export UV_PROJECT_ENVIRONMENT=/opt/venv \
    && if [ "$ENABLE_AI" = true ]; then set -- --extra ai; else set --; fi \
    && uv sync --locked --no-dev --no-cache --no-python-downloads "$@"
RUN if [ "$ENABLE_AI" = true ]; then \
      ffmpeg -v error -f lavfi -i anullsrc=r=16000:cl=mono -t 1 /tmp/check.wav \
      && python3 -c "from faster_whisper.audio import decode_audio; assert len(decode_audio('/tmp/check.wav')) == 16000" \
      && rm /tmp/check.wav; \
    fi
COPY package.json package-lock.json ./
FROM runtime AS test
COPY --from=node /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
RUN npm ci --ignore-scripts
COPY src ./src
COPY dashboard ./dashboard
COPY tests ./tests
COPY scripts ./scripts
COPY tsconfig.json index.js ./
USER node
RUN npm run check && npm test

FROM runtime AS production
LABEL io.modelcontextprotocol.server.name="io.github.Zivalez/mcp-yt-dlp"
ARG SOURCE_URL=https://github.com/Zivalez/mcp-yt-dlp
LABEL org.opencontainers.image.source="${SOURCE_URL}"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DOWNLOADS_DIR=/app/downloads
COPY --from=dependencies /app/node_modules ./node_modules
COPY src ./src
COPY dashboard ./dashboard
COPY index.js LICENCE ./
COPY scripts/cli.ts scripts/verify.ts ./scripts/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "-g", "--"]
CMD ["node", "index.js"]
