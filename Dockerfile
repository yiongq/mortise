FROM node:22-bookworm

WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY LICENSE NOTICE ./
COPY packages ./packages
COPY adapters ./adapters

# The runtime image has no Git metadata; skip the root development prepare hook.
RUN corepack enable \
  && corepack prepare pnpm@10.30.2 --activate \
  && pnpm install --prod --frozen-lockfile --ignore-scripts \
  && pnpm --filter @mortise/server exec tsx --version

WORKDIR /app/packages/server
CMD ["node", "--import", "tsx", "src/cli/serve.ts"]
