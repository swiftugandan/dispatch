-- Initialize Temporal server databases alongside the primary "dispatch" database.
-- Executed automatically on first boot by postgres:17-alpine (/docker-entrypoint-initdb.d/).

SELECT 'CREATE DATABASE temporal'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'temporal')\gexec

SELECT 'CREATE DATABASE temporal_visibility'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'temporal_visibility')\gexec
