FROM node:22-alpine
RUN mkdir /data && chown node /data
WORKDIR /srv/app
COPY server.js seed.js ./
USER node
