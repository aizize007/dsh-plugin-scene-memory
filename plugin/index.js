// plugin/index.js —— DSH / Cordis 适配层（v1.7）
// 严格按 DSH 0.2.2 的扩展点写：
//   1) export const inject —— 不声明就拿不到 ctx.tools / ctx.systemPrompt（Cordis 会直接抛错）
//   2) ctx.tools.register({ name, description, parameters: JSON Schema, output: { schema, render }, execute })
//   3) ctx.systemPrompt.section({ name, order, text }) —— 把记忆塞进系统提示
// core/ 一行不用改，全部规则仍在 core/memory.mjs 里。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as M from '../core/memory.mjs'

const __dir = path.dirname(fileURLToPath(import.meta.url))

// 记忆放在用户目录下的固定位置：重装插件、升级版本都不会把记忆弄丢
if (!process.env.SCENE_MEMORY_ROOT) {
  const home = process.env.USERPROFILE || process.env.HOME || process.cwd()
  process.env.SCENE_MEMORY_ROOT = path.join(home, '.dsh-scene-memory', 'Memory')
}

export const name = 'scene-memory'
// llm 是"每轮总结"用的：Cordis 不声明注入就访问 ctx.llm 会直接抛
// cannot get property "llm" without inject。DSH 任何能跑模型的 profile 都有这个服务。
export const inject = ['tools', 'systemPrompt', 'llm']

const log = (...a) => console.log('[scene-memory]', ...a)
const warn = (...a) => console.warn('[scene-memory]', ...a)

// 排错探针：桌面版是 Electron，插件的 console 输出抓不到（只留 crash 日志），
// 所以设 SCENE_MEMORY_DEBUG=1 时把关键中间结果追加到插件根目录的 debug.log。
// 平时这个开关是关的，写文件的开销为零。
const dbg = (...a) => {
  if (process.env.SCENE_MEMORY_DEBUG !== '1') return
  try {
    const f = path.join(__dir, '..', 'debug.log')
    // 长时间开着排错也不能把磁盘写满：超过 2MB 就重来
    try { if (fs.statSync(f).size > 2 * 1024 * 1024) fs.truncateSync(f, 0) } catch { }
    const line = a.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')
    fs.appendFileSync(f, `${new Date().toISOString()} ${line}\n`)
  } catch { }
}

// 排错用探针：设 SCENE_MEMORY_DEBUG=1 才写 boot.log
if (process.env.SCENE_MEMORY_DEBUG === '1') {
  try {
    fs.appendFileSync(path.join(__dir, '..', 'boot.log'),
      `${new Date().toISOString()} imported cwd=${process.cwd()}\n`)
  } catch { }
}

const S = { str: { type: 'string' }, num: { type: 'number' }, bool: { type: 'boolean' } }
const obj = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}) })

// 同一个 ctx 只装配一次：热重载 / 重复 insert 时，防止系统提示被注入两遍
const appliedCtxs = new WeakSet()
const sectionedCtxs = new WeakSet()
let autoTimer = null
let panelSpawned = false

// 探测端口是不是已经有人在监听（判断面板是否已在跑）
function portInUse(port, host = '127.0.0.1', timeout = 500) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host })
    let settled = false
    const done = (v) => { if (settled) return; settled = true; try { sock.destroy() } catch { } resolve(v) }
    sock.setTimeout(timeout)
    sock.once('connect', () => done(true))
    sock.once('timeout', () => done(false))
    sock.once('error', () => done(false))
  })
}
const textOut = {
  schema: { type: 'string' },
  render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
}

function regTool(ctx, t) {
  try {
    const off = ctx.tools.register({
      name: t.name,
      description: t.description,
      parameters: t.parameters || obj({}),
      output: t.output || textOut,
      async execute(args = {}) {
        const r = await t.execute(args)
        return typeof r === 'string' ? r : JSON.stringify(r, null, 2)
      },
    })
    log('工具已注册：' + t.name)
    return off
  } catch (e) {
    warn('工具注册失败 ' + t.name + '：' + e.message)
    return () => {}
  }
}

// 场景名：优先用会话标题，拿不到就落到「代码开发」这个默认场景
function sceneOf(agent) {
  const s = agent?.session || agent?.ctx?.session || {}
  return s.title || s.name || process.env.SCENE_MEMORY_DEFAULT_SCENE || '代码开发'
}

