FROM node:22-alpine AS build
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY services/booking-engine/package.json services/booking-engine/
RUN npm install --workspaces --include-workspace-root
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY services/booking-engine services/booking-engine
RUN npm run build -w @sistema/shared && npm run build -w @sistema/booking-engine

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/services/booking-engine/package.json ./services/booking-engine/package.json
COPY --from=build /app/services/booking-engine/dist ./services/booking-engine/dist
WORKDIR /app/services/booking-engine
EXPOSE 3002
CMD ["node", "dist/server.js"]
