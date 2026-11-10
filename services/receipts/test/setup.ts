// Tests never touch the real receipt secret or a real Trace key: both point at throwaway files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tome-receipts-"));
process.env.TOME_RECEIPT_SECRET_FILE = path.join(dir, "receipt-secret");
process.env.TOME_TRACE_ENV = path.join(dir, "trace.env");