function safeInject(scene) {
  try {
    const scenes = M.listScenes().map(x => x.name)
    const use = scenes.includes(scene) ? scene : (scenes[0] || scene)
    return M.injectFor(use)
  } catch (e) {
    warn('注入内容生成失败：' + e.message)
    return ''
  }
}

// 固定提示：小模型（3B/4B）看到"你装了 xx 插件"容易理解成"帮我安装插件"，
// 然后跑去调 plugin_manager 查列表。这段每轮都放在注入最前面，把"直接用工具"讲清楚。
const TOOL_HINT = [
  '【记忆工具已就绪，直接调用】',
  '每轮结束我会自动把这一轮总结并存档，你不需要主动调 memory_summary。',
  '我说"记住这条规矩"：调用 memory_write 写进 场景私有记忆.md。',
  '我说"接着上次/继续"：调用 memory_read（scene=场景）。',
  '写记忆时 file 只能是这四个名字：身份卡.md、场景私有记忆.md、当前交接.md、派单.md。摘要一律用 memory_summary，不要自己起文件名。',
  '这些工具已经装好了，不要去找插件、不要提议安装、不要查插件列表。',
].join('\n') + '\n\n'

// 把最近几轮总结塞进注入，回答"上次干了啥"。默认 700 字符，SCENE_MEMORY_RECENT_CHARS=0 可关
function recentInject(scene) {
  try {
    const max = Number(process.env.SCENE_MEMORY_RECENT_CHARS || 700)
    if (!max) return ''
    const r = M.readRecent(scene, max)
    if (!r) return ''
    return '【上次干了啥（插件自动总结，最新在最后）】\n' + r + '\n\n'
  } catch {
    return ''
  }
}

