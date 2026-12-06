FROM node:24-alpine
WORKDIR /app
COPY server.mjs cli.mjs ./
ENV PORT=8787
ENV HOST=0.0.0.0
ENV DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8787
CMD ["node", "/app/server.mjs"]
