import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

// Import this before the server in tests: it gives every process an empty user
// store, so auth stays off unless a test turns it on explicitly.
process.env.RGA_USERS_FILE = path.join(os.tmpdir(), `rga-test-users-${process.pid}-${crypto.randomBytes(4).toString("hex")}.json`);
delete process.env.RGA_PASSWORD;