function setup(ctx) {
  M.ensureRoot()
  log('记忆根目录：' + M.root())

  regTool(ctx, {
    name: 'memory_read',
    description: '读取本场景的记忆文件（场景私有记忆.md / 当前交接.md / 身份卡.md / 派单.md）',
    parameters: obj({ scene: S.str, file: S.str }, ['scene']),
    execute: ({ scene, file }) => M.read(path.join('场景', scene, file || '场景私有记忆.md')),
  })

  regTool(ctx, {
    name: 'memory_write',
    description: '写入场景记忆。file 只能是这四个名字之一：身份卡.md / 场景私有记忆.md / 当前交接.md / 派单.md（不填默认 场景私有记忆.md）。填别的名字不会丢，但会被自动存到该场景的 其他/ 子目录，那份不参与每轮注入。自动套 6KB 交接 / 24KB 建议 / 40KB 硬闸，超限会报错并告诉你要删多少字节',
    parameters: obj({ scene: S.str, content: S.str, file: S.str }, ['scene', 'content']),
    execute: ({ scene, file, content }) => M.write(path.join('场景', scene, file || '场景私有记忆.md'), content),
  })

  regTool(ctx, {
    name: 'memory_summary',
    description: '把这一轮会话的摘要落成新文件，写进 场景/<场景>/摘要/，不覆盖旧的',
    parameters: obj({ scene: S.str, content: S.str, title: S.str }, ['scene', 'content']),
    execute: ({ scene, content, title }) => ({ file: M.addSummary(scene, content, title) }),
  })

  regTool(ctx, {
    name: 'memory_handoff',
    description: '换会话：把当前交接归档，再开一份空白交接',
    parameters: obj({ scene: S.str }, ['scene']),
    execute: ({ scene }) => M.handoff(scene),
  })

  regTool(ctx, {
    name: 'memory_check',
    description: '体检：哪些场景记忆超线、哪份交接是空的、哪份交接改过没盖章',
    parameters: obj({}),
    execute: () => M.check(),
  })

  regTool(ctx, {
    name: 'memory_dispatch',
    description: '往派单表追加一条：给谁、要什么、要不要回执',
    parameters: obj({ scene: S.str, to: S.str, what: S.str, receipt: S.bool }, ['scene', 'to', 'what']),
    execute: ({ scene, to, what, receipt }) => {
      const rel = path.join('场景', scene, '派单.md')
      const cur = M.read(rel)
      // 表格单元格里出现竖线会把整行撑坏，换行会额外插一行；统一转义成 \| 和空格
      const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ').trim()
      const line = `| T${Date.now().toString().slice(-4)} | ${cell(to)} | ${cell(what)} | ${receipt === false ? '否' : '是'} | 待接 |\n`
      M.write(rel, cur + line)
      return { ok: true, line: line.trim() }
    },
  })

  regTool(ctx, {
    name: 'memory_project',
    description: '项目记忆：一个项目一份文件（建议 ≤6 KB / 硬闸 8 KB）。action=list 列项目，new 新建，read/write 读写。',
    parameters: obj({
      scene: S.str,
      action: { type: 'string', enum: ['list', 'new', 'read', 'write'] },
      id: S.str, name: S.str, content: S.str,
    }, ['scene', 'action']),
    execute: ({ scene, action, id, name, content }) => {
      if (action === 'list') return M.listProjects(scene)
      if (action === 'new') return M.createProject(scene, id, name)
      // read/write 也必须走同一套 id 清洗：直接拼 id 的话
      // `../../../_共享/宪法` 会写到项目目录外面（仍在根内，safeJoin 拦不住）
      const safeId = M.safeProjectId(id)
      const rel = `场景/${scene}/项目记忆/${safeId}.md`
      if (action === 'read') return M.read(rel)
      if (action === 'write') return M.write(rel, content || '')
      throw new Error('未知 action：' + action)
    },
  })

  regTool(ctx, {
    name: 'memory_seal',
    description: '给当前交接盖章并校验。改完交接必须盖，否则 check 会警告。action=seal/verify',
    parameters: obj({ scene: S.str, action: { type: 'string', enum: ['seal', 'verify'] } }, ['scene']),
    execute: ({ scene, action }) => (action === 'verify' ? M.verifySeal(scene) : M.sealScene(scene)),
  })

  regTool(ctx, {
    name: 'memory_backup',
    description: '把整份记忆镜像到备份目录，并打一份带时间戳的快照',
    parameters: obj({ label: S.str }),
    execute: ({ label }) => M.backupNow(label || '插件'),
  })

  regTool(ctx, {
    name: 'memory_restore',
    description: '出状况了：用备份覆盖当前（当前这份先留档），让活能续上',
    parameters: obj({}),
    execute: () => M.restore(),
  })

  // 启动自愈：当前缺文件而备份里有 → 直接从备份补回来
  try {
    const h = M.health()
    const fix = (h.missing || []).filter(m => m.canResume)
    if (fix.length) {
      log('检测到缺失，正在从备份续上：' + fix.map(f => f.scene + '/' + f.file).join(', '))
      M.restore()
    }
    // 目录在但里面是空的，也要补一次镜像（不能只看目录存在）
    if (!h.backupExists || (h.files && h.files.backup === 0)) {
      M.mirror()
      log('已建立备份镜像：' + M.backupRoot())
    }
  } catch (e) { warn('自检失败：' + e.message) }

  // 定时自动备份（进程内单例：热重载多次 apply 也只留一个定时器，不累积）
  const autoMin = Number(process.env.SCENE_MEMORY_AUTO_MIN ?? 30)
  if (autoMin > 0 && !autoTimer) {
    autoTimer = setInterval(() => {
      try {
        const r = M.autoTick('定时')
        if (r && r.changed) log('自动备份 → ' + r.snapshot)
      } catch (e) { warn('自动备份失败：' + e.message) }
    }, autoMin * 60 * 1000)
    if (autoTimer.unref) autoTimer.unref()
    try { ctx.effect?.(() => { if (autoTimer) { clearInterval(autoTimer); autoTimer = null } }) } catch { }
    log(`自动备份：每 ${autoMin} 分钟（SCENE_MEMORY_AUTO_MIN 可改）`)
  }

  // 每轮注入：走官方 systemPrompt.section（同一 ctx 只挂一次，避免重复注入把预算翻倍）
  try {
    if (typeof ctx.systemPrompt?.section !== 'function') throw new Error('没有 systemPrompt.section')
    if (sectionedCtxs.has(ctx)) {
      log('系统提示注入已存在，跳过重复挂载')
    } else {
      ctx.systemPrompt.section({
        name: 'scene-memory:handoff',
        order: 140,
        text: ({ agent } = {}) => TOOL_HINT + recentInject(sceneOf(agent)) + safeInject(sceneOf(agent)),
      })
      sectionedCtxs.add(ctx)
      log('系统提示注入已挂上（systemPrompt.section）')
    }
  } catch (e) {
    warn('注入没挂上：' + e.message)
  }

  // 面板（可选，SCENE_MEMORY_UI=0 可关）
  // 进程内只尝试一次：热重载连续 apply 时，端口探测有几百毫秒窗口，
  // 不锁住会每次 apply 都 spawn 一个必然抢不到端口的僵尸进程。
  if (process.env.SCENE_MEMORY_UI !== '0') {
    if (panelSpawned) {
      log('面板已在本进程检查过，跳过')
    } else {
      panelSpawned = true
      const port = Number(process.env.SCENE_MEMORY_PORT ?? 7788)
      portInUse(port).then((busy) => {
        if (busy) {
          log(`面板已在运行：http://127.0.0.1:${port}（端口被占用，本次不重复启动）`)
          return
        }
        try {
          const p = spawn(process.execPath, [path.join(__dir, '..', 'server.mjs')], {
            detached: true, stdio: 'ignore', env: process.env, cwd: path.join(__dir, '..'),
          })
          p.on('error', (e) => warn('面板进程起不来：' + e.message))
          p.unref()
          // spawn 成功不等于服务起来了：1.2 秒后回探一次，别谎报
          setTimeout(() => {
            portInUse(port, '127.0.0.1', 800).then((up) => {
              if (up) log(`面板已起：http://127.0.0.1:${port}`)
              else warn(`面板进程拉起来了但 ${port} 没监听，可能被占用或启动失败，手动试：node server.mjs`)
            })
          }, 1200)
        } catch (e) {
          warn('面板没起来，可手动 node server.mjs：' + e.message)
        }
      }).catch((e) => warn('面板启动检查失败：' + e.message))
    }
  }

  installAutoTurn(ctx)

  log('装配完成，10 个 memory_* 工具已就绪')
}

