FROM node:22-alpine
WORKDIR /app
COPY package.json *.js ./
COPY public ./public
ENV NODE_ENV=production PORT=3000
EXPOSE 3000
USER node
CMD ["node", "server.js"]
