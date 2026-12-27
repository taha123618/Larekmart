# ==============================================================================
# Larekmart - PgBouncer Dockerfile
# Production-ready PostgreSQL connection pooler for Daraz-scale concurrency
# ==============================================================================

FROM edoburu/pgbouncer:v1.23.1-p2

USER root
COPY pgbouncer.ini /etc/pgbouncer/pgbouncer.ini
COPY userlist.txt /etc/pgbouncer/userlist.txt
RUN chmod 0600 /etc/pgbouncer/userlist.txt && chown -R postgres:postgres /etc/pgbouncer

USER postgres
EXPOSE 6432
ENTRYPOINT ["/usr/bin/pgbouncer", "/etc/pgbouncer/pgbouncer.ini"]