// ———————— 全自动轮次记录 ————————
// DSH 在每轮关闭前会以 serial 模式派发 agent/turn-stopping，payload 带 { agent, turn, signal }。
// 挂在这里，这一轮就会被自动落进摘要，不再依赖模型"记得调工具"。
// 两条铁律：绝不抛错（serial 模式下抛错会打断 turn/end 提交）；不阻塞（只做同步小写入）。
function installAutoTurn(ctx) {
  if (process.env.SCENE_MEMORY_AUTO_TURN === '0') {
    log('自动轮次记录已关闭（SCENE_MEMORY_AUTO_TURN=0）')
    return
  }
  if (typeof ctx.on !== 'function') {
    warn('ctx.on 不可用，自动轮次记录未启用')
    return
  }
  const seen = new Map()
  try {
    ctx.on('agent/turn-stopping', async (payload) => {
      try {
        const agent = payload && payload.agent
        const turn = payload && payload.turn
        if (!agent || typeof turn !== 'number') return
        const sid = String(agent.id || '')
        const scene = sceneOf(agent) || '代码开发'
        const picked = pickTurn(agent)
        // 指纹 = 最后一条助手消息的 id：同一份回复重复触发不会写第二遍，
        // 恢复会话时 turn 号会跳变，按 turn 去重会把旧轮次重记一遍。
        if (!picked.fingerprint) return
        const key = sid + '|' + picked.fingerprint
        if (seen.has(key)) return
        seen.set(key, 1)
        if (seen.size > 800) seen.delete(seen.keys().next().value)
        // 先让模型把这一轮压成几条要点；压不出来就退回原文，绝不让落盘失败
        const summary = await raceTimeout(summarizeTurn(ctx, agent, picked, scene), totalBudget() + 1500)
        dbg(`turn-stopping 第 ${turn} 轮 summaryLen=${summary.length}`)
        const r = M.autoRecord(scene, {
          sessionId: sid, turn,
          user: picked.user, assistant: picked.assistant, tools: picked.tools,
          summary, time: Date.now(),
        })
        if (r) log(`自动轮次记录：${scene} 第 ${turn} 轮 → ${r.file}（${r.bytes} B，${r.summarized ? '模型总结' : '原文兜底'}）`)
      } catch (e) {
        warn('自动轮次记录失败（不影响本轮）：' + e.message)
      }
    })
    log('自动轮次记录已挂上（agent/turn-stopping，含模型总结）')
  } catch (e) {
    warn('自动轮次记录挂载失败：' + e.message)
  }
}

// 整轮总结的总预算（硬上限，默认 45 秒）：首轮 + 补刀都算在里面，
// 任何环境变量调大也只能在这个上限之内分配，保证轮末钩子不会无限拖住。
function totalBudget() {
  const n = Number(process.env.SCENE_MEMORY_SUMMARY_BUDGET || 45000)
  const v = Number.isFinite(n) && n > 0 ? n : 45000
  return Math.max(v, 5000)
}

