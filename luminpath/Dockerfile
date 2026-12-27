FROM node:24.22.3-alpine

LABEL io.hass.type="addon" io.hass.name="LuminPath"

RUN apk add --no-cache su-exec
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY backend ./backend
COPY src ./src
COPY index.html style.css server.js ./
COPY run.sh /usr/local/bin/luminpath-start
RUN chmod 755 /usr/local/bin/luminpath-start

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8099 \
    LUMINPATH_HA_ADDON=1 \
    LUMINPATH_DATA_DIR=/data/luminpath
EXPOSE 8099
CMD ["/usr/local/bin/luminpath-start"]
