FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/data \
    PORT=3000 \
    TZ=Europe/Amsterdam
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY app.cjs ./
COPY src ./src
COPY public ./public
VOLUME /data
EXPOSE 3000
USER node
CMD ["node", "src/server.js"]
