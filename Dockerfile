# syntax = docker/dockerfile:1
FROM node:22-slim AS base
WORKDIR /app
RUN apt-get update -qq && apt-get install --no-install-recommends -y openssl && rm -rf /var/lib/apt/lists/*

FROM base AS build
RUN apt-get update -qq && apt-get install --no-install-recommends -y build-essential python-is-python3
COPY package.json package-lock.json ./
# el esquema va antes de npm ci: el postinstall corre "prisma generate"
COPY prisma ./prisma
RUN npm ci --include=dev
COPY . .
RUN npm run build && npm prune --omit=dev

FROM base
ENV NODE_ENV=production PORT=3000
COPY --from=build /app /app
EXPOSE 3000
CMD ["npm", "run", "start:railway"]
