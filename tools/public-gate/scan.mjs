// T-017 公開閘門掃描器。四種規則：privacy（不能豁免）、url、brand、identity。
// 兩種 profile：repo（載入 allowlist.transitional.json、略過 paths.mjs 的 REPO_PROFILE_SKIPS）、public（不載入過渡白名單）。
// 回報一律是 file:line＋規則名稱；隱私命中不回顯原文（私人詞、token、家目錄都不印出來）。
//
// 用法（程式）：scan({ root, profile?, gateDir?, privateWordsFile?, files? }) → { profile, findings, notes, filesScanned }
// 用法（CLI）：node tools/public-gate/scan.mjs [--root <dir>] [--profile repo|public] [--private-words <file>]
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isRepoProfileSkipped, skippedRulesFor, toPosix } from './paths.mjs';

export const GATE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PRIVATE_WORDS_NAME = 'public-gate-private.txt';
export const NOTE_NO_PRIVATE_WORDS = '略過私人詞規則：沒有詞檔';
export const NOTE_NO_REWRITE = '略過身分規則：沒有 rewrite.json（公開樹沒有身分來源）';

const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const readJsonIf = (f) => (fs.existsSync(f) ? readJson(f) : null);

// ---------- 資料載入 ----------

// D24：過渡白名單存在就是 repo profile，否則 public
export const detectProfile = (gateDir = GATE_DIR) =>
  (fs.existsSync(path.join(gateDir, 'allowlist.transitional.json')) ? 'repo' : 'public');

function git(cwd, args) {
  try { return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }
  catch { return null; }
}

// root 是 git 工作樹的頂層才算（避免往上撿到父層 repo）
function gitTopLevel(root) {
  const top = git(root, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const norm = (p) => fs.realpathSync.native(p).toLowerCase();
  try { return norm(top) === norm(root) ? top : null; } catch { return null; }
}

// D20、D36：預設私人詞檔在 <git-common-dir>/info/；不是 git 工作樹就沒有預設
export function defaultPrivateWordsFile(root) {
  if (!gitTopLevel(root)) return null;
  const common = git(root, ['rev-parse', '--git-common-dir']);
  return common ? path.join(path.resolve(root, common), 'info', PRIVATE_WORDS_NAME) : null;
}

export function readPrivateWords(file) {
  if (!file || !fs.existsSync(file)) return null;
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim()).filter((s) => s && !s.startsWith('#'))
    .map((s) => s.toLowerCase());
}

export function loadContext({ root, profile, gateDir = GATE_DIR, privateWordsFile } = {}) {
  const prof = profile || detectProfile(gateDir);
  if (prof !== 'repo' && prof !== 'public') throw new Error(`未知的 profile：${prof}`);
  const notes = [];
  const allowlist = readJson(path.join(gateDir, 'allowlist.json'));
  const brands = readJson(path.join(gateDir, 'brands.json'));
  const transitional = prof === 'repo' ? readJsonIf(path.join(gateDir, 'allowlist.transitional.json')) : null;
  const rewrite = readJsonIf(path.join(gateDir, 'rewrite.json'));
  const wordsFile = privateWordsFile === undefined ? defaultPrivateWordsFile(root) : privateWordsFile;
  const privateWords = readPrivateWords(wordsFile);
  if (!privateWords) notes.push(NOTE_NO_PRIVATE_WORDS);
  return { root, profile: prof, gateDir, allowlist, brands, transitional, rewrite, privateWords, notes };
}

// ---------- 共用判斷 ----------

const RESERVED_TLDS = new Set(['example', 'test', 'invalid', 'localhost']);
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org'];
const underDomain = (host, d) => host === d || host.endsWith('.' + d);

// D22、D32：保留網域（.example/.test/.invalid/.localhost、example.com/net/org）
export function isReservedHost(host) {
  const h = String(host).toLowerCase().replace(/\.$/, '');
  return RESERVED_TLDS.has(h.split('.').pop()) || RESERVED_DOMAINS.some((d) => underDomain(h, d));
}

