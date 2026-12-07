FROM node:22-alpine AS build
WORKDIR /app
COPY package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY services/channel-manager/package.json services/channel-manager/
RUN npm install --workspaces --include-workspace-root
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY services/channel-manager services/channel-manager
RUN npm run build -w @sistema/shared && npm run build -w @sistema/channel-manager

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/services/channel-manager/package.json ./services/channel-manager/package.json
COPY --from=build /app/services/channel-manager/dist ./services/channel-manager/dist
WORKDIR /app/services/channel-manager
EXPOSE 3003
CMD ["node", "dist/server.js"]
