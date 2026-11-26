FROM node:22-alpine
WORKDIR /srv/app
COPY . .
RUN node build.cjs
USER node