// ---------- 行內豁免（AC3.3） ----------
// 回傳這一行有效的豁免目標（小寫），例：brand-ok(PayPal)：原因 → Set{'paypal'}。
// 標記是 brand-ok(目標) 或 public-ok(目標)（目標可用逗號分隔多個）；一串連續標記共用最後一個「：原因」（D30），
// 原因空白就不成立。規則的命中若帶 target 且 target 在集合裡、規則又是 exemptable，就會被丟掉；privacy 永遠不會。
const EXEMPT_RE = /((?:(?:brand-ok|public-ok)\([^)]*\)[\s,]*)+)[：:]\s*(\S)/gi;
const EXEMPT_MARK_RE = /(?:brand-ok|public-ok)\(([^)]*)\)/gi;
export function parseExemptions(line) {
  const out = new Set();
  if (!line.includes('-ok(')) return out;
  for (const m of line.matchAll(EXEMPT_RE)) {
    for (const mk of m[1].matchAll(EXEMPT_MARK_RE)) {
      for (const t of mk[1].split(/[,，、]/)) { const v = t.trim().toLowerCase(); if (v) out.add(v); }
    }
  }
  return out;
}

// ---------- 網址候選（url 與 brand 規則共用） ----------
const SCHEME_URL_RE = /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s'"`\u0080-￿]*/g;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const PLACEHOLDER_RE = /[<>{}$%*]/;

