#!/usr/bin/env node
// cli.mjs —— 不开插件也能用的命令行入口
import * as M from './core/memory.mjs'

const [cmd, ...args] = process.argv.slice(2)
const out = (x) => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2))

try {
switch (cmd) {
  case 'init': {
    const r = M.ensureRoot()
    if (!M.listScenes().length) M.createScene('示例场景')
    out('已初始化：' + r)
    out(M.listScenes())
    break
  }
  case 'list':
    out(M.listScenes())
    break
  case 'new':
    out({ created: M.createScene(args[0]) })
    break
  case 'read':
    process.stdout.write(M.read(`场景/${args[0]}/${args[1]}`))
    break
  case 'write': {
    if (!args[0] || !args[1] || !args[2]) {
      console.error('用法：node cli.mjs write <场景> <文件> <源文件>')
      console.error('      例：node cli.mjs write 代码开发 当前交接.md ./handoff.md')
      process.exit(2)
    }
    const fs = await import('node:fs')
    const content = fs.readFileSync(args[2], 'utf8')
    out(M.write(`场景/${args[0]}/${args[1]}`, content))
    break
  }
  case 'summary': {
    if (!args[0]) { console.error('用法：node cli.mjs summary <场景> [标题] [文件]（不给文件就读 stdin）'); process.exit(2) }
    const fs = await import('node:fs')
    const content = args[2] ? fs.readFileSync(args[2], 'utf8') : fs.readFileSync(0, 'utf8')
    out({ saved: M.addSummary(args[0], content, args[1] || '') })
    break
  }
  case 'handoff':
    out(M.handoff(args[0]))
    break
  case 'check':
    out(M.check())
    break
  case 'inject':
    process.stdout.write(M.injectFor(args[0]))
    break
  case 'backup':
    out(M.backupNow(args[0] || '手动'))
    break
  case 'mirror':
    out(M.mirror())
    break
  case 'diff':
    out(M.diff())
    break
  case 'restore':
    out(M.restore())
    break
  case 'auto':
    out(M.autoTick(args[0] || '自动'))
    break
  case 'prune':
    out(M.pruneBySize(Number(args[0] || M.maxGB())))
    break
  case 'watch': {
    const min = Number(args[0] || 30)
    const tick = () => {
      try { const r = M.autoTick('定时'); console.log(new Date().toLocaleTimeString('zh-CN'), r.changed ? `已备份 ${r.diffs} 处变化 → ${r.snapshot}` : '无变化') }
      catch (e) { console.error('备份失败：' + e.message) }
    }
    tick()
    console.log(`自动备份已启动：每 ${min} 分钟检查一次（Ctrl+C 停）`)
    setInterval(tick, Math.max(1, min * 60 * 1000))
    break
  }
  case 'project': {
    const [sub, scene, id, name] = args
    if (sub === 'list') out(M.listProjects(scene))
    else if (sub === 'new') out(M.createProject(scene, id, name))
    else console.log('用法：node cli.mjs project list <场景>\n      node cli.mjs project new <场景> <项目id> [名字]')
    break
  }
  case 'seal':
    // verify 有两种含义：验收交接包（verify <目录>）和校验盖章（seal <场景> --verify）
    if (args[1] === '--verify') out(M.verifySeal(args[0]))
    else out(M.sealScene(args[0]))
    break
  case 'audit':
    out(M.listAudit(Number(args[0] || 30)))
    break
  case 'limits': {
    const han = (b) => Math.floor(b / 3)
    out({
      当前交接_硬闸: `${M.LIMITS.handoff / 1024} KB（约 ${han(M.LIMITS.handoff)} 个汉字）`,
      私有记忆_建议: `${M.LIMITS.private / 1024} KB（约 ${han(M.LIMITS.private)} 个汉字）`,
      私有记忆_硬闸: `${M.LIMITS.privateHard / 1024} KB（约 ${han(M.LIMITS.privateHard)} 个汉字）`,
      来源: process.env.SCENE_MEMORY_PRIVATE_KB ? '环境变量' : '内置默认值',
    })
    break
  }
  case 'health':
    out(M.health())
    break
  case 'sanitize': {
    const outDir = args.find(a => !a.startsWith('--')) || './脱敏输出'
    const names = args.filter(a => a.startsWith('--name=')).map(a => a.slice(7))
    if (args.includes('--dry-run')) { out(M.sanitizePreview(names)); break }
    const r = M.packSanitized(outDir, names)
    out({ folder: r.folder, replaced: r.total, files: r.files })
    for (const x of r.report) out(x)
    break
  }
  case 'pack':
    out(M.pack(args[0] || './交接包'))
    break
  case 'verify':
    out(M.verify(args[0]))
    break
  case 'unpack':
    out(M.unpack(args[0]))
    break
  case 'view':
    await import('./server.mjs')
    break
  default:
    console.log(`用法:
  node cli.mjs init                      初始化目录 + 建示例场景
  node cli.mjs list                      列出场景
  node cli.mjs new <场景>                 新建场景
  node cli.mjs read <场景> <文件>          读某个文件
  node cli.mjs write <场景> <文件> <源文件> 从文件写入（套闸门）
  node cli.mjs summary <场景> [标题] [文件] 存一份会话摘要（不传文件则读 stdin）
  node cli.mjs handoff <场景>             归档交接 + 开新交接
  node cli.mjs limits                    看当前阈值（含项目记忆）
  node cli.mjs project list <场景>        列出项目记忆
  node cli.mjs project new <场景> <id> [名] 新建项目记忆
  node cli.mjs seal <场景> [--verify]      给交接盖章；带 --verify 只校验不盖
  node cli.mjs audit [条数]              看最近写入记录
  node cli.mjs check                     体检
  node cli.mjs inject <场景>              打印每轮注入的文本
  node cli.mjs backup [标签]              立即镜像 + 打一份快照
  node cli.mjs mirror                    只做镜像（不加快照）
  node cli.mjs diff                      对比当前与备份，列出差异
  node cli.mjs restore                   用备份覆盖当前（先把坏掉的留档）
  node cli.mjs sanitize [目标目录] [--name=张三]  脱敏；不给目录就是预演
  node cli.mjs pack [目标目录]            导出交接包（含 manifest 哈希）
  node cli.mjs verify <交接包>            验收：哈希对不上会说哪个文件
  node cli.mjs unpack <交接包>            导入（先自动备份现有记忆）
  node cli.mjs auto                      现在检查一次，有变化就备份
  node cli.mjs watch [分钟]               常驻：每 N 分钟自动检查并备份（默认 30）
  node cli.mjs prune [GB]                 超过这个体积才清最老的快照（默认 5）
  node cli.mjs view                      起网页面板 http://127.0.0.1:7788`)
}
} catch (e) {
  console.error('✗ ' + e.message)
  process.exit(1)
}
