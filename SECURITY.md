# Security reports

Do not put live tokens, account passwords, database contents or unpublished
broadcast material in public issues. Report vulnerabilities privately to the
repository maintainer. When a public GitHub repository is created, its owner
should enable private vulnerability reporting before accepting reports there.
This source directory does not yet configure a public reporting endpoint.

The bundled Compose environments are for local development and tests, bound
to `127.0.0.1`. Local Auth automatically confirms email and is not a production
authentication configuration. Use explicit HTTPS Auth and deployment settings
for hosted environments. Keep output-client registration keys and local state
outside version control.
