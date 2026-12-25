FROM node:24-alpine
ENV NODE_ENV=production DATA_DIR=/data
WORKDIR /app
COPY *.js package.json ./
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8091
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s --start-interval=1s CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-8091}/healthz"
CMD ["node", "server.js"]
