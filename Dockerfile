# syntax=docker/dockerfile:1
FROM node:22-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --chown=node:node src/ ./src/

USER node

ENTRYPOINT ["node", "src/main.js", "--read-only", "--allow-properties"]
