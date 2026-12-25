// 對話索引：對話清單的記憶體快照。檔案監看或 App 自己的異動呼叫 touch() 才重掃，其餘查詢共用快照。
export class ConversationIndex {
  // scan(): Promise<對話陣列>；trustMs：沒被 touch 的快照最多信任多久（接住監看漏掉的外部異動）
  constructor({ scan, trustMs = 1500, now = Date.now } = {}) {
    this.scan = scan; this.trustMs = trustMs; this.now = now;
    this.snap = null; this.byId = new Map(); this.at = 0;
    this.gen = 0; this.cleanGen = -1; this.running = null;
  }

  touch() { this.gen++; }

  get fresh() { return !!this.snap && this.cleanGen === this.gen && this.now() - this.at < this.trustMs; }

  async list({ fresh = false } = {}) {
    if (!fresh && this.fresh) return this.snap;
    // 進行中的掃描若在最近一次 touch 之後才開始，結果一樣新，直接共用
    if (this.running && this.running.gen === this.gen && !fresh) return this.running.p;
    const gen = this.gen;
    const p = this.scan().then((list) => {
      if (this.running && this.running.p === p) this.running = null;
      this.snap = list; this.byId = new Map(list.map((c) => [c.id, c])); this.at = this.now(); this.cleanGen = gen;
      return list;
    }, (e) => { if (this.running && this.running.p === p) this.running = null; throw e; });
    this.running = { gen, p };
    return p;
  }

  // 快照裡沒有就重掃一次：剛建立的對話可能還沒進快照
  async get(id) {
    const before = this.snap;
    await this.list();
    if (!this.byId.has(id) && this.snap === before) await this.list({ fresh: true });
    return this.byId.get(id) || null;
  }
}
