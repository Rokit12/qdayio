# Allowance Vault: one image for tests, deploy scripts, agent, x402 merchant and dashboard.
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Compile at build time so containers start instantly (downloads solc 0.8.24).
RUN npx hardhat compile
EXPOSE 5173 8402
# Default: run the test suite. Override the command for other roles (see docker-compose.yml).
CMD ["npx", "hardhat", "test"]