// D39：佔位主機（<…>、${…}）回 null；其餘先用 new URL() 取主機，丟錯就退回 regex（取 user:pass@ 之後、埠之前的那段）
function hostOfSchemeUrl(span) {
  const rest = span.slice(span.indexOf('://') + 3);
  const auth = rest.split(/[/?#]/)[0];
  const afterUser = auth.slice(auth.lastIndexOf('@') + 1);
  if (afterUser.startsWith('[')) return afterUser; // IPv6 字面值
  const hostPart = afterUser.split(':')[0];
  if (!hostPart || PLACEHOLDER_RE.test(hostPart)) return null;
  let host;
  try { host = new URL(span).hostname; } catch { host = (hostPart.match(/^[A-Za-z0-9._~-]+/) || [''])[0]; }
  host = host.toLowerCase().replace(/\.$/, '');
  return host || null;
}

function bareDomainRe(tlds) {
  const alt = tlds.map((t) => t.replace(/[^a-z0-9]/gi, '')).filter(Boolean).sort((x, y) => y.length - x.length).join('|');
  return new RegExp(String.raw`(?<![\w.@\\-])((?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+(?:${alt}))(?![\w-]|\.\w)`, 'gi');
}

// CC-131：裸網域後面接 ( [ ?. 是 JS 呼叫／索引／可選鏈，不是網址；常當變數名的 .ai／.io 另外排除接 ) ? 與 && || == != 的寫法
// （result.ai?.x、fn(x.ai)、p.result.ai && …）。其他 TLD 接 ) 或 && 仍算網址（(example.com)、curl example.com && …）。
const CALL_AFTER_RE = /^(?:[([]|\?\.)/;
const IDENT_TLDS = new Set(['ai', 'io']);
const IDENT_AFTER_RE = /^(?:[)?]|\s*(?:&&|\|\||[=!]==?))/;
function isPropertyAccess(span, after) {
  if (CALL_AFTER_RE.test(after)) return true;
  return IDENT_TLDS.has(span.slice(span.lastIndexOf('.') + 1).toLowerCase()) && IDENT_AFTER_RE.test(after);
}

// 回傳 { cands: [{host}], masked }：masked 是把網址片段換成空白後的文字（brand 規則用，網址片段不再比對品牌）
function urlCandidates(text, bareRe) {
  const cands = [];
  let masked = text.replace(SCHEME_URL_RE, (span) => {
    const host = hostOfSchemeUrl(span);
    if (host) cands.push({ host });
    return ' '.repeat(span.length);
  });
  masked = masked.replace(bareRe, (span, _host, offset, str) => {
    if (isPropertyAccess(span, str.slice(offset + span.length))) return span;
    cands.push({ host: span.toLowerCase() });
    return ' '.repeat(span.length);
  });
  return { cands, masked };
}

const entryName = (e, key) => String(typeof e === 'string' ? e : e?.[key] ?? '').toLowerCase();

// ---------- 規則 ----------
// 每條規則：{ name, exemptable, prepare(ctx) → state | { skip: '原因' }, line(text, state, ctx) → [{ kind, message, target? }] }
// prepare 回 { skip } 時整條規則略過，原因寫進 notes。新增規則：寫好物件後放進 RULES。

const FILE_EXT_TLDS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'ico', 'js', 'mjs', 'cjs', 'ts', 'json', 'md',
  'css', 'html', 'txt', 'lock', 'yml', 'yaml', 'map']);

const HOME_RE = /(?<![\w.~-])(?:[A-Za-z]:)?[\\/]{1,2}(?:Users|home)[\\/]{1,2}/gi;
const EMAIL_RE = /(?<![\w.+-])[\w.+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)\.?/g;
const SECRET_RES = [
  ['github-token', 'GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/],
  ['aws-key', 'AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private-key', '私鑰', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
];

export const privacyRule = {
  name: 'privacy',
  exemptable: false,
  prepare(ctx) {
    const users = (ctx.allowlist.placeholderUsers || []).map((u) => u.toLowerCase());
    const mailDomains = (ctx.allowlist.emailDomains || []).map((d) => d.domain.toLowerCase());
    return { users, mailDomains, words: ctx.privateWords || [] };
  },
  line(text, st) {
    const out = [];
    // 家目錄：佔位使用者（含 "A B" 這種帶空白的）放行；名稱不是英數開頭（<user>、%USERNAME%、${…}、...）視為佔位
    for (const m of text.matchAll(HOME_RE)) {
      const rest = text.slice(m.index + m[0].length);
      const low = rest.toLowerCase();
      if (st.users.some((u) => low.startsWith(u) && !/[\w-]/.test(rest.charAt(u.length)))) continue;
      if (!/^\w/.test(rest)) continue;
      out.push({ kind: 'home-dir', message: '家目錄含真實使用者名稱（不在 placeholderUsers）' });
      break;
    }
    // email：比對網域（D18），emailDomains 與保留網域放行（D32）；TLD 是副檔名的（icon@2x.png）不算 email
    for (const m of text.matchAll(EMAIL_RE)) {
      const domain = m[1].toLowerCase();
      const tld = domain.split('.').pop();
      if (!/^[a-z]{2,}$/.test(tld) || FILE_EXT_TLDS.has(tld)) continue;
      if (st.mailDomains.some((d) => underDomain(domain, d)) || isReservedHost(domain)) continue;
      out.push({ kind: 'email', message: 'email 網域不在 emailDomains 白名單' });
    }
    for (const [kind, label, re] of SECRET_RES) if (re.test(text)) out.push({ kind, message: `疑似${label}` });
    if (st.words.length) {
      const low = text.toLowerCase();
      if (st.words.some((w) => low.includes(w))) out.push({ kind: 'private-word', message: '命中私人詞（不顯示內容）' });
    }
    return out;
  },
};

// S1b（AC3.5）：找候選網址（scheme 網址＋allowlist.tlds 的裸網域），依 allowlist.domains、保留網域、IP、localhost、
// 單段主機、ts.net 放行；命中帶 target＝主機，供 public-ok(<主機>) 豁免。email 的網域不算網址候選（AC1.8）。
export const urlRule = {
  name: 'url',
  exemptable: true,
  prepare(ctx) {
    const domains = [...(ctx.allowlist.domains || []), ...(ctx.transitional?.domains || [])].map((e) => entryName(e, 'domain')).filter(Boolean);
    return { domains, bareRe: bareDomainRe(ctx.allowlist.tlds || []) };
  },
  line(text, st) {
    if (!text.includes('.') && !text.includes('://')) return [];
    const out = [];
    for (const { host } of urlCandidates(text, st.bareRe).cands) {
      if (!host.includes('.') || host.startsWith('[') || IPV4_RE.test(host)) continue;
      if (isReservedHost(host) || underDomain(host, 'ts.net') || st.domains.some((d) => underDomain(host, d))) continue;
      out.push({ kind: 'url', message: '網址主機不在 allowlist.domains', target: host });
    }
    return out;
  },
};

// S1b（AC3.2）：brands.json 字典不分大小寫、單字邊界比對，網址片段不比對（D29）；不在 allowlist.brands 就回報，target＝品牌名。
export const brandRule = {
  name: 'brand',
  exemptable: true,
  prepare(ctx) {
    const allowed = new Set([...(ctx.allowlist.brands || []), ...(ctx.transitional?.brands || [])].map((e) => entryName(e, 'name')));
    const esc = (w) => w.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const edge = (w, side) => (/[A-Za-z0-9_]/.test(side === 'l' ? w[0] : w[w.length - 1]) ? (side === 'l' ? '(?<![A-Za-z0-9_])' : '(?![A-Za-z0-9_])') : '');
    const items = (ctx.brands.brands || []).filter((b) => !allowed.has(b.name.toLowerCase())).map((b) => ({
      name: b.name,
      re: new RegExp((b.aliases || []).concat(b.name).map((w) => `${edge(w, 'l')}${esc(w)}${edge(w, 'r')}`).join('|'), 'i'),
    }));
    return { items, bareRe: bareDomainRe(ctx.allowlist.tlds || []) };
  },
  line(text, st) {
    if (!st.items.length) return [];
    const { masked } = urlCandidates(text, st.bareRe);
    return st.items.filter((it) => it.re.test(masked)).map((it) => ({ kind: 'brand', message: '品牌字典命中且不在 allowlist.brands', target: it.name }));
  },
};

// 身分：rewrite.json 的 from（D26），每行最多 1 筆；repo profile 由過渡白名單放行；沒有 rewrite.json 就略過（D34）
export const identityRule = {
  name: 'identity',
  exemptable: true,
  prepare(ctx) {
    if (!ctx.rewrite) return { skip: NOTE_NO_REWRITE };
    if (ctx.transitional?.allowIdentity) return { skip: null };
    const terms = ctx.rewrite.map((r) => String(r.from)).filter(Boolean).sort((a, b) => b.length - a.length);
    return { terms: terms.map((t) => t.toLowerCase()) };
  },
  line(text, st) {
    const low = text.toLowerCase();
    const i = st.terms.findIndex((t) => low.includes(t));
    return i < 0 ? [] : [{ kind: 'identity', message: `私有身分字串（rewrite.json 依長度排序第 ${i + 1} 條）`, target: st.terms[i] }];
  },
};

export const RULES = [privacyRule, urlRule, brandRule, identityRule];

// ---------- 檔案列舉 ----------

const SKIP_DIRS = new Set(['node_modules', '.git']);
function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return SKIP_DIRS.has(d.name) ? [] : walk(p, base);
    return d.isFile() ? [toPosix(path.relative(base, p))] : [];
  });
}

