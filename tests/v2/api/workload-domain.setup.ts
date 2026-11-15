import { randomUUID } from "node:crypto";

// Parallel suites model separate deployments. Multi-instance admission tests explicitly share this domain.
process.env.WEBCG_V2_WORKLOAD_DOMAIN = `fixture-${randomUUID()}`;
