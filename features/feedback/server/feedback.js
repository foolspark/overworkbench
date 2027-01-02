// features/feedback/server/feedback.js — 意見回報：整理（AI，用完即丟）、環境資訊、送出（存本機副本＋開預填好的 GitHub Issue 頁）。
import { settings } from '../../../v2/core/settings.js';
import * as plugins from '../../../v2/core/plugins.js';
import { isEnabled } from '../../../v2/core/agents/gate.js';
import { draftFeedback, collectEnv, composeIssue, issueUrl, saveLocal, FEEDBACK_REPO, FEEDBACK_DIR, FB_MAX } from '../../../v2/core/feedback.js';
import { openNote } from '../../../v2/core/notes.js';
import { pickRunner, bgUnsupported, noteResult } from '../../../v2/core/bgjobs.js';
import { appLog } from '../../../v2/core/applog.js';

export default function mount(app, { appRoot }) {
  const env = async () => { const se = await settings.get(); return collectEnv({ appRoot, plugins: plugins.registry.list().filter((m) => plugins.registry.active(se, m)).map((m) => m.id), claudeOn: isEnabled(se, 'claude') }); };

  app.get('/api/feedback/env', async (req, res) => res.json({ ok: true, env: await env(), repo: FEEDBACK_REPO, dir: FEEDBACK_DIR, max: FB_MAX }));

  // 最近的日誌（CC-65）：已遮罩；前端勾「附上最近的日誌」前可以先看
  app.get('/api/feedback/logs', async (req, res) => res.json({ ok: true, lines: await appLog.tail(), file: appLog.file }));

  // 前端關掉視窗＝連線中斷＝殺子行程（同 Vibe）
  app.post('/api/feedback/draft', async (req, res) => {
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    const b = req.body || {};
    const p = pickRunner('feedback', await settings.get()); if (!p) return res.json(bgUnsupported()); // 前端改成直接用原文（AI 失敗時本來就可以）
    const model = ['haiku', 'sonnet'].includes(b.model) ? b.model : 'haiku';
    try { res.json(noteResult({ ok: true, ...(await draftFeedback(b.text, { type: b.type, model, signal: ac.signal })) }, p.note)); }
    catch (e) { if (!ac.signal.aborted) res.json({ ok: false, error: String(e.message || e) }); }
  });

  // 送出＝存本機副本＋用瀏覽器開預填網址；真正送出由使用者在 GitHub 頁面按
  app.post('/api/feedback/submit', async (req, res) => {
    const b = req.body || {};
    if (!String(b.title || '').trim() && !String(b.body || '').trim() && !String(b.original || '').trim()) return res.json({ ok: false, error: '內容是空的' });
    const issue = composeIssue({ type: b.type, title: b.title, body: b.body, original: String(b.original || ''), env: b.env === false ? null : await env(), logs: b.logs === true ? await appLog.tail() : null });
    const { url, truncated } = issueUrl(issue);
    let file = null; try { file = await saveLocal(issue); } catch { /* 副本存不了不擋送出 */ }
    let opened = true; try { await openNote(url); } catch { opened = false; }
    res.json({ ok: true, url, truncated, opened, file, full: truncated ? issue.body : null });
  });
}
