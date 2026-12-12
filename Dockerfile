# myTavern in a container: the server and the built page. Data and config.json live on volumes.
FROM node:22-bookworm-slim

# git: installing and updating third-party extensions and server plugins
RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates tini \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# the container listens on every interface (publish the port yourself) and so needs MYTAVERN_PASSWORD
ENV MYTAVERN_HOST=0.0.0.0 \
    MYTAVERN_DATA_DIR=/app/data \
    MYTAVERN_CONFIG=/app/config/config.json
VOLUME ["/app/data", "/app/config"]
EXPOSE 8100

ENTRYPOINT ["tini", "--"]
CMD ["npm", "start"]
