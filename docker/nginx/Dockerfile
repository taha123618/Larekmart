# ==============================================================================
# Larekmart - Nginx Reverse Proxy Dockerfile
# ==============================================================================

FROM nginx:alpine

COPY nginx.conf /etc/nginx/nginx.conf

RUN nginx -t \
    && touch /tmp/nginx.pid \
    && chown -R nginx:nginx /var/cache/nginx /var/log/nginx /etc/nginx /tmp/nginx.pid

# Run as the unprivileged nginx user; listens on 8080 (see nginx.conf).
USER nginx

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
