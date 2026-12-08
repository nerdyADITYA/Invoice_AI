# Aditya: backend image; build context is the repo root so the npm workspace lockfile and migrations are available.
FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/backend/package.json apps/backend/
COPY apps/frontend/package.json apps/frontend/
RUN npm ci -w apps/backend --omit=dev
COPY apps/backend apps/backend
COPY database database
# Aditya: document storage mount point, owned by the app user so a fresh named volume is writable.
RUN mkdir -p /data/documents && chown node:node /data/documents
USER node
EXPOSE 4000
CMD ["sh", "-c", "node apps/backend/src/scripts/migrate.js && node apps/backend/src/server.js"]