// 首轮预算（默认 35 秒）。云端排队常要十几秒才回第一条，短预算会白丢总结。
function sumTimeout() {
  const n = Number(process.env.SCENE_MEMORY_SUMMARY_TIMEOUT || 35000)
  const v = Number.isFinite(n) && n > 0 ? n : 35000
  return Math.min(v, totalBudget())
}

// 第一次判废（模型回了"无"、反问，或者干脆超时）之后再补一刀。
// 补刀额度从总预算的剩余里取：首轮没烧掉多少，就还能给满；首轮烧光了，也不会超额。
function retryMs() {
  const n = Number(process.env.SCENE_MEMORY_SUMMARY_RETRY || 10000)
  return Number.isFinite(n) && n > 0 ? n : 10000
}

// 兜底：即便 adapter 完全忽略 abort，也不让轮次结束卡死在这里
function raceTimeout(p, ms) {
  return Promise.race([
    Promise.resolve(p).catch((e) => { warn('总结失败，改存原文：' + (e && e.message)); return '' }),
    new Promise((resolve) => {
      const t = setTimeout(() => resolve(''), ms + 800)
      if (t.unref) t.unref()
    }),
  ])
}

// 让"当前这个模型"把这一轮压成要点。走 DSH 自己的 ctx.llm：
// 不用额外 key、不占本轮对话的上下文（是独立的一次轻量调用），失败就返回空串交给原文兜底。
const SUMMARY_SYS = [
  '你是记忆压缩器。把这一轮对话压成 1~3 行要点，供下一次接着干时快速恢复上下文。',
  '每行一句，优先写：这轮做了什么、得出了什么结论、下一步要做什么。',
  '如果这轮只是问答、没有动手操作，就把问答里说清楚的结论写成要点——问答同样是实质内容，不要写"无"。',
  '用对话本身的语言写：中文对话就写中文，英文对话就写英文。',
  '直接写内容，不要带"做了什么：""结论：""下一步："这类标签。',
  '不要称呼、不要客套、不要复述原话、不要解释你在干什么。',
  '只有在整轮只有问候（你好/收到/谢谢）、纯报错、或内容为空白时，才只输出：无',
].join('\n')

// ———————— 本地模型快路（不假定只有一台机器、一个端口） ————————
// 为什么要这条：思考型模型（Qwen3 系、R1 系）在 OpenAI 兼容接口上会把 token 全烧在思考里、
// 正文永远是空串。实测 qwen35-4b：兼容接口 16~75 秒且 content 为空；走 ollama 原生
// /api/chat 带 think:false，1.4 秒、12 个 token 就出结果。
//
// 端点不写死，按优先级找：
//   1. SCENE_MEMORY_SUMMARY_URL —— 完整地址，可以写到 /api/chat
//   2. SCENE_MEMORY_OLLAMA      —— base 地址（设 off 整体关闭本地快路）
//   3. OLLAMA_HOST              —— ollama 官方客户端也用这个，跑远程 ollama 的人通常已经设了
//   4. http://127.0.0.1:11434   —— 默认
// 探通一个就记住；全都不通也记下来，5 分钟内不再浪费时间，直接走 ctx.llm。
const LOCAL_RETRY_MS = 5 * 60 * 1000
let localBase = ''        // 探通过的端点
let localDeadAt = 0       // 上次候选全不通的时刻

const OFFISH = ['off', '0', 'false', 'no']

function localDisabled() {
  return [process.env.SCENE_MEMORY_OLLAMA, process.env.SCENE_MEMORY_LOCAL]
    .some((v) => OFFISH.includes(String(v || '').trim().toLowerCase()))
}

