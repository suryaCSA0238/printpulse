FROM node:24-alpine

WORKDIR /app
COPY package*.json ./
COPY server/package*.json ./server/
COPY apps/customer/package*.json ./apps/customer/
COPY apps/provider/package*.json ./apps/provider/
COPY apps/admin/package*.json ./apps/admin/

RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=4000
EXPOSE 4000

CMD ["node", "server/src/index.js"]
