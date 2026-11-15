\getenv auth_password V2_AUTH_DB_PASSWORD
\getenv api_password V2_API_DB_PASSWORD
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE ROLE supabase_auth_admin LOGIN NOINHERIT PASSWORD :'auth_password';
CREATE SCHEMA auth AUTHORIZATION supabase_auth_admin;
ALTER ROLE supabase_auth_admin SET search_path = auth;
CREATE ROLE v2_api LOGIN NOINHERIT PASSWORD :'api_password';
GRANT CONNECT, CREATE ON DATABASE webcg_v2_dev TO v2_api;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE EXTENSION IF NOT EXISTS pgcrypto;
