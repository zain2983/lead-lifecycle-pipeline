# The app image of `docker compose --profile conversions`: the workspace with its dependencies installed.
# For local use: it runs the web app in development mode and the conversions worker from TypeScript source.
# No secret goes into the image (.dockerignore); compose passes .env to the containers at run time.
FROM node:24-bookworm
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile && pnpm db:generate
