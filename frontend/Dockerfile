# The frontend service. Build from frontend/: docker build -t sookurg-frontend .
# 1. The static build (SvelteKit, adapter-static; SSR is off).
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . ./
RUN npm run build

# 2. Caddy serves it and forwards /api to the backend (BACKEND_URL), so the browser sees one
# origin: the session cookie stays first-party and the backend's origin check passes.
FROM caddy:2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/build /srv
