# syntax=docker/dockerfile:1
FROM node:22-slim

LABEL io.modelcontextprotocol.server.name="io.github.iv23/sap-commerce-cloud-portal-mcp"

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force

COPY --chown=node:node src/ ./src/

USER node

ENTRYPOINT ["node", "src/main.js", "--read-only", "--allow-properties"]
