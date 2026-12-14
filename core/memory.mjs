// core/memory.mjs —— 场景记忆内核（零依赖，纯文件）
// 所有读写都收在这里：插件和网页 UI 共用同一套规则，谁都不能绕过闸门。
import fs from 'node:fs'
import path from 'node:path'

// 阈值读环境变量：写错了（abc / 负数 / 0 / 天文数字）不能静默把闸门变成 NaN，
// 否则 size > NaN 永远为 false，等于把硬闸整体拆掉。非法值一律回退默认并告警。
const kbEnv = (k, def) => {
  const raw = process.env[k]
  if (raw === undefined || raw === '') return def * 1024
  const t = String(raw).trim()
  // 只认十进制：0x10 / 1e9 这类写法用户多半是笔误（0x10 其实是 16），不该悄悄生效
  if (!/^\d+(\.\d+)?$/.test(t)) {
    console.warn(`[scene-memory] 环境变量 ${k}="${raw}" 不是十进制数字，已回退默认 ${def} KB`)
    return def * 1024
  }
  const n = Number(t)
  if (!Number.isFinite(n) || n <= 0 || n > 65536) {
    console.warn(`[scene-memory] 环境变量 ${k}="${raw}" 超出合理范围，已回退默认 ${def} KB`)
    return def * 1024
  }
  return n * 1024
}
export const LIMITS = {
  handoff: kbEnv('SCENE_MEMORY_HANDOFF_KB', 6),        // 当前交接：硬闸（每轮注入，必须短）
  private: kbEnv('SCENE_MEMORY_PRIVATE_KB', 24),       // 私有记忆：建议线（中文 1 字 3 字节，按中文上浮）
  privateHard: kbEnv('SCENE_MEMORY_PRIVATE_HARD_KB', 40), // 私有记忆：硬闸
  project: kbEnv('SCENE_MEMORY_PROJECT_KB', 6),           // 项目记忆：建议 6 KB
  projectHard: kbEnv('SCENE_MEMORY_PROJECT_HARD_KB', 8),  // 项目记忆：硬闸 8 KB
}

export function root() {
  // 默认落在用户目录下的固定位置，插件、CLI、面板三者指向同一份记忆
  const home = process.env.USERPROFILE || process.env.HOME
  const fallback = home ? path.join(home, '.dsh-scene-memory', 'Memory') : path.join(process.cwd(), 'Memory')
  return path.resolve(process.env.SCENE_MEMORY_ROOT || fallback)
}

// 真实路径校验：路径字符串在根内还不够，根内可能有人摆了一个链接（junction/符号链接）指向外面
function assertRealInside(base, full) {
  let cur = full
  const tail = []
  // 从目标往上找到第一个已存在的祖先（目标文件可能还不存在）
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur)
    if (parent === cur) break
    tail.unshift(path.basename(cur))
    cur = parent
  }
  let realBase, realCur
  try {
    realBase = fs.realpathSync.native ? fs.realpathSync.native(base) : fs.realpathSync(base)
    realCur = fs.existsSync(cur) ? (fs.realpathSync.native ? fs.realpathSync.native(cur) : fs.realpathSync(cur)) : cur
  } catch {
    return // 解析不了就不额外阻拦，交给外层 IO 报错
  }
  const finalReal = path.resolve(realCur, ...tail)
  const relReal = path.relative(realBase, finalReal)
  if (relReal && (relReal.startsWith('..') || path.isAbsolute(relReal))) {
    throw new Error('越界路径（链接指向根外）: ' + finalReal)
  }
}

const safeJoin = (...p) => {
  // 用 relative 判断，不能只用 startsWith：根叫 Memory 时，兄弟目录 Memory_备份 也会被前缀命中
  const base = path.resolve(root())
  const full = path.resolve(base, ...p)
  const rel = path.relative(base, full)
  if (rel && (rel.startsWith('..') || path.isAbsolute(rel))) throw new Error('越界路径: ' + full)
  // Windows 上 ':' 只能出现在盘符或 NTFS 数据流里，都是绕开常规读写的手段
  if (process.platform === 'win32' && rel.includes(':')) throw new Error('不支持的路径字符（NTFS 数据流）: ' + rel)
  assertRealInside(base, full)
  return full
}

export function ensureRoot() {
  for (const d of ['场景', '_共享', '_归档']) fs.mkdirSync(safeJoin(d), { recursive: true })
  try { fs.mkdirSync(backupRoot(), { recursive: true }) } catch {}
  const constFile = safeJoin('_共享', '宪法.md')
  if (!fs.existsSync(constFile)) fs.writeFileSync(constFile, TEMPLATES.constitution, 'utf8')
  const board = safeJoin('_共享', '任务看板.md')
  if (!fs.existsSync(board)) fs.writeFileSync(board, TEMPLATES.board, 'utf8')
  return root()
}

export function listScenes() {
  ensureRoot()
  const dir = safeJoin('场景')
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => {
      const f = (n) => {
        try { return fs.statSync(path.join(dir, e.name, n)).size } catch { return 0 }
      }
      return {
        name: e.name,
        handoff: f('当前交接.md'),
        private: f('场景私有记忆.md'),
        summaries: countDir(path.join(dir, e.name, '摘要')),
      }
    })
}

function countDir(p) {
  try { return fs.readdirSync(p).filter(x => x.endsWith('.md')).length } catch { return 0 }
}