function localCandidates() {
  const out = []
  const push = (v) => {
    let s = String(v || '').trim()
    if (!s || OFFISH.includes(s.toLowerCase())) return
    if (!/^https?:\/\//i.test(s)) s = 'http://' + s
    s = s.replace(/\/api\/chat\/?$/i, '').replace(/\/+$/, '')
    if (s && !out.includes(s)) out.push(s)
  }
  push(process.env.SCENE_MEMORY_SUMMARY_URL)
  push(process.env.SCENE_MEMORY_OLLAMA)
  push(process.env.OLLAMA_HOST)
  push('http://127.0.0.1:11434')
  return out
}

// 云端 provider 不该为本地快路买单：只有用户确实在用本地后端时才探。
// 显式配了 SCENE_MEMORY_SUMMARY_URL / SCENE_MEMORY_OLLAMA，就无条件相信用户。
function shouldTryLocal(provider) {
  if (localDisabled()) return false
  if (String(process.env.SCENE_MEMORY_SUMMARY_URL || '').trim()) return true
  const ov = String(process.env.SCENE_MEMORY_OLLAMA || '').trim()
  if (ov && !OFFISH.includes(ov.toLowerCase())) return true
  return /ollama|lm-?studio|local|llama|vllm|kobold|oobabooga/i.test(String(provider || ''))
}

async function postOllamaChat(base, model, body, budgetMs) {
  const ctrl = new AbortController()
  const t = setTimeout(() => { try { ctrl.abort() } catch { } }, budgetMs)
  if (t.unref) t.unref()
  const headers = { 'content-type': 'application/json' }
  const key = String(process.env.SCENE_MEMORY_SUMMARY_KEY || '').trim()
  if (key) headers.authorization = 'Bearer ' + key
  try {
    const r = await fetch(base + '/api/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        stream: false,
        think: false,
        options: { temperature: 0, num_predict: 260 },
        messages: [
          { role: 'system', content: SUMMARY_SYS },
          { role: 'user', content: body },
        ],
      }),
      signal: ctrl.signal,
    })
    if (r.status === 404) {
      const e = new Error('这个端点上没有模型 ' + model + '（HTTP 404）')
      e.code = 'NO_MODEL'
      throw e
    }
    if (!r.ok) throw new Error('HTTP ' + r.status)
    const j = await r.json()
    const msg = (j && j.message) || {}
    const txt = String(msg.content || '').trim()
    if (txt) return txt
    // 有些版本关了思考仍把结果留在 thinking 里，取最后几行
    return String(msg.thinking || '').trim().split('\n').map((s) => s.trim()).filter(Boolean).slice(-3).join('\n')
  } finally {
    clearTimeout(t)
  }
}

async function localSummary(provider, model, body, budgetMs) {
  if (!shouldTryLocal(provider)) throw new Error('当前不是本地后端，跳过本地快路')
  if (typeof fetch !== 'function') throw new Error('当前运行时没有 fetch')
  if (localDeadAt && Date.now() - localDeadAt < LOCAL_RETRY_MS) throw new Error('本地端点刚才都不通，稍后再试')
  const deadline = Date.now() + budgetMs
  const list = localBase ? [localBase] : localCandidates()
  let lastErr = null
  let sawServer = false
  for (const base of list) {
    const left = deadline - Date.now()
    if (left < 400) break
    try {
      const txt = await postOllamaChat(base, model, body, left)
      localBase = base
      localDeadAt = 0
      return txt
    } catch (e) {
      lastErr = e
      // 404 说明端点活着、只是没这个模型（还没 pull）。不能因此判整个本地路径已死，
      // 否则用户 pull 完模型还得等五分半才恢复。
      if (e && e.code === 'NO_MODEL') sawServer = true
      if (localBase === base) localBase = ''
    }
  }
  if (!sawServer) localDeadAt = Date.now()
  throw lastErr || new Error('本地端点都不通')
}

