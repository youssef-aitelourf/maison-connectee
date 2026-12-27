# The SmartThings CLI needs glibc 2.38 or newer: Debian 13 (trixie).
FROM node:24-trixie-slim
WORKDIR /app
COPY ewelink.mjs tv.mjs ./
COPY api ./api
CMD ["node", "api/server.mjs"]
