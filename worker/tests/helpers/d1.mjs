import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateKeyPairSync, sign } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_PATH = path.resolve(__dirname, '../../schema.sql');

class TestStatement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.params = [];
  }

  bind(...params) {
    this.params = params;
    return this;
  }

  async first() {
    return this.db.prepare(this.sql).get(...this.params) ?? null;
  }

  async all() {
    return { results: this.db.prepare(this.sql).all(...this.params), success: true };
  }

  async run() {
    const result = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      meta: { changes: Number(result.changes ?? 0), last_row_id: result.lastInsertRowid },
    };
  }
}

/**
 * Minimal D1-compatible in-memory database backed by Node's built-in SQLite.
 * Enough for worker unit tests (prepare/bind/first/all/run).
 */
export function createTestD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(SCHEMA_PATH, 'utf8'));
  return {
    __sqlite: db,
    prepare(sql) {
      return new TestStatement(db, sql);
    },
    async batch(statements) {
      return await Promise.all(statements.map((statement) => statement.run()));
    },
  };
}

export function createWebhookKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const rawPublicKey = Buffer.from(spki).subarray(-32);
  return {
    publicKeyHex: rawPublicKey.toString('hex'),
    signBody(rawBody) {
      return sign(null, Buffer.from(rawBody), privateKey).toString('hex');
    },
  };
}

export function makeSignedWebhookRequest(payload, keys, options = {}) {
  const rawBody = JSON.stringify(payload);
  const signature = options.signature ?? keys.signBody(rawBody);
  return new Request('https://worker.test/api/webhooks/payment', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Webhook-Signature': signature,
      'X-Webhook-Version': options.version ?? '3',
    },
    body: rawBody,
  });
}