async function summarizeTurn(ctx, agent, picked, scene) {
  const sel = typeof agent?.model?.current === 'function' ? agent.model.current() : null
  let provider = sel && sel.provider
  let model = sel && sel.model
  // SCENE_MEMORY_SUMMARY_MODEL 可以指定专门用来总结的模型：
  //   "ollama/qwen35-4b:latest" 换 provider；"qwen35-4b:latest" 只换模型、沿用当前 provider。
  // 0.6B 聊天 + 4B 总结是很实用的组合：总结质量归一个能干活的模型，聊天仍然快。
  const ov = String(process.env.SCENE_MEMORY_SUMMARY_MODEL || '').trim()
  if (ov) {
    const i = ov.indexOf('/')
    if (i > 0) { provider = ov.slice(0, i); model = ov.slice(i + 1) }
    else model = ov
  }
  if (!provider || !model) return ''
  const body = [
    `场景：${scene}`,
    picked.user ? `用户说：${picked.user.slice(0, 1200)}` : '',
    picked.assistant ? `助手回：${picked.assistant.slice(0, 2400)}` : '',
    picked.tools.length ? `调用工具：${picked.tools.slice(0, 12).join('、')}` : '',
  ].filter(Boolean).join('\n')
  dbg(`summarize 起 provider=${provider} model=${model} bodyLen=${body.length}`)
  // ① 本地后端先走快路：快，且能关掉思考。不是本地后端 / 连不上 / 没这个模型，才往下走 ctx.llm。
  try {
    const fast = tidySummary(await localSummary(provider, model, body, Math.min(sumTimeout(), 8000)))
    dbg(`本地快路 len=${fast.length} ok=${looksLikeSummary(fast)}`)
    if (looksLikeSummary(fast)) return fast
  } catch (e) {
    dbg('本地快路没走通：' + (e && e.message))
    warn('本地快路没走通，改用 ctx.llm：' + (e && e.message))
  }
  const llm = ctx && ctx.llm
  if (!llm || typeof llm.prepareCall !== 'function') { dbg('ctx.llm 不可用'); return '' }
  const budget = sumTimeout()
  // 每次调用自带一个 AbortController 和一份预算：第一次用满预算超时了，
  // 补刀那一次仍然能拿到剩余额度，不会被"已经超时"直接掐掉——
  // 压测里云端排队时正是这种情形（十几秒才回来一个 finish、正文为空）。
  // 两段加起来不超 totalBudget()（默认 45 秒）。
  const runOnce = async (sys, ms) => {
    const ctrl = new AbortController()
    const timer = setTimeout(() => { try { ctrl.abort() } catch { } }, ms)
    if (timer.unref) timer.unref()
    const started = Date.now()
    try {
      const cfg = { provider, model, maxTokens: 1024, temperature: 0 }
      const prepared = await llm.prepareCall(cfg, ctrl.signal)
      // 必须把 prepareCall 归一化后的 config 原样带回 stream()：
      // dsh-llm 用 callConfigEquals 逐字段比对 provider/model/reasoningEffort/temperature/maxTokens/stop，
      // 少一个字段（比如界面选了 High 档带来的 reasoningEffort）就抛
      // "prepared LLM call config changed before adapter dispatch"，整轮总结直接失败。
      const held = prepared && prepared.config && typeof prepared.config === 'object' ? prepared.config : cfg
      let out = ''
      let think = ''
      const types = new Set()
      const stream = prepared.stream({
        ...held,
        system: sys,
        messages: [{ role: 'user', content: [{ type: 'text', text: body }] }],
        signal: ctrl.signal,
      })
      for await (const c of stream) {
        if (c && c.type) types.add(c.type)
        if (c && c.type === 'text-delta' && typeof c.text === 'string') out += c.text
        else if (c && c.type === 'reasoning-delta' && typeof c.text === 'string') think += c.text
        if (out.length > 2000) break
      }
      dbg(`stream 结束 用时=${Date.now() - started}ms 预算=${ms}ms types=${[...types].join('|')} out=${out.length} think=${think.length} head=${JSON.stringify(out.slice(0, 120))}`)
      // 思考型模型有时只吐 reasoning 不吐正文：退而求其次，取思考的最后几行
      const raw = out.trim() || think.split('\n').map(s => s.trim()).filter(Boolean).slice(-3).join('\n')
      return tidySummary(raw)
    } finally {
      clearTimeout(timer)
    }
  }
  const t0 = Date.now()
  try {
    let clean = await runOnce(SUMMARY_SYS, budget)
    if (!looksLikeSummary(clean)) {
      dbg(`第一次判废 clean=${JSON.stringify(clean.slice(0, 160))}`)
      // 模型偷懒回"无"、反问，或者干脆超时：补一刀，额度从总预算的剩余里取
      const left = totalBudget() - (Date.now() - t0)
      const ms2 = Math.max(1500, Math.min(retryMs(), left))
      dbg(`补刀预算=${ms2}ms 剩余=${left}ms`)
      clean = await runOnce(SUMMARY_SYS + '\n这一轮必须写出至少一行要点正文：不许输出"无"，不许反问，不许留空。', ms2)
      dbg(`重试后 clean=${JSON.stringify(clean.slice(0, 160))}`)
    }
    if (!looksLikeSummary(clean)) {
      dbg('最终判废，改存原文')
      warn('总结跑偏（模型在反问或只回"无"），改存原文')
      return ''
    }
    return clean
  } catch (e) {
    dbg('ctx.llm 总结异常：' + (e && (e.stack || e.message)))
    throw e
  }
}

// 小模型不肯守"不要带标签"的规矩，经常把「做了什么：…结论是什么：…下一步是什么：…」
// 挤成一行吐出来；英文模型还会写 "What was done: … Conclusion: … Next step: …"。
// 这里统一把字段名当分隔符切开、剥掉标签、丢掉"无"这类空字段——比指望模型守规矩可靠。
const LABELS = /(?:^|[\s。；;.,])(做什么了|做了什么|结论(?:是什么)?|下一步(?:是什么)?|要点|摘要|完成(?:了什么)?|what\s+(?:was|we|i)\s+done|what\s+changed|conclusions?|next\s+steps?|summary|results?|outcome|findings?|changes?|done)\s*[:：]/gi
const EMPTYISH = /^(无|没有|暂无|暂无内容|无实质内容|nothing|none|n\/a|no\s+change|not\s+applicable)[.。!！]?$/i

