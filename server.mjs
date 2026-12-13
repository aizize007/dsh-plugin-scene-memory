// server.mjs —— 本地记忆面板（零依赖，浏览器打开 127.0.0.1:7788）
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as M from './core/memory.mjs'

const __dir = path.dirname(fileURLToPath(import.meta.url))
// 端口以插件用的 SCENE_MEMORY_PORT 为准，兼容 PORT；两者都没给才用 7788
const PORT = Number(process.env.SCENE_MEMORY_PORT || process.env.PORT || 7788)
const HOST = '127.0.0.1'

const json = (res, code, obj) => {
  const b = JSON.stringify(obj)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' })
  res.end(b)
}

const body = (req) => new Promise((resolve, reject) => {
  let d = ''
  req.on('data', c => { d += c; if (d.length > 4e6) req.destroy() })
  req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}) } catch (e) { reject(e) } })
  req.on('error', reject)
})

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}`)
  const p = url.pathname
  try {
    if (p === '/' || p === '/index.html') {
      const html = fs.readFileSync(path.join(__dir, 'ui', 'index.html'))
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      return res.end(html)
    }

    if (p === '/api/config') return json(res, 200, { limits: M.LIMITS })
    if (p === '/api/graph') return json(res, 200, M.graph())
    if (p === '/api/projects') return json(res, 200, { projects: M.listProjects(url.searchParams.get('scene') || '') })
    if (p === '/api/project' && req.method === 'POST') { const b = await body(req); return json(res, 200, M.createProject(b.scene, b.id, b.name || '')) }
    if (p === '/api/seal' && req.method === 'POST') { const b = await body(req); return json(res, 200, M.sealScene(b.scene)) }
    if (p === '/api/audit') return json(res, 200, { rows: M.listAudit(Number(url.searchParams.get('n') || 50)) })
    if (p === '/api/tree') {
      M.ensureRoot()
      return json(res, 200, { root: M.root(), scenes: M.listScenes(), check: M.check() })
    }

    if (p === '/api/file') {
      const rel = url.searchParams.get('p')
      if (!rel) return json(res, 400, { error: 'missing p' })
      const content = M.read(rel)
      return json(res, 200, { p: rel, content, size: Buffer.byteLength(content, 'utf8') })
    }

    if (p === '/api/list') {
      const dir = url.searchParams.get('d')
      const full = path.resolve(M.root(), dir || '')
      if (!full.startsWith(M.root())) return json(res, 400, { error: '越界' })
      let files = []
      try { files = fs.readdirSync(full).filter(f => f.endsWith('.md')).sort().reverse() } catch {}
      return json(res, 200, { files })
    }

    if (req.method === 'POST' && p === '/api/save') {
      const b = await body(req)
      const r = M.write(b.p, b.content ?? '')
      return json(res, 200, { ok: true, ...r })
    }

    if (req.method === 'POST' && p === '/api/scene') {
      const b = await body(req)
      M.createScene(b.name)
      return json(res, 200, { ok: true })
    }

    if (req.method === 'POST' && p === '/api/summary') {
      const b = await body(req)
      const name = M.addSummary(b.scene, b.content, b.title || '')
      return json(res, 200, { ok: true, name })
    }

    if (p === '/api/health') {
      return json(res, 200, M.health())
    }

    if (req.method === 'POST' && p === '/api/backup') {
      const b = await body(req)
      return json(res, 200, M.backupNow(b.label || '手动'))
    }

    if (req.method === 'POST' && p === '/api/restore') {
      return json(res, 200, M.restore())
    }

    if (req.method === 'POST' && p === '/api/handoff') {
      const b = await body(req)
      const r = M.handoff(b.scene)
      return json(res, 200, { ok: true, ...r })
    }

    return json(res, 404, { error: 'not found' })
  } catch (e) {
    return json(res, 400, { error: String(e.message || e) })
  }
})

M.ensureRoot()
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，面板没起来。换一个：set SCENE_MEMORY_PORT=7799`)
  } else {
    console.error('面板启动失败：' + e.message)
  }
  process.exit(1)
})
server.listen(PORT, HOST, () => {
  console.log(`场景记忆面板: http://${HOST}:${PORT}`)
  console.log(`数据目录: ${M.root()}`)
})