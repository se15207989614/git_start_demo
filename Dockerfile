FROM node:20-alpine

WORKDIR /app

# Install dependencies
COPY package.json ./
RUN npm install --production

# Copy source
COPY server.js ./
COPY public/ ./public/

EXPOSE 9003

CMD ["node", "server.js"]