export function createScene(name) {
  if (!name || /[\\/:*?"<>|]/.test(name)) throw new Error('场景名不能为空且不能含 \\ / : * ? " < > |')
  const dir = safeJoin('场景', name)
  fs.mkdirSync(path.join(dir, '摘要'), { recursive: true })
  fs.mkdirSync(path.join(dir, '归档'), { recursive: true })
  const files = {
    '身份卡.md': TEMPLATES.card(name),
    '场景私有记忆.md': TEMPLATES.private(name),
    '当前交接.md': TEMPLATES.handoff(name),
    '派单.md': TEMPLATES.dispatch(name),
  }
  for (const [n, c] of Object.entries(files)) {
    const p = path.join(dir, n)
    if (!fs.existsSync(p)) fs.writeFileSync(p, c, 'utf8')
  }
  return dir
}

export function read(rel) {
  const p = safeJoin(rel)
  if (!fs.existsSync(p)) return ''
  return fs.readFileSync(p, 'utf8')
}

// 闸门判断用的"规范化键"：Windows 上文件名大小写不敏感，尾随的点和空格会被系统吃掉，
// 所以「当前交接.MD」「当前交接.md.」写进去的其实是同一个文件。
// 只按字符串 endsWith 判断，这几类写法就能把 6 KB 硬闸整个绕过。
function gateKey(rel) {
  return rel.split(/[\\/]+/)
    .map(s => s.replace(/[. ]+$/, ''))
    .join('/')
    .toLowerCase()
}

// ———————— 标准文件清单 ————————
// 只有这几个名字有明确语义：会被每轮注入、被体检、被面板读。
// 模型随手起个名字（比如把「当前交接.md」写成「交接.md」）也会落盘，
// 但那份文件谁都不会读，等于多一个孤儿。所以非标准名统一归到 其他/。
const SCENE_STD = ['身份卡.md', '场景私有记忆.md', '当前交接.md', '派单.md']
const SCENE_SUB = ['摘要', '项目记忆', '归档', '其他']
const MAX_ANY = 200 * 1024

// 把写入目标归一到标准位置，返回 { rel, notice }
export function normalizeTarget(rel) {
  const raw0 = String(rel ?? '').split(/[\\/]+/).filter(s => s && s !== '.')
  // 只要有一段是 ..，直接拒：不能靠"重定向到 其他/"把穿越路径洗白
  if (raw0.some(p => p === '..') || gateKey(raw0.join('/')).split('/').includes('..')) {
    throw new Error('路径里不能有 ..（会被当成跳出场景目录）')
  }
  const r = raw0.join('/')
  if (!r) return { rel: r, notice: '' }
  const seg = gateKey(r).split('/')
  const raw = r.split('/')

  if (seg[0] === '_审计' || seg[0] === '_归档' || seg[0] === '_共享') return { rel: r, notice: '' }

  if (seg[0] === '场景' && seg.length >= 3) {
    const scene = raw[1]
    if (seg.length === 3) {
      if (SCENE_STD.includes(seg[2])) return { rel: r, notice: '' }
      return {
        rel: `场景/${scene}/其他/${raw[2]}`,
        notice: `「${raw[2]}」不是标准文件名，已存到 场景/${scene}/其他/ —— 它不会被每轮注入。标准名只有：${SCENE_STD.join(' / ')}`,
      }
    }
    if (SCENE_SUB.includes(seg[2])) return { rel: r, notice: '' }
    return {
      rel: `场景/${scene}/其他/${raw.slice(2).join('/')}`,
      notice: `未知子目录「${raw[2]}」，已存到 场景/${scene}/其他/`,
    }
  }

  if (seg[0] === '场景') return { rel: r, notice: '' }
  return { rel: `其他/${r}`, notice: `「${r}」不在记忆清单里，已存到 其他/ —— 不会被注入。` }
}

// 写文件：按文件类型套闸门；超限直接抛错，把差额告诉调用方该删多少
export function write(rel, content) {
  const t = normalizeTarget(rel)
  const finalRel = t.rel || rel
  const p = safeJoin(finalRel)
  const size = Buffer.byteLength(String(content ?? ''), 'utf8')
  if (size > MAX_ANY) {
    throw new Error(`单文件上限 ${MAX_ANY / 1024} KB，这次写了 ${size} B`)
  }
  const key = gateKey(finalRel)
  if (key.endsWith('当前交接.md') && size > LIMITS.handoff) {
    throw new Error(`当前交接超限：${size} B > ${LIMITS.handoff} B，请删掉 ${size - LIMITS.handoff} B`)
  }
  if (key.endsWith('场景私有记忆.md') && size > LIMITS.privateHard) {
    throw new Error(`私有记忆超限：${size} B > ${LIMITS.privateHard} B，请删掉 ${size - LIMITS.privateHard} B`)
  }
  if (key.includes('项目记忆') && key.endsWith('.md') && size > LIMITS.projectHard) {
    throw new Error(`项目记忆超限：${size} B > ${LIMITS.projectHard} B，请删掉 ${size - LIMITS.projectHard} B`)
  }
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content, 'utf8')
  // 双轨：写完立刻镜像这一个文件
  // Windows 上 copyfile 会偶发 EPERM/EBUSY（杀软扫描、面板正在读、并发写同一文件时目标句柄未释放），
  // 并且这类锁可能持续几百毫秒。所以：指数退避重试 6 次（累计约 1.2 秒），
  // 仍失败就进 pendingMirror 队列，下一次任何写入开头先补镜像，保证最终一致而不是永久掉队。
  flushPending()
  const mirrored = mirrorOne(finalRel)
  const shown = finalRel.split(path.sep).join('/')
  audit({ file: shown, bytes: size, mirrored })
  return { size, file: shown, notice: t.notice, mirrored }
}

// 镜像失败待补队列（只在内存里，进程重启后由 backup 命令整份重建兜底）
const pendingMirror = new Set()

function mirrorOne(rel) {
  try {
    const b = backupRoot()
    const src = safeJoin(rel)
    if (!fs.existsSync(src)) return true
    const to = path.join(b, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    let lastErr = null
    for (let i = 0; i < 6; i++) {
      try { fs.copyFileSync(src, to); pendingMirror.delete(rel); return true }
      catch (e) { lastErr = e; sleepSync(20 * 2 ** i) }
    }
    pendingMirror.add(rel)
    console.warn('[scene-memory] 备份镜像失败（已退避重试 6 次，已加入待补队列）：' + (lastErr && lastErr.message))
    return false
  } catch (e) {
    pendingMirror.add(rel)
    console.warn('[scene-memory] 备份镜像失败（已加入待补队列）：' + e.message)
    return false
  }
}

function flushPending() {
  if (!pendingMirror.size) return
  for (const rel of [...pendingMirror]) mirrorOne(rel)
}

export function pendingMirrorCount() {
  return pendingMirror.size
}

function sleepSync(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {}
}

// ———————— 写盘审计：谁、什么时候、写了哪个文件、多大 ————————
const AUDIT_REL = path.join('_审计', '写入日志.jsonl')

function audit(entry) {
  try {
    const p = safeJoin(AUDIT_REL)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    const now = new Date()
    fs.appendFileSync(p, JSON.stringify({ ts: now.toLocaleString('zh-CN'), iso: now.toISOString(), ...entry }) + '\n', 'utf8')
    // 日志轮转：常驻久了会一直追加，超过 2 MB 只留最近 5000 行，别让审计把自己撑成负担
    const st = fs.statSync(p)
    if (st.size > 2 * 1024 * 1024) {
      const lines = fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean)
      fs.writeFileSync(p, lines.slice(-5000).join('\n') + '\n', 'utf8')
    }
  } catch {}
}

export function listAudit(n = 30) {
  const p = safeJoin(AUDIT_REL)
  let lines = []
  try { lines = fs.readFileSync(p, 'utf8').trim().split('\n').filter(Boolean) } catch { return [] }
  return lines.slice(-n).map(l => { try { return JSON.parse(l) } catch { return { raw: l } } }).reverse()
}

// ———————— 项目记忆：一个项目一份，按项目路由，不和场景记忆抢入口 ————————
export function projectDir(scene) { return path.join('场景', scene, '项目记忆') }

function readRouter() {
  try { return JSON.parse(read(path.join('_共享', '项目.json')) || '{}') } catch { return {} }
}

export function listProjects(scene) {
  const d = safeJoin(projectDir(scene))
  let files = []
  try { files = fs.readdirSync(d).filter(f => f.endsWith('.md')).sort() } catch { return [] }
  const r = readRouter()
  return files.map(f => {
    const id = f.replace(/\.md$/, '')
    let bytes = 0
    try { bytes = fs.statSync(path.join(d, f)).size } catch {}
    return { id, name: (r[id] && r[id].name) || id, status: (r[id] && r[id].status) || '', bytes, file: `场景/${scene}/项目记忆/${f}` }
  })
}

// 项目 id 统一清洗：插件、CLI、面板都走这一个函数，
// 否则 read/write 分支直接拼 id，`../../_共享/宪法` 就能写到别的目录去
export function safeProjectId(id) {
  const s = String(id ?? '').replace(/[\\/:*?"<>|\s]+/g, '_').replace(/^\.+$/, '_')
  if (!s || s === '.' || s === '..') throw new Error('项目 id 不能为空，也不能是 . 或 ..')
  return s
}

export function createProject(scene, id, name = '') {
  const safe = safeProjectId(id)
  const rel = path.join(projectDir(scene), safe + '.md')
  if (!read(rel)) write(rel, TEMPLATES.project(safe, name))
  const r = readRouter()
  r[safe] = { name: name || safe, owner: scene, memory: rel.split(path.sep).join('/'), status: '进行中', updated: new Date().toISOString().slice(0, 10) }
  write(path.join('_共享', '项目.json'), JSON.stringify(r, null, 2))
  return { id: safe, file: rel.split(path.sep).join('/') }
}

// ———————— 交接盖章：盖过之后被改动就能查出来 ————————
const SEAL_RE = /\n*<!--\s*盖章\s*([^|]*)\|\s*sha:([0-9a-f]{16})\s*-->\s*$/

const bodyHash = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex').slice(0, 16)

export function sealScene(scene) {
  const rel = path.join('场景', scene, '当前交接.md')
  const raw = read(rel)
  if (!raw.trim()) throw new Error('交接是空的，先写点东西再盖章')
  const body = raw.replace(SEAL_RE, '').replace(/\s+$/, '')
  const sha = bodyHash(body)
  write(rel, body + `\n\n<!-- 盖章 ${new Date().toLocaleString('zh-CN')} | sha:${sha} -->\n`)
  return { scene, sha, bytes: Buffer.byteLength(body + `\n\n<!-- 盖章 ${new Date().toLocaleString('zh-CN')} | sha:${sha} -->\n`, 'utf8') }
}

export function verifySeal(scene) {
  const raw = read(path.join('场景', scene, '当前交接.md'))
  const m = raw.match(SEAL_RE)
  if (!m) return { sealed: false }
  const body = raw.replace(SEAL_RE, '').replace(/\s+$/, '')
  return { sealed: true, at: m[1].trim(), sha: m[2], match: bodyHash(body) === m[2] }
}

// ———————— 记忆神经元：把记忆画成一张网络（只读，不改任何文件） ————————
export function graph() {
  ensureRoot()
  const nodes = [], edges = []
  const sizeOf = (rel) => { try { return fs.statSync(safeJoin(rel)).size } catch { return 0 } }
  const add = (n) => { nodes.push(n); return n.id }
  const link = (a, b) => { if (a && b) edges.push([a, b]) }

  add({ id: 'hub', label: 'DSH 记忆', type: 'hub', size: 0, path: '' })

  for (const f of ['宪法.md', '任务看板.md', '项目.json']) {
    const rel = path.join('_共享', f)
    const id = rel.split(path.sep).join('/')
    add({ id, label: f, type: 'shared', size: sizeOf(rel), path: id, open: '' })
    link('hub', id)
  }

  const kinds = [
    ['身份卡.md', 'card', '身份卡'],
    ['场景私有记忆.md', 'private', '私有记忆'],
    ['当前交接.md', 'handoff', '当前交接'],
    ['派单.md', 'dispatch', '派单'],
  ]

  for (const sc of listScenes()) {
    const sid = 'scene:' + sc.name
    add({ id: sid, label: sc.name, type: 'scene', size: sc.private, path: `场景/${sc.name}/场景私有记忆.md`, open: '场景私有记忆.md', over: sc.private > LIMITS.privateHard || sc.handoff > LIMITS.handoff })
    link('hub', sid)

    for (const [file, type, label] of kinds) {
      const rel = `场景/${sc.name}/${file}`
      const bytes = sizeOf(rel)
      if (!bytes && file !== '场景私有记忆.md') continue
      add({ id: rel, label, type, size: bytes, path: rel, open: file, scene: sc.name, over: (file === '当前交接.md' && bytes > LIMITS.handoff) })
      link(sid, rel)
    }

    let sums = []
    try { sums = fs.readdirSync(safeJoin('场景', sc.name, '摘要')).filter(f => f.endsWith('.md')).sort().reverse() } catch {}
    for (const f of sums.slice(0, 8)) {
      const rel = `场景/${sc.name}/摘要/${f}`
      add({ id: rel, label: f.replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '').replace(/\.md$/, ''), type: 'summary', size: sizeOf(rel), path: rel, open: `摘要/${f}`, scene: sc.name })
      link(sid, rel)
    }
    if (sums.length > 8) add({ id: `more:${sc.name}`, label: `还有 ${sums.length - 8} 份摘要`, type: 'more', size: 0, path: '', scene: sc.name })

    for (const p of listProjects(sc.name)) {
      add({ id: p.file, label: p.name, type: 'project', size: p.bytes, path: p.file, open: `项目记忆/${p.id}.md`, scene: sc.name, over: p.bytes > LIMITS.projectHard })
      link(sid, p.file)
    }
  }

  const linked = new Set(edges.flat())
  const stats = {
    scenes: nodes.filter(n => n.type === 'scene').length,
    priv: nodes.filter(n => ['private', 'card', 'handoff', 'dispatch'].includes(n.type)).length,
    shared: nodes.filter(n => n.type === 'shared').length,
    projects: nodes.filter(n => n.type === 'project').length,
    summaries: nodes.filter(n => n.type === 'summary').length,
    links: edges.length,
    isolated: nodes.filter(n => !linked.has(n.id) && n.type !== 'hub').length,
    over: nodes.filter(n => n.over).length,
  }
  return { nodes, edges, stats, root: root() }
}

export function listSummaries(scene) {
  const dir = safeJoin('场景', scene, '摘要')
  try {
    return fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort().reverse()
  } catch { return [] }
}

// 时间戳精确到毫秒：原来只到秒，一分钟内连存两条摘要，第二份会覆盖第一份
function stamp(d = new Date()) {
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`
}

// 同名文件已存在就加 -2 -3：毫秒也可能撞（同一个 tick 里连续调用）
function uniqueIn(dir, base, ext = '') {
  let name = base + ext
  let i = 2
  while (fs.existsSync(path.join(dir, name))) name = `${base}-${i++}${ext}`
  return name
}

// 会话总结：每说完一段就落一份，永不覆盖
export function addSummary(scene, text, title = '') {
  if (!String(text ?? '').trim()) throw new Error('摘要为空')
  const dir = safeJoin('场景', scene, '摘要')
  fs.mkdirSync(dir, { recursive: true })
  const base = `${stamp()}${title ? '-' + title.replace(/[\\/:*?"<>|\s]+/g, '_') : ''}`
  const name = uniqueIn(dir, base, '.md')
  const rel = path.join('场景', scene, '摘要', name)
  write(rel, String(text).trim() + '\n')
  return name
}

// ———————— 全自动轮次记录 ————————
// 由 DSH 的 agent/turn-stopping 事件驱动：每轮关闭前让模型把这一轮压成几条要点，
// 再追加到 场景/<场景>/摘要/自动-<日期>.md。一天一份、只追加、不覆盖。
// 同时把最后一条要点写进 摘要/最近.md（只留 5 条），给下一轮当"上次干了啥"。
// 不按份数清理（沿用既定规矩），单份接近 180 KB 时自动换 -2、-3。
const AUTO_MAX = 180 * 1024
const RECENT_MAX = 5

export function autoRecord(scene, { sessionId = '', turn = 0, user = '', assistant = '', tools = [], summary = '', time } = {}) {
  const u = String(user || '').trim()
  const a = String(assistant || '').trim()
  const tl = Array.isArray(tools) ? tools.filter(Boolean) : []
  const sumLines = String(summary || '')
    .split('\n')
    .map(s => s.replace(/^[-*·\s]+/, '').trim())
    .filter(s => s && s !== '无')
    .slice(0, 5)
  if (!sumLines.length && !u && !a && !tl.length) return null
  // SCENE_MEMORY_AUTO_RAW=0：模型压不出来时宁可不写，也不把原文灌进来
  if (!sumLines.length && process.env.SCENE_MEMORY_AUTO_RAW === '0') return null
  const dir = safeJoin('场景', scene, '摘要')
  fs.mkdirSync(dir, { recursive: true })
  const day = new Date(time || Date.now())
  const pad = (n) => String(n).padStart(2, '0')
  const d = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`
  const hh = `${pad(day.getHours())}:${pad(day.getMinutes())}:${pad(day.getSeconds())}`
  let rel = ''
  let cur = ''
  for (let i = 1; i <= 9; i++) {
    const name = `自动-${d}${i === 1 ? '' : '-' + i}.md`
    const r = path.join('场景', scene, '摘要', name)
    const body = read(r)
    if (Buffer.byteLength(body, 'utf8') < AUTO_MAX) { rel = r; cur = body; break }
  }
  if (!rel) return null
  const clip = (s, n) => {
    const t = s.replace(/\s*\n\s*/g, ' ').trim()
    return t.length > n ? t.slice(0, n) + '…' : t
  }
  // DSH 的 agent.id 形如 session-<uuid>，前缀去掉再截 8 位，否则每行都只剩 "session-"
  const tag = String(sessionId || '').replace(/^session-/, '').slice(0, 8)
  const block = [
    `\n## ${hh} · 第 ${turn} 轮${tag ? ' · ' + tag : ''}`,
    sumLines.length ? sumLines.map(s => '- ' + clip(s, 160)).join('\n') : '',
    !sumLines.length && u ? `- 用户：${clip(u, 200)}` : '',
    !sumLines.length && a ? `- 助手：${clip(a, 400)}（模型没总结出来，存的是原文）` : '',
    !sumLines.length && tl.length ? `- 工具：${tl.slice(0, 12).join('、')}` : '',
  ].filter(Boolean).join('\n') + '\n'
  const head = cur || [
    `# 自动轮次记录 · ${d}`,
    '',
    '> 每轮关闭时由插件自动追加：模型先把这一轮压成几条要点，再写进来。同一天写在同一份里，接近 180 KB 自动换下一份。',
    '',
  ].join('\n')
  const w = write(rel, head + block)
  if (sumLines.length) {
    try { pushRecent(scene, { time: time || Date.now(), turn, line: clip(sumLines[0], 90) }) } catch (e) { /* 最近清单失败不影响主记录 */ }
  }
  return { file: w.file, bytes: w.size, mirrored: w.mirrored, summarized: sumLines.length > 0 }
}

// 摘要/最近.md：只留最近 5 条，一行一条。下一轮注入用它回答"上次干了啥"
export function pushRecent(scene, { time, turn = 0, line = '' }) {
  const t = String(line || '').trim()
  if (!t) return null
  const rel = path.join('场景', scene, '摘要', '最近.md')
  const cur = read(rel)
  const d = new Date(time || Date.now())
  const pad = (n) => String(n).padStart(2, '0')
  const item = `- ${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}（第 ${turn} 轮）${t}`
  let items = cur.split('\n').filter(s => s.startsWith('- '))
  items.push(item)
  if (items.length > RECENT_MAX) items = items.slice(-RECENT_MAX)
  const head = `# 最近的总结\n\n> 每轮自动压成一行，只留最近 ${RECENT_MAX} 条，用来回答下一轮的"上次干了啥"。\n\n`
  const w = write(rel, head + items.join('\n') + '\n')
  return { file: w.file, items: items.length }
}

export function readRecent(scene, maxChars = 700) {
  const t = read(path.join('场景', scene, '摘要', '最近.md'))
  if (!t) return ''
  const items = t.split('\n').filter(s => s.startsWith('- '))
  const out = []
  let used = 0
  for (let i = items.length - 1; i >= 0; i--) {
    const s = items[i]
    if (used + s.length > maxChars && out.length) break
    out.unshift(s)
    used += s.length + 1
  }
  return out.join('\n')
}

// 换会话：旧交接原样进归档，再开一份新的
export function handoff(scene) {
  const cur = read(path.join('场景', scene, '当前交接.md'))
  const arch = path.join('场景', scene, '归档', `交接-${stamp()}.md`)
  if (cur) write(arch, cur)
  write(path.join('场景', scene, '当前交接.md'), TEMPLATES.handoff(scene))
  try { sealScene(scene) } catch {}
  let snap = null
  try { snap = backupNow('交接').snapshot } catch {}
  return { archived: arch, snapshot: snap }
}

// 体检：谁超线、谁缺文件
export function check() {
  ensureRoot()
  const out = []
  for (const s of listScenes()) {
    if (s.handoff > LIMITS.handoff) out.push({ scene: s.name, level: 'err', msg: `当前交接 ${s.handoff} B 超硬闸 ${LIMITS.handoff / 1024} KB` })
    if (s.private > LIMITS.privateHard) out.push({ scene: s.name, level: 'err', msg: `私有记忆 ${s.private} B 超硬闸 ${LIMITS.privateHard / 1024} KB` })
    else if (s.private > LIMITS.private) out.push({ scene: s.name, level: 'warn', msg: `私有记忆 ${s.private} B 超建议值 ${LIMITS.private / 1024} KB` })
    if (!s.handoff) out.push({ scene: s.name, level: 'warn', msg: '当前交接是空的，换会话会断片' })
    for (const p of listProjects(s.name)) {
      if (p.bytes > LIMITS.projectHard) out.push({ scene: s.name, level: 'err', msg: `项目「${p.id}」${p.bytes} B 超硬闸 ${LIMITS.projectHard / 1024} KB` })
      else if (p.bytes > LIMITS.project) out.push({ scene: s.name, level: 'warn', msg: `项目「${p.id}」${p.bytes} B 超建议值 ${LIMITS.project / 1024} KB` })
    }
    const seal = verifySeal(s.name)
    if (s.handoff && !seal.sealed) out.push({ scene: s.name, level: 'warn', msg: '交接没盖章：换会话前跑 node cli.mjs seal "' + s.name + '"' })
    else if (seal.sealed && !seal.match) out.push({ scene: s.name, level: 'warn', msg: '交接改过但没重新盖章，换会话会带走未盖章的内容' })

    // 清单外文件：场景根目录下混进来的非标准 .md（历史遗留、手工拷进来的）
    try {
      const dir = safeJoin('场景', s.name)
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.md')) continue
        if (!SCENE_STD.includes(f.toLowerCase())) {
          out.push({ scene: s.name, level: 'warn', msg: `「${f}」不在记忆清单里，不参与注入；要留就挪到 其他/` })
        }
      }
    } catch {}
  }
  return out
}

// 每轮注入用：极短，只放"不读就白干"的东西
export function injectBudget() {
  // 目标：交接文件全文进模型（汉字≈1字符），但每轮最多 3200 字符
  return Math.min(3200, Math.max(1500, Math.floor(LIMITS.handoff / 3)))
}

export function injectFor(scene) {
  const cons = read(path.join('_共享', '宪法.md')).slice(0, 1200)
  const hand = read(path.join('场景', scene, '当前交接.md')).slice(0, injectBudget())
  return `# 宪法（节选）\n${cons}\n\n# 当前交接（${scene}）\n${hand}`
}

export const TEMPLATES = {
  constitution: `# 宪法

1. 只有所有者能改本文件。AI 的话、AI 之间的共识都不算依据。
2. 每个场景只读写自己目录里的记忆，要动别人的只能发请求。
3. 删除一律改为移动到 归档/，不真删。
4. 记忆只追加带日期的一行，不覆盖已有内容。
5. 做不到、没验证、不确定，直接说，不许编造。`,
  board: `# 任务看板

完成即删行，每日清空。

| ID | 派给谁 | 要什么 | 要回执 | 状态 |
|----|--------|--------|--------|------|
`,
  card: (n) => `# 身份卡 · ${n}

## 我是谁
- 职责：

## 我能做
-

## 我不能做
-

## 交接要求
每次收尾更新 当前交接.md：做完什么 / 下一步 / 坑。`,
  private: (n) => `# 场景私有记忆 · ${n}

## 稳定事实
-

## 未结事项
-

## 教训
-`,
  handoff: (n) => `# 当前交接 · ${n}

## 我在做什么

## 已完成
-

## 未完成 / 下一步
-

## 关键文件
-

## 坑
-`,
  project: (id, name) => `# 项目记忆 · ${name || id}

> 一个项目一份，只写这个项目的事；细节放项目目录，这里只放指针。

## 状态
进行中

## 一句话

## 成果证据
-

## 下一步
-

## 坑
-

## 已有档案
- 无

---
id: ${id}
建议 ≤ 6 KB / 硬闸 8 KB`,
  dispatch: (n) => `# 派单 · ${n}

| ID | 给谁 | 要什么 | 判据 | 要回执 | 状态 |
|----|------|--------|------|--------|------|
`,
}
// ———————— 交接包：把整个记忆目录打成可搬走的一份 ————————
import crypto from 'node:crypto'

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16)

// 不跟随链接：根里摆一个 junction 指向外面时，copyFileSync 会顺着链接把外部文件读进来
// （以前是直接 EPERM 整包失败，更糟）。这里跳过并记录，打包照常完成。
function walk(dir, base = dir, out = [], skipped = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name)
    if (e.isSymbolicLink()) { skipped.push(path.relative(base, full).split(path.sep).join('/')); continue }
    if (e.isDirectory()) walk(full, base, out, skipped)
    else out.push(path.relative(base, full))
  }
  return { files: out, skipped }
}

