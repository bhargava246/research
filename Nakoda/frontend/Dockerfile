FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY public ./public
COPY scripts ./scripts
ENV PORT=8080 BACKEND_URL=""
# Set API_BASE=https://api.yourdomain.com at runtime (generates /config.js), or put a reverse proxy in front.
EXPOSE 8080
CMD ["node", "scripts/serve.js"]
