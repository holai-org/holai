# holai hub — rendezvous + relay for remote home access, tiny image
FROM node:20-alpine
WORKDIR /app
COPY server.js package*.json ./
RUN npm install --omit=dev --no-audit --no-fund
ENV HUB_PORT=8091 HUB_DATA=/app/data
EXPOSE 8091
CMD ["node", "server.js"]
