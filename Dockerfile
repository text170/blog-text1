FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY --chown=node:node src ./src
COPY --chown=node:node scripts/migrate-attachments.js ./scripts/
COPY --chown=node:node public ./public
RUN npm run build:editor
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 BLOG_DATA_DIR=/app/data
EXPOSE 3000
CMD ["node", "src/server.js"]
