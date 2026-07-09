ARG NODE_IMAGE=node:22-bookworm-slim@sha256:6c74791e557ce11fc957704f6d4fe134a7bc8d6f5ca4403205b2966bd488f6b3

FROM ${NODE_IMAGE} AS build
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci
COPY utils/ /app/utils/
COPY config/api.js config/api.production.js /app/config/
COPY server/ ./
ENV BUILD_CHANNEL=production_sample_only \
    ISSUER_BUILD_MODE=sample_only
RUN npm run issuer:build:sample-only \
    && node scripts/assemble-sample-only-runtime.js /app/runtime \
    && npm prune --omit=dev \
    && npm cache clean --force

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    BUILD_CHANNEL=production_sample_only \
    PRODUCT_MODE=sample_only \
    LOG_TO_FILE=0
WORKDIR /app/server

COPY --from=build --chown=node:node /app/server/node_modules ./node_modules
COPY --from=build --chown=node:node /app/runtime/server ./
COPY --from=build --chown=node:node /app/runtime/utils /app/utils

RUN test ! -e /usr/local/bin/docker \
    && install -d -o node -g node /app/server/data

USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "require('node:http').get({host:'127.0.0.1',port:8787,path:'/readyz',headers:{Host:process.env.ADMIN_HOST||''}},r=>{let b='';r.on('data',c=>b+=c);r.on('end',()=>{try{if(r.statusCode!==200||JSON.parse(b).ok!==true)process.exit(1)}catch(_){process.exit(1)}})}).on('error',()=>process.exit(1))"
CMD ["node", "src/server.js"]
