FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY backend ./backend
RUN npm run build:api && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
RUN mkdir /exports && chown node:node /exports
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/backend/dist ./backend/dist
COPY database ./database
USER node
CMD ["node", "backend/dist/server.js"]
