# HaiRent demo: one small Node server, no packages to install.
FROM node:22-slim
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY sample-data ./sample-data
COPY mock ./mock
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000
EXPOSE 3000
USER node
CMD ["node", "--no-warnings", "--experimental-strip-types", "src/web.ts"]
