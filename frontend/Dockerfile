FROM node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:26-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ARG NEXT_PUBLIC_API_BASE_URL
ENV NEXT_PUBLIC_API_BASE_URL=$NEXT_PUBLIC_API_BASE_URL
# Optional: the git sha sent with browser error reports (lib/error-report.ts).
ARG NEXT_PUBLIC_RELEASE_SHA=""
ENV NEXT_PUBLIC_RELEASE_SHA=$NEXT_PUBLIC_RELEASE_SHA
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:26-alpine3.25 AS node
# Strip debug symbols from the node binary: 148.6 -> 126.0 MB. Full ICU stays (Vietnamese Intl
# dates/currency need it). binutils lives only in this stage, not in the runtime image.
RUN apk add --no-cache binutils && strip /usr/local/bin/node

# Runtime: plain Alpine (same release as node:26-alpine) + only the node binary. No npm/yarn/
# corepack and their caches (~30 MB less than node:26-alpine; deleting them in a later layer
# would not shrink the image).
FROM alpine:3.25
RUN apk add --no-cache libstdc++ libgcc \
 && addgroup -g 1000 node && adduser -u 1000 -G node -s /bin/sh -D node
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
