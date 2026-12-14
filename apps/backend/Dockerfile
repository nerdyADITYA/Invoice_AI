# Aditya: backend image; build context is the repo root so the npm workspace lockfile is available.
# Sandbox conversion: no migrations or document storage; the API keeps nothing on disk.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
RUN npm ci -w apps/backend --omit=dev
COPY apps/backend apps/backend
USER node
EXPOSE 4000
CMD ["node", "apps/backend/src/server.js"]
