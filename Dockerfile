FROM node:22-alpine
WORKDIR /app
COPY package.json cli.js mcp-stdio.js mcp-http.js ./
COPY lib ./lib
USER node
ENTRYPOINT ["node", "/app/mcp-stdio.js"]
