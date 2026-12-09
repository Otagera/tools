# Tools: one small Node server and a SQLite file.
#
# Ships:
#   - .output       the Nitro-bundled web server
#   - src/server    TypeScript source for the maintenance CLI
#                   (docker exec <container> node src/server/cli.ts status)
#
# Server code imports only node: builtins, so the CLI runs with Node's type
# stripping and no node_modules; node:sqlite means no native toolchain.

FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-alpine
RUN apk add --no-cache tini
# The commit this image was built from, shown by /auth/status.
ARG TOOLS_VERSION=dev
ENV TOOLS_VERSION=$TOOLS_VERSION
WORKDIR /app

COPY --from=build /app/.output ./.output
COPY --from=build /app/src/server ./src/server
# Source maps for the browser code, uploaded to Chatterbox at boot and
# never served (see chatterbox.vite.ts).
COPY --from=build /app/.sourcemaps ./.sourcemaps
COPY --from=build /app/package.json ./package.json

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    TOOLS_DATA_DIR=/data \
    TOOLS_LOG_LEVEL=info

VOLUME /data
EXPOSE 3000
ENTRYPOINT ["/sbin/tini", "--"]
# --enable-source-maps: stack traces name the original .ts files, so
# Chatterbox groups server errors the same way across deploys.
CMD ["node", "--enable-source-maps", ".output/server/index.mjs"]
