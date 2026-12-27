#!/bin/bash
set -e
set -u

function create_database() {
    local database=$1
    echo "Checking / creating database '$database'..."
    psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" <<-EOSQL
        SELECT 'CREATE DATABASE $database'
        WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$database')\gexec
EOSQL
}

if [ -n "${POSTGRES_MULTIPLE_DATABASES:-}" ]; then
    echo "Multiple databases requested: $POSTGRES_MULTIPLE_DATABASES"
    for db in $(echo $POSTGRES_MULTIPLE_DATABASES | tr ',' ' '); do
        create_database "$db"
    done
    echo "All requested databases ensured."
fi

# Enable pgvector only when recommendation_db is part of this instance.
if psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" -tAc \
    "SELECT 1 FROM pg_database WHERE datname = 'recommendation_db'" | grep -q 1; then
    echo "Ensuring vector extension on recommendation_db..."
    psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "recommendation_db" <<-EOSQL
        CREATE EXTENSION IF NOT EXISTS vector;
EOSQL
    echo "pgvector enabled on recommendation_db."
else
    echo "Skipping pgvector setup; recommendation_db is not configured for this instance."
fi
