FROM node:24.21.0-trixie-slim@sha256:173f125896c3b47ddf056734c7ea789d04595a6a08769a8f78e0df642781fb66 AS build

WORKDIR /app

RUN npm install --global npm@11.19.0

COPY package.json package-lock.json ./
RUN npm ci --engine-strict --no-audit --no-fund

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
COPY docs/project-progress/dashboard.html docs/project-progress/tracker.json ./docs/project-progress/
RUN npm run build
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM gcr.io/distroless/cc-debian13:nonroot@sha256:29ee70762214fe8190cea04ef1c0a84a8365879e047ce8f911ae5a5ab2355fa2 AS runtime

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

WORKDIR /app

COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/docs/project-progress/dashboard.html ./docs/project-progress/dashboard.html
COPY --from=build /app/docs/project-progress/tracker.json ./docs/project-progress/tracker.json

USER 65532:65532

EXPOSE 3000

CMD ["node", "dist/api.js"]
