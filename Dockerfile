# Build stage
FROM node:22-bookworm-slim AS builder

WORKDIR /app

# Skip puppeteer browser download (not needed for backend)
ENV PUPPETEER_SKIP_DOWNLOAD=true
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true

# Copy package files
COPY package*.json ./

# Install all dependencies (including dev for build)
RUN npm install --legacy-peer-deps

# Copy prisma schema
COPY prisma ./prisma/

# Generate Prisma client
RUN npx prisma generate

# Copy source code
COPY . .

# Build and verify the bundled media executables on the target platform.
RUN npm run build

# Production stage
FROM node:22-bookworm-slim

WORKDIR /app

# Skip puppeteer browser download (not needed for backend)
ENV PUPPETEER_SKIP_DOWNLOAD=true
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true

# Copy package files
COPY package*.json ./

# Bundled FFmpeg and FFprobe are production dependencies.
RUN npm install --omit=dev --legacy-peer-deps

# Copy prisma schema and generated client
COPY --from=builder /app/prisma ./prisma/
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma

# Copy built application
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/scripts/check-whatsapp-media.cjs ./scripts/check-whatsapp-media.cjs
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
RUN npm run media:check

# Expose port 3000
EXPOSE 3000

# Start the application
CMD ["npm", "start"]