// 导出：整包复制 + manifest（带每个文件的哈希，方便对方验完整性）
export function pack(destDir) {
  ensureRoot()
  const src = root()
  const folder = path.join(path.resolve(destDir), uniqueIn(path.resolve(destDir), `Memory-${stamp()}`))
  fs.mkdirSync(folder, { recursive: true })
  const { files, skipped } = walk(src)
  for (const rel of files) {
    const to = path.join(folder, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(path.join(src, rel), to)
  }
  const manifest = {
    format: 'scene-memory/1',
    packedAt: new Date().toISOString(),
    scenes: listScenes().map(s => s.name),
    skippedLinks: skipped,
    files: files.map(rel => {
      const b = fs.readFileSync(path.join(folder, rel))
      return { path: rel.split(path.sep).join('/'), size: b.length, sha256: sha(b) }
    }),
  }
  fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return { folder, files: manifest.files.length, scenes: manifest.scenes, skippedLinks: skipped }
}

// 导入前的验收：哈希对不上就说哪个文件，不静默吞
export function verify(packDir) {
  const mf = path.join(packDir, 'manifest.json')
  if (!fs.existsSync(mf)) throw new Error('这个目录里没有 manifest.json，不是交接包')
  let manifest
  try { manifest = JSON.parse(fs.readFileSync(mf, 'utf8')) } catch (e) {
    throw new Error('manifest.json 损坏，不是合法 JSON：' + e.message)
  }
  if (!manifest || !Array.isArray(manifest.files)) throw new Error('manifest.json 结构不对：缺少 files 数组')
  const bad = []
  for (const f of manifest.files) {
    const p = path.join(packDir, f.path)
    if (!fs.existsSync(p)) { bad.push({ path: f.path, why: '缺失' }); continue }
    const b = fs.readFileSync(p)
    if (b.length !== f.size) bad.push({ path: f.path, why: `大小变了 ${f.size}→${b.length}` })
    else if (sha(b) !== f.sha256) bad.push({ path: f.path, why: '哈希不符（被改过）' })
  }
  return { ok: bad.length === 0, packedAt: manifest.packedAt, scenes: manifest.scenes, checked: manifest.files.length, bad }
}

// 导入到当前根：整包覆盖前先备份到 _归档/import-时间/
export function unpack(packDir) {
  const v = verify(packDir)
  if (!v.ok) throw new Error('交接包校验没过：' + JSON.stringify(v.bad.slice(0, 3)))
  const src = path.join(packDir, '场景')
  const dst = safeJoin('场景')
  if (fs.existsSync(dst) && fs.readdirSync(dst).length) {
    const bak = safeJoin('_归档', `import-${stamp()}`)
    fs.cpSync(dst, bak, { recursive: true })
  }
  if (fs.existsSync(src)) fs.cpSync(src, dst, { recursive: true })
  return { imported: v.scenes, checked: v.checked }
}

// ———————— 双轨：当前目录 + 备份目录（一条坏了，另一条能续） ————————
export function backupRoot() {
  return path.resolve(process.env.SCENE_MEMORY_BACKUP || path.join(path.dirname(root()), 'Memory_备份'))
}

const relFiles = (base) => {
  const out = []
  const walk2 = (d) => {
    let ents = []
    try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const full = path.join(d, e.name)
      // 不跟随链接：根内若有 junction/符号链接指到外面，备份不能把外部内容吸进来
      if (e.isSymbolicLink()) continue
      if (e.isDirectory()) { if (e.name !== '快照' && e.name !== '_审计') walk2(full) }
      else out.push(path.relative(base, full))
    }
  }
  walk2(base)
  return out
}