// D24：git 工作樹用 git ls-files，否則走訪目錄（略過 node_modules、.git）
export function listFiles(root) {
  if (gitTopLevel(root)) {
    const out = execFileSync('git', ['-C', root, '-c', 'core.quotepath=off', 'ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 << 20 });
    return out.split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(root, f)));
  }
  return walk(root);
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

// ---------- 掃描 ----------

export function scanText(text, file, ctx, prepared) {
  const skipRules = new Set(skippedRulesFor(file));
  const findings = [];
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    let ex = null;
    for (const { rule, state } of prepared) {
      if (skipRules.has(rule.name)) continue;
      for (const hit of rule.line(line, state, ctx)) {
        if (rule.exemptable && hit.target) {
          ex ??= parseExemptions(line);
          if (ex.has(String(hit.target).toLowerCase())) continue;
        }
        findings.push({ file, line: i + 1, rule: rule.name, kind: hit.kind, message: hit.message, ...(hit.target && rule.name !== 'identity' ? { target: hit.target } : {}) });
      }
    }
  });
  return findings;
}

export function prepareRules(ctx, rules = RULES) {
  const prepared = [];
  for (const rule of rules) {
    const state = rule.prepare(ctx);
    if (state && 'skip' in state) { if (state.skip) ctx.notes.push(state.skip); continue; }
    prepared.push({ rule, state });
  }
  return prepared;
}

export function scan(opts = {}) {
  const root = path.resolve(opts.root || process.cwd());
  const ctx = loadContext({ ...opts, root });
  const prepared = prepareRules(ctx, opts.rules);
  let files = opts.files ? opts.files.map(toPosix) : listFiles(root);
  if (ctx.profile === 'repo') files = files.filter((f) => !isRepoProfileSkipped(f));
  const findings = [];
  let filesScanned = 0;
  for (const f of files) {
    const buf = fs.readFileSync(path.join(root, f));
    if (isBinary(buf)) continue;
    filesScanned++;
    findings.push(...scanText(buf.toString('utf8'), f, ctx, prepared));
  }
  return { profile: ctx.profile, findings, notes: ctx.notes, filesScanned };
}

export const formatFinding = (f) => `${f.file}:${f.line} [${f.rule}] ${f.message}${f.target ? `：${f.target}` : ''}`;

// ---------- CLI ----------

function cli(argv) {
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root') opt.root = argv[++i];
    else if (a === '--profile') opt.profile = argv[++i];
    else if (a === '--private-words') opt.privateWordsFile = argv[++i];
    else { process.stderr.write(`未知參數：${a}\n`); return 2; }
  }
  const r = scan(opt);
  for (const n of r.notes) process.stdout.write(`注意：${n}\n`);
  for (const f of r.findings) process.stdout.write(formatFinding(f) + '\n');
  process.stdout.write(`profile=${r.profile} 掃描 ${r.filesScanned} 檔，命中 ${r.findings.length} 筆\n`);
  return r.findings.length ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) process.exitCode = cli(process.argv.slice(2));