function tidySummary(s) {
  let t = String(s || '').replace(/<\/?think[^>]*>/gi, '').replace(/\r/g, '').trim()
  if (!t) return ''
  t = t.replace(LABELS, '\n')
  const lines = t.split('\n')
    .map(x => x.trim()
      .replace(/^[-*•\d.、\s]+/, '')
      .replace(/^[。；;，,]+/, '')
      .replace(/[。；;，,]+$/, ''))
    .filter(x => x && !EMPTYISH.test(x))
  return lines.slice(0, 3).join('\n')
}

// 两种"假总结"：反问你"请提供…/Please provide…"、或者通篇只有一个问句。
// 这种写进去比不写更坏——记忆读起来像任务没做完。判掉，交给原文兜底。
const ASKING_BACK = /请提供|请告诉|请指定|请补充|请确认|需要你提供|你能否|可以提供|please\s+(?:provide|tell|specify|share|clarify|confirm)|could\s+you\s+(?:provide|tell|clarify|share)|can\s+you\s+(?:provide|tell|clarify|share)|need\s+more\s+(?:info|context|details)|i\s+need\s+(?:more|you\s+to)|not\s+enough\s+(?:info|context)|unclear\s+what/i

function looksLikeSummary(s) {
  const t = String(s || '').trim()
  if (!t || EMPTYISH.test(t)) return false
  if (ASKING_BACK.test(t)) return false
  if (/[？?]$/.test(t)) return false
  return true
}

// 从 agent.session 取"最新一问一答"：人类说的话、助手说的话、调了哪些工具
// 锚点是最后一条有文字的 assistant 消息，往前找最近一条人类 user —— 这样即使会话被恢复、
// turn 号跳变，也只会记最新那段，不会把历史里的旧轮次又抄一遍。
function pickTurn(agent) {
  const out = { user: '', assistant: '', tools: [], fingerprint: '' }
  try {
    const sess = agent && agent.session
    if (!sess || typeof sess.deriveMessages !== 'function') return out
    const msgs = sess.deriveMessages()
    if (!Array.isArray(msgs) || msgs.length === 0) return out
    // 超长会话不做，宁可漏一轮也不让每轮关闭都卡在这儿
    if (msgs.length > 2000) return out
    // 只认人类输入：runtime-context / 插件注入的 user 消息（source.kind 不是 'user'）要跳过
    const isHuman = (m) => m && m.role === 'user' && (!m.source || m.source.kind === 'user')
    const textOf = (m) => {
      const c = m && m.content
      if (typeof c === 'string') return c
      if (!Array.isArray(c)) return ''
      return c.filter(b => b && b.type === 'text' && typeof b.text === 'string').map(b => b.text).join('\n')
    }
    let ai = -1
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (msgs[i] && msgs[i].role === 'assistant' && textOf(msgs[i])) { ai = i; break }
    }
    if (ai < 0) return out
    let ui = -1
    for (let i = ai - 1; i >= 0; i--) if (isHuman(msgs[i])) { ui = i; break }
    out.user = ui >= 0 ? textOf(msgs[ui]) : ''
    out.assistant = textOf(msgs[ai])
    out.fingerprint = String(msgs[ai].id || '') ||
      ('idx:' + ai + ':' + out.assistant.length + ':' + out.assistant.slice(0, 40))
    for (let i = Math.max(0, ui); i <= ai; i++) {
      const c = msgs[i] && msgs[i].content
      if (Array.isArray(c)) {
        for (const b of c) {
          if (b && typeof b.name === 'string' && /tool/i.test(String(b.type || ''))) out.tools.push(b.name)
        }
      }
    }
  } catch (e) {
    warn('取本轮消息失败：' + e.message)
  }
  out.tools = [...new Set(out.tools)]
  return out
}

export function apply(ctx, config) {
  if (appliedCtxs.has(ctx)) {
    log('这个 ctx 已装配过，跳过（防重复加载）')
    return
  }
  appliedCtxs.add(ctx)
  try { setup(ctx) } catch (e) { warn('装配失败：' + e.message); console.error(e) }
}