export function mirror() {
  ensureRoot()
  const src = root(), dst = backupRoot()
  fs.mkdirSync(dst, { recursive: true })
  const files = relFiles(src)
  let copied = 0
  for (const rel of files) {
    const to = path.join(dst, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(path.join(src, rel), to)
    copied++
  }
  // 当前已删的，备份里也清掉（快照不动）
  for (const rel of relFiles(dst)) {
    if (rel.endsWith('备份日志.md')) continue
    if (!files.includes(rel)) { try { fs.unlinkSync(path.join(dst, rel)) } catch {} }
  }
  // 快照不再按份数清，改成按体积（见 pruneBySize）
  return { dst, copied, files: files.length }
}

export function backupNow(label = '手动') {
  const r = mirror()
  const snapDir = path.join(r.dst, '快照')
  fs.mkdirSync(snapDir, { recursive: true })
  const snap = path.join(snapDir, uniqueIn(snapDir, `${stamp()}-${label}`))
  fs.mkdirSync(snap, { recursive: true })
  for (const rel of relFiles(r.dst)) {
    const to = path.join(snap, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(path.join(r.dst, rel), to)
  }
  return { snapshot: snap, files: r.files }
}

export function diff() {
  const a = root(), b = backupRoot()
  const skip = (rel) => rel.endsWith('备份日志.md')
  const fa = relFiles(a).filter(r => !skip(r)), fb = relFiles(b).filter(r => !skip(r))
  const out = []
  for (const rel of fa) {
    const p = path.join(b, rel)
    if (!fs.existsSync(p)) { out.push({ path: rel, why: '备份里没有' }); continue }
    if (!fs.readFileSync(path.join(a, rel)).equals(fs.readFileSync(p))) out.push({ path: rel, why: '内容不同' })
  }
  for (const rel of fb) if (!fa.includes(rel)) out.push({ path: rel, why: '当前已没有（备份多出来）' })
  return { same: out.length === 0, diff: out, current: fa.length, backup: fb.length }
}

export function restore() {
  const bk = backupRoot()
  if (!fs.existsSync(bk)) throw new Error('还没有备份目录：' + bk)
  const d = diff()
  if (d.same) return { restored: 0, note: '两边一致，无需恢复' }
  // 先把当前这份坏掉的留档，再覆盖
  const bad = path.join(bk, '快照', `${stamp()}-恢复前-当前版`)
  fs.mkdirSync(bad, { recursive: true })
  for (const rel of relFiles(root())) {
    const to = path.join(bad, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(path.join(root(), rel), to)
  }
  let n = 0
  for (const rel of relFiles(bk)) {
    const to = path.join(root(), rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(path.join(bk, rel), to)
    n++
  }
  return { restored: n, badCopy: bad }
}

// ———————— 脱敏 ————————
export const SANITIZE_RULES = [
  { name: 'Windows 路径', re: /[A-Za-z]:\\[^\s"'，。、；：）)】」\n]{2,}/g, rep: '<本机路径>' },
  { name: 'Unix 路径', re: /\/(?:home|Users|mnt|root)\/[^\s"'，。、；：）)】」\n]{2,}/g, rep: '<本机路径>' },
  { name: '邮箱', re: /[\w.+-]+@[\w-]+\.[\w.]{2,}/g, rep: '<邮箱>' },
  { name: '手机号', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g, rep: '<手机号>' },
  { name: 'IPv4', re: /(?<!\d)(?:\d{1,3}\.){3}\d{1,3}(?!\d)/g, rep: '<IP>' },
  { name: 'QQ号', re: /(?:QQ|qq|Qq)\s*[:：]?\s*[1-9]\d{4,10}/g, rep: '<QQ>' },
  { name: '微信号', re: /(?:微信|WeChat|wechat|WX|wx)\s*[:：]?\s*[A-Za-z][-_A-Za-z0-9]{4,19}/g, rep: '<微信号>' },
  { name: '域名', re: /\b(?:[a-z0-9-]+\.)+(?:com|cn|net|xyz|me|org|top|io)\b/gi, rep: '<域名>' },
]

export function sanitizeText(text, names = []) {
  const hits = {}
  let out = text
  for (const r of SANITIZE_RULES) {
    const m = out.match(r.re)
    if (m) { hits[r.name] = (hits[r.name] || 0) + m.length; out = out.replace(r.re, r.rep) }
  }
  for (const n of names.filter(Boolean)) {
    const re = new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')
    const m = out.match(re)
    if (m) { hits['人名: ' + n] = (hits['人名: ' + n] || 0) + m.length; out = out.replace(re, '<人名>') }
  }
  return { text: out, hits }
}

// 预演：只报数，不落盘
export function sanitizePreview(names = []) {
  const report = []
  let total = 0
  for (const rel of relFiles(root())) {
    if (!rel.endsWith('.md')) continue
    const { hits } = sanitizeText(read(rel), names)
    const n = Object.values(hits).reduce((a, b) => a + b, 0)
    if (n) { report.push({ file: rel.split(path.sep).join('/'), hits }); total += n }
  }
  return { total, files: report.length, report }
}

// 落地：导出一份洗干净的记忆
export function packSanitized(destDir, names = []) {
  const src = root()
  const folder = path.join(path.resolve(destDir), `Memory-脱敏-${stamp()}`)
  const report = []
  let total = 0
  for (const rel of relFiles(src)) {
    const to = path.join(folder, rel)
    fs.mkdirSync(path.dirname(to), { recursive: true })
    if (rel.endsWith('.md')) {
      const { text, hits } = sanitizeText(read(rel), names)
      const n = Object.values(hits).reduce((a, b) => a + b, 0)
      if (n) { report.push({ file: rel.split(path.sep).join('/'), hits }); total += n }
      fs.writeFileSync(to, text, 'utf8')
    } else fs.copyFileSync(path.join(src, rel), to)
  }
  const lines = ['# 脱敏报告', '', `导出时间：${new Date().toISOString()}`, `替换总数：${total}`, '', '| 文件 | 替换 | 明细 |', '|---|---|---|',
    ...report.map(r => `| ${r.file} | ${Object.values(r.hits).reduce((a, b) => a + b, 0)} | ${Object.entries(r.hits).map(([k, v]) => k + '×' + v).join('，')} |`)]
  fs.writeFileSync(path.join(folder, '脱敏报告.md'), lines.join('\n'), 'utf8')
  return { folder, total, files: report.length, report }
}


// 体检 + 能不能续上：一眼看两边状态
export function health() {
  ensureRoot()
  const bk = backupRoot()
  // 目录存在不等于有备份：ensureRoot 会顺手把目录建出来，
  // 只看 existsSync 的话 backupExists 永远是 true，界面会误报「备份正常」
  const hasBackupDir = fs.existsSync(bk)
  const backupFileCount = hasBackupDir ? relFiles(bk).length : 0
  const hasBackup = hasBackupDir && backupFileCount > 0
  const d = hasBackup ? diff() : {
    same: false,
    diff: [{ path: '-', why: hasBackupDir ? '备份目录是空的' : '备份目录不存在' }],
    current: relFiles(root()).length,
    backup: 0,
  }
  const missing = []
  for (const sc of listScenes()) {
    for (const f of ['当前交接.md', '场景私有记忆.md', '身份卡.md']) {
      const rel = path.join('场景', sc.name, f)
      const cur = fs.existsSync(path.join(root(), rel))
      const bak = fs.existsSync(path.join(bk, rel))
      if (!cur && bak) missing.push({ scene: sc.name, file: f, canResume: true })
      if (cur && !bak) missing.push({ scene: sc.name, file: f, canResume: false, note: '备份里没有这份' })
    }
  }
  return {
    current: root(),
    backup: bk,
    backupExists: hasBackup,
    same: d.same,
    diffs: d.diff,
    files: { current: d.current, backup: d.backup },
    backupSizeMB: +(dirSize(bk) / 1024 ** 2).toFixed(1),
    maxGB: maxGB(),
    canResume: hasBackup && (!d.same || missing.some(m => m.canResume)),
    snapshots: (() => {
      const dir = path.join(bk, '快照')
      let list = []
      try { list = fs.readdirSync(dir).filter(x => !x.endsWith('.md')).sort() } catch {}
      const snapBytes = dirSize(dir)
      const allBytes = dirSize(bk)
      return {
        count: list.length,
        size: +(snapBytes / 1024 ** 2).toFixed(1) + ' MB',
        backupSize: +(allBytes / 1024 ** 3).toFixed(2) + ' GB',
        sizeBytes: snapBytes,
        limitGB: maxGB(),
        over: allBytes > maxGB() * 1024 ** 3,
        oldest: list[0] || null,
      }
    })(),
    missing,
  }
}

// ———————— 自动备份：只在"有变化"时才打快照，省盘 ————————
export function autoTick(label = '自动') {
  ensureRoot()
  const d = diff()
  if (d.same) return { changed: false, note: '没有变化，跳过' }
  const r = backupNow(label)
  pruneBySize(maxGB())
  // 记一行日志，方便回头查"到底什么时候备的"
  try {
    const log = path.join(backupRoot(), '备份日志.md')  // 日志放备份侧，避免自己触发自己
    const old = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '# 备份日志\n\n| 时间 | 变化文件 | 快照 |\n|---|---|---|\n'
    fs.writeFileSync(log, old + `| ${new Date().toLocaleString('zh-CN')} | ${d.diff.length} | ${path.basename(r.snapshot)} |\n`, 'utf8')
  } catch {}
  return { changed: true, diffs: d.diff.length, snapshot: r.snapshot, files: r.files }
}

// ———————— 保留策略：按体积，不按份数 ————————
export function maxGB() {
  return Number(process.env.SCENE_MEMORY_MAX_GB || 5)
}

export function dirSize(dir) {
  let total = 0
  const walk3 = (d) => {
    let ents = []
    try { ents = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of ents) {
      const full = path.join(d, e.name)
      if (e.isDirectory()) walk3(full)
      else { try { total += fs.statSync(full).size } catch {} }
    }
  }
  walk3(dir)
  return total
}

// 超过上限才删，从最老的快照开始，删到低于上限为止
export function pruneBySize(limitGB = maxGB()) {
  const snapDir = path.join(backupRoot(), '快照')
  const limit = limitGB * 1024 ** 3
  let all = []
  try { all = fs.readdirSync(snapDir).sort() } catch { return { removed: 0, sizeGB: 0, limitGB } }
  let size = dirSize(backupRoot())
  let removed = 0
  while (size > limit && all.length) {
    const victim = all.shift()
    const p = path.join(snapDir, victim)
    let sz = 0
    try { sz = dirSize(p) } catch {}
    fs.rmSync(p, { recursive: true, force: true })
    size -= sz
    removed++
  }
  return { removed, sizeGB: +(size / 1024 ** 3).toFixed(3), limitGB, snapshots: all.length }
}
