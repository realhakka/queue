// Everything the queue saves goes through here and is encrypted (AES-256-GCM) before it is written.
// The key is the DATA_KEY secret in Cloudflare. It is never in the database or in this repository.
const te = new TextEncoder(), td = new TextDecoder();

export class Vault {
  constructor(storage, secret) { this.raw = storage; this.secret = secret; this.tail = Promise.resolve(); this.unreadable = false; }

  async open() {
    if (!this.secret) return;
    const seed = await crypto.subtle.digest('SHA-256', te.encode('queue-data:' + this.secret));
    this.key = await crypto.subtle.importKey('raw', seed, 'AES-GCM', false, ['encrypt', 'decrypt']);
  }
  async seal(name, value) {
    if (!this.key) return value;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode(name) }, this.key, te.encode(JSON.stringify(value)));
    return { sealed: 1, iv, data };
  }
  async unseal(name, v) {
    if (v?.sealed !== 1) {
      if (v !== undefined && this.key) this.put(name, v);   // saved before encryption was on: encrypt it now
      return v;
    }
    try {
      return JSON.parse(td.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: v.iv, additionalData: te.encode(name) }, this.key, v.data)));
    } catch { this.unreadable = true; console.log('cannot decrypt a record: is DATA_KEY missing or changed?'); return undefined; }
  }

  async get(k) {
    await this.tail;   // see what was just written
    if (!Array.isArray(k)) return this.unseal(k, await this.raw.get(k));
    const out = new Map();
    for (const [n, v] of await this.raw.get(k)) { const x = await this.unseal(n, v); if (x !== undefined) out.set(n, x); }
    return out;
  }
  async list(o) {
    const out = new Map();
    for (const [n, v] of await this.raw.list(o)) { const x = await this.unseal(n, v); if (x !== undefined) out.set(n, x); }
    return out;
  }
  // Writes keep their order; flush() waits until they are all stored.
  put(k, v) {
    const items = Object.entries(typeof k === 'string' ? { [k]: v } : k).map(([n, x]) => [n, structuredClone(x)]);
    return this.queue(async () => { for (const [n, x] of items) await this.raw.put(n, await this.seal(n, x)); });
  }
  delete(k) { return this.queue(() => this.raw.delete(k)); }
  // If the key is missing or wrong, nothing is written, so the saved data stays intact.
  queue(job) { if (this.unreadable) return this.tail; this.tail = this.tail.then(job).catch((e) => { this.error = e; console.log('save failed', String(e)); }); return this.tail; }
  async flush() { await this.tail; if (this.error) { const e = this.error; this.error = null; throw e; } }
}
