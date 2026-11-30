FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY scripts ./scripts
ENV NODE_ENV=production
EXPOSE 3000
# SIGTERM triggers a graceful shutdown: creds flushed, sockets closed WITHOUT logout, leases released.
STOPSIGNAL SIGTERM
CMD ["node", "src/server.js"]
