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
export const inject = ['tools', 'systemPrompt']

const log = (...a) => console.log('[scene-memory]', ...a)
const warn = (...a) => console.warn('[scene-memory]', ...a)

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
  '我说"记住/存下来/总结"：调用 memory_summary（scene=代码开发，title=标题，text=要存的内容）。',
  '我说"接着上次/继续"：调用 memory_read（scene=场景）。',
  '写记忆时 file 只能是这四个名字：身份卡.md、场景私有记忆.md、当前交接.md、派单.md。摘要一律用 memory_summary，不要自己起文件名。',
  '这些工具已经装好了，不要去找插件、不要提议安装、不要查插件列表。',
].join('\n') + '\n\n'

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
        text: ({ agent } = {}) => TOOL_HINT + safeInject(sceneOf(agent)),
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
    ctx.on('agent/turn-stopping', (payload) => {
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
        const r = M.autoRecord(scene, {
          sessionId: sid, turn,
          user: picked.user, assistant: picked.assistant, tools: picked.tools,
          time: Date.now(),
        })
        if (r) log(`自动轮次记录：${scene} 第 ${turn} 轮 → ${r.file}（${r.bytes} B）`)
      } catch (e) {
        warn('自动轮次记录失败（不影响本轮）：' + e.message)
      }
    })
    log('自动轮次记录已挂上（agent/turn-stopping）')
  } catch (e) {
    warn('自动轮次记录挂载失败：' + e.message)
  }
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