# mc-convert HTTP sidecar: builds the fork library, then serves sidecar/server.mjs
# (arm64 native build on the deploy host)
FROM node:22-bookworm-slim AS claude
ARG CLAUDE_CODE_VERSION=2.1.340
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
    && cd /usr/local/lib/node_modules/@anthropic-ai/claude-code \
    && node install.cjs

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsup.config.ts ./
COPY src ./src
COPY test ./test
RUN npm ci --no-audit --no-fund && npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    OPENAI_BASE_URL=http://127.0.0.1:8201/v1 \
    OPENAI_API_KEY=claude-shim \
    OPENAI_MODEL=sonnet \
    OPENAI_VL_MODEL=sonnet \
    OPENAI_REASONING_EFFORT=medium
WORKDIR /app
COPY package.json package-lock.json ./
COPY --from=build /app/dist ./dist
RUN npm ci --no-audit --no-fund --omit=dev --ignore-scripts && rm -rf node_modules/.cache
COPY --from=claude /usr/local/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe /usr/local/bin/claude
COPY sidecar ./sidecar
EXPOSE 8200
CMD ["node", "sidecar/server.mjs"]