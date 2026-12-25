// 長任務：立即回 jobId，進度推送、可取消、同 key 互斥。
import { randomUUID } from 'node:crypto';

const KEEP_MS = 10 * 60 * 1000;

export class JobManager {
  constructor({ onEvent = () => {} } = {}) { this.jobs = new Map(); this.onEvent = onEvent; }
  list() { this._gc(); return [...this.jobs.values()].map(pub); }
  get(id) { const j = this.jobs.get(id); return j ? pub(j) : null; }

  // 同 key 已有執行中的工作 → 直接回那一筆
  start({ kind, label, key }, fn) {
    if (key) { const dup = [...this.jobs.values()].find((j) => j.key === key && j.status === 'running'); if (dup) return pub(dup); }
    const ctrl = new AbortController();
    const j = { id: randomUUID(), kind, label, key: key || null, status: 'running', message: '', pct: null, result: null, error: null, startedAt: Date.now(), endedAt: null, ctrl };
    this.jobs.set(j.id, j);
    const progress = (message, pct = null) => { if (j.status !== 'running') return; j.message = message; j.pct = pct; this.onEvent(pub(j)); };
    this.onEvent(pub(j));
    Promise.resolve().then(() => fn({ signal: ctrl.signal, progress })).then(
      (result) => { if (j.status === 'running') Object.assign(j, { status: 'done', result, endedAt: Date.now() }); this.onEvent(pub(j)); },
      (e) => { if (j.status === 'running') Object.assign(j, { status: e && e.code === 'ABORTED' ? 'cancelled' : 'error', error: String((e && e.message) || e), endedAt: Date.now() }); this.onEvent(pub(j)); },
    );
    return pub(j);
  }
  cancel(id) {
    const j = this.jobs.get(id); if (!j || j.status !== 'running') return false;
    j.ctrl.abort(); Object.assign(j, { status: 'cancelled', endedAt: Date.now() }); this.onEvent(pub(j)); return true;
  }
  _gc() { const now = Date.now(); for (const [id, j] of this.jobs) if (j.endedAt && now - j.endedAt > KEEP_MS) this.jobs.delete(id); }
}

const pub = (j) => ({ id: j.id, kind: j.kind, label: j.label, status: j.status, message: j.message, pct: j.pct, result: j.result, error: j.error, startedAt: j.startedAt, endedAt: j.endedAt });
