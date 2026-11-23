# Build from the project root: docker build -t smartpos .
FROM node:24-alpine
WORKDIR /app
COPY server/package*.json ./server/
RUN cd server && npm install --omit=dev
COPY server ./server
COPY www ./www
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server/server.js"]
