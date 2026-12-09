// Password lock and encrypted secrets (WebCrypto PBKDF2 + AES-GCM).
// The password is never stored; only a salted PBKDF2 hash used to verify it.
const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
const ITER = 310000;

export const store = {
  get(k, d = null) { try { const v = localStorage.getItem('exelix.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { localStorage.setItem('exelix.' + k, JSON.stringify(v)); },
  del(k) { localStorage.removeItem('exelix.' + k); },
};

async function deriveBits(password, salt) {
  const base = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, base, 512);
}

let sessionKey = null; // AES key, in memory only while unlocked
let secretsCache = {};

export const vault = {
  hasPassword() { return !!store.get('pw'); },
  isUnlocked() { return !!sessionKey; },

  async setPassword(pw) {
    if (!pw || pw.length < 8) throw new Error('Password must be at least 8 characters.');
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const bits = new Uint8Array(await deriveBits(pw, salt));
    store.set('pw', { salt: b64(salt), check: b64(bits.slice(0, 32)) });
    sessionKey = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
    secretsCache = {};
    await this.saveSecrets();
  },

  async verify(pw) {
    const rec = store.get('pw');
    if (!rec) return false;
    const bits = new Uint8Array(await deriveBits(pw, unb64(rec.salt)));
    return b64(bits.slice(0, 32)) === rec.check ? bits : false;
  },

  async unlock(pw) {
    const bits = await this.verify(pw);
    if (!bits) { const f = (store.get('pwFails', 0) + 1); store.set('pwFails', f); return false; }
    store.set('pwFails', 0);
    sessionKey = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, ['encrypt', 'decrypt']);
    secretsCache = await this.loadSecrets();
    return true;
  },

  async changePassword(oldPw, newPw) {
    if (!(await this.unlock(oldPw))) throw new Error('Current password is wrong.');
    const keep = { ...secretsCache };
    await this.setPassword(newPw);
    secretsCache = keep; await this.saveSecrets();
  },

  lock() { sessionKey = null; secretsCache = {}; },

  async saveSecrets() {
    if (!sessionKey) throw new Error('Locked');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, sessionKey, enc.encode(JSON.stringify(secretsCache)));
    store.set('secrets', { iv: b64(iv), ct: b64(ct) });
  },

  async loadSecrets() {
    const rec = store.get('secrets');
    if (!rec || !sessionKey) return {};
    try {
      const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(rec.iv) }, sessionKey, unb64(rec.ct));
      return JSON.parse(dec.decode(pt));
    } catch { return {}; }
  },

  secret(k) { return secretsCache[k] || ''; },
  async setSecret(k, v) { secretsCache[k] = v; await this.saveSecrets(); },
};
