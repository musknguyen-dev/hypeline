/**
 * First boot of a hosted instance: when the database does not exist yet and
 * SEED_DB_URL is set, download that snapshot (verified by SEED_DB_SHA256) so
 * the hosted server continues the markets, snapshots and fee ledger that were
 * started elsewhere. Does nothing once the database exists.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const dbPath = process.env.DB_PATH;
const url = process.env.SEED_DB_URL;
if (!dbPath || !url || fs.existsSync(dbPath)) process.exit(0);

const res = await fetch(url);
if (!res.ok) {
  console.error(`[seed] download failed: ${res.status}`);
  process.exit(1);
}
const buf = Buffer.from(await res.arrayBuffer());
const sha = crypto.createHash("sha256").update(buf).digest("hex");
if (process.env.SEED_DB_SHA256 && sha !== process.env.SEED_DB_SHA256) {
  console.error(`[seed] checksum mismatch (${sha}): refusing to use it`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
fs.writeFileSync(dbPath, buf);
console.log(`[seed] database restored from snapshot (${(buf.length / 1e6).toFixed(1)} MB, sha256 ${sha.slice(0, 12)}…)`);
