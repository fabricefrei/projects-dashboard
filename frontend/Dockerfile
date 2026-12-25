FROM nginxinc/nginx-unprivileged:stable-alpine
ENV LISTEN=127.0.0.1:8090 API=127.0.0.1:8091
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY public /usr/share/nginx/html
EXPOSE 8090
HEALTHCHECK --interval=60s --timeout=5s --start-period=20s --start-interval=1s CMD wget -q -O /dev/null "http://127.0.0.1:${LISTEN##*:}/icon.svg"
