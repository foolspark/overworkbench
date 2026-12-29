// 已知專案目錄（小寫路徑 → 原路徑）：待辦（features/handoff）與 git 路由共用的白名單。
// T-038 S4：原本在 issues.js，git.js 也 import；issues.js 搬進 features/handoff 後抽到這裡，核心路由不 import features/。
import fs from 'node:fs';
import path from 'node:path';
import { state } from '../../core/settings.js';
import { DATA_DIR } from '../../core/paths.js';

const SPEC_DIR = path.join(DATA_DIR, 'spec'); // 與 routes/spec.js 同一處

export function knownDirsOf({ convs, terms }) {
  const knownDirs = async () => {
    const [list, st] = await Promise.all([convs(), state.get()]);
    const map = new Map();
    const add = (d) => { if (d && typeof d === 'string') map.set(path.resolve(d).toLowerCase(), path.resolve(d)); };
    for (const c of list) add(c.projectCwd);
    st.favCwds.forEach(add);
    for (const t of terms.list()) add(t.cwd);
    // 需求 → Spec 跑過的目標專案（ticket 會寫進那裡的 ISSUES.md，還沒開過對話也要看得到）；釘選的專案（T-008）也算
    try { const p = JSON.parse(fs.readFileSync(path.join(SPEC_DIR, 'prefs.json'), 'utf8')); [...(p.recentProjects || []), ...(p.pinnedProjects || [])].forEach(add); } catch { /* 沒用過 */ }
    return map;
  };
  const resolveDir = async (d) => (typeof d === 'string' && d ? (await knownDirs()).get(path.resolve(d).toLowerCase()) || null : null);
  return { knownDirs, resolveDir };
}
