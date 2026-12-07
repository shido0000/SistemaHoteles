FROM node:22-alpine AS build
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY services/core-pms/package.json services/core-pms/
RUN npm install --workspaces --include-workspace-root
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY services/core-pms services/core-pms
RUN npm run build -w @sistema/shared && npm run build -w @sistema/core-pms

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/services/core-pms/package.json ./services/core-pms/package.json
COPY --from=build /app/services/core-pms/dist ./services/core-pms/dist
COPY --from=build /app/services/core-pms/migrations ./services/core-pms/migrations
WORKDIR /app/services/core-pms
EXPOSE 3001
CMD ["node", "dist/server.js"]
