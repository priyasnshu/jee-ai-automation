FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    PORT=10000 \
    HOST=0.0.0.0 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

WORKDIR /app

# Native build prerequisites for better-sqlite3 and Poppler for PDF processing.
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       ca-certificates \
       python3 \
       make \
       g++ \
       pkg-config \
       poppler-utils \
    && rm -rf /var/lib/apt/lists/*

COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund \
    && npx playwright install --with-deps chromium

COPY . .

RUN mkdir -p /app/storage /ms-playwright \
    && chown -R node:node /app /ms-playwright

USER node

EXPOSE 10000

CMD ["bash", "scripts/render-start.sh"]
