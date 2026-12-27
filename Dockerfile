FROM node:22-slim AS build
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci
COPY . .
RUN npm run db:generate && npm run build

# One long-running process serves the API, both real-time transports, the simulator and the web app.
FROM node:22-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app ./
USER node
EXPOSE 4100
HEALTHCHECK --interval=15s --timeout=4s --start-period=40s CMD node -e "fetch('http://localhost:'+(process.env.SERVER_PORT||process.env.PORT||4100)+'/api/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# channel_binding (added by some hosts, e.g. Neon) is dropped from DATABASE_URL: Prisma does not need it.
CMD ["sh", "-c", "export DATABASE_URL=$(printf %s \"$DATABASE_URL\" | sed -e 's/?channel_binding=[^&]*&/?/' -e 's/[?&]channel_binding=[^&]*//') && cd server && npx prisma migrate deploy && node dist/seed.js && exec node dist/index.js"]
