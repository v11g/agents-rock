# syntax=docker/dockerfile:1.10@sha256:865e5dd094beca432e8c0a1d5e1c465db5f998dca4e439981029b3b81fb39ed5
# Generic Node image: dependencies are fetched with lifecycle scripts off; project code only runs without network.
FROM node:22-slim
WORKDIR /app
COPY . .
RUN npm ci --ignore-scripts
RUN --network=none npm rebuild && npm run build --if-present
