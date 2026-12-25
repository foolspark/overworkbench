// JSON 檔存取：原子寫入（tmp→rename）、寫入序列化、.bak 退路。
// 不可直接 writeFile：它會先截斷，並發讀到半截 → 解析失敗回空物件 → 被存回去 → 設定整份清空。
import fsp from 'node:fs/promises';
import path from 'node:path';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function readJson(file) {
  for (const f of [file, file + '.bak']) {
    try {
      const v = JSON.parse(await fsp.readFile(f, 'utf8'));
      if (v && typeof v === 'object') return v;
    } catch { /* 試下一個 */ }
  }
  return null;
}

export async function writeJsonAtomic(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  try { await fsp.copyFile(file, file + '.bak'); } catch { /* 首次沒有舊檔 */ }
  await writeTextAtomic(file, JSON.stringify(value, null, 1));
}

// 純文字原子寫入（不留 .bak；使用者專案裡的檔用這個，例：ISSUES.md）
// 暫存檔名要含流水號：同一毫秒對同一檔並發寫入時只靠時間戳會撞名、rename 失敗
let tmpSeq = 0;
export async function writeTextAtomic(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
  await fsp.writeFile(tmp, text, 'utf8');
  for (let i = 0; ; i++) { // Windows：目標被短暫開啟時 rename 會 EPERM/EBUSY
    try { await fsp.rename(tmp, file); return; } catch (e) {
      if (i >= 6) { try { await fsp.rm(tmp, { force: true }); } catch { /* */ } throw e; }
      await sleep(30 * (i + 1));
    }
  }
}

// 一個檔一個 Store：記憶體為真相、所有改動經 update() 序列化。
// serialize：只作用在寫進磁碟的那份（例：給舊版讀的相容鍵）；記憶體裡的 data 與 API 回應不經它
export class Store {
  constructor(file, normalize = (v) => v || {}, serialize = (v) => v) {
    this.file = file; this.normalize = normalize; this.serialize = serialize; this.data = null; this.queue = Promise.resolve();
  }
  async load() {
    if (!this.data) this.data = this.normalize(await readJson(this.file));
    return this.data;
  }
  async get() { return this.load(); }
  // fn(draft) 直接改 draft 或回傳新物件；寫入失敗會拋出（呼叫端決定要不要吞）
  update(fn) {
    const run = this.queue.then(async () => {
      const cur = await this.load();
      const draft = structuredClone(cur);
      const ret = await fn(draft);
      const next = this.normalize(ret === undefined ? draft : ret);
      await writeJsonAtomic(this.file, this.serialize(next));
      this.data = next;
      return next;
    });
    this.queue = run.catch(() => {});
    return run;
  }
}
