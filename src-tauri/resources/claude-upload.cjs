// One child per managed turn. Configuration arrives via the parent pipe.
// No persistent listener, config files, request logs or credentials in argv.
'use strict'
const http = require('node:http')
const { spawn, spawnSync } = require('node:child_process')
const { promisify } = require('node:util')
const gzip = promisify(require('node:zlib').gzip)
const { randomBytes } = require('node:crypto')
const origin = 'https://api.u-claw.org.cn'
const maxBytes = 50 * 1024 * 1024
const jobs = new Set()
const local = 'sk-' + randomBytes(24).toString('hex')
const options = { windowsHide: true, shell: false }
let curl, key, server, port
let closing = false

function shutdown() {
  closing = true
  for (const job of jobs) job.kill()
  server?.close()
  server?.closeAllConnections?.()
  setTimeout(() => process.exit(0), 120).unref()
}
function fail(res, status = 502) {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) return res.destroy()
  res.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' })
  res.end(JSON.stringify({ type: 'error', error: {
    type: status === 413 ? 'invalid_request_error' : 'api_error',
    message: status === 413 ? '请求过大，请分段读取附件。 [upload_too_large]' :
      '本轮连接中断，未自动重发。请先核对任务结果与消费记录。 [upload_interrupted]'
  } }))
}

function forward(req, res, body, coding) {
  if (closing || res.destroyed) return
  const args = ['-q', '--silent', '--no-buffer', '--include', '--http1.1', '--globoff',
    '--proto', '=https', '--noproxy', '*', '--no-location', '--retry', '0',
    '--max-time', '600', '--connect-timeout', '15', '--header', 'Expect:',
    '--variable', '%UKING_RELAY_AUTH', '--expand-header', 'x-api-key: {{UKING_RELAY_AUTH}}']
  if (req.method === 'POST') {
    args.push('--header', 'Content-Type: application/json', '--data-binary', '@-')
    if (coding) args.push('--header', 'Content-Encoding: ' + coding)
  }
  for (const name of ['anthropic-version', 'anthropic-beta', 'accept', 'x-app']) {
    const value = req.headers[name]
    if (value && value.length <= 4096) args.push('--header', name + ': ' + value)
  }
  // Only the fixed routes below reach curl. Never follow a redirect or replay a POST.
  args.push('--url', origin + req.url)
  const job = spawn(curl, args, { ...options, env: { ...process.env, UKING_RELAY_AUTH: key },
    stdio: ['pipe', 'pipe', 'ignore'] })
  jobs.add(job)
  let header = Buffer.alloc(0)
  const abort = () => { job.kill(); fail(res) }
  res.once('close', () => { if (!res.writableEnded) job.kill() })
  res.on('error', () => job.kill())
  job.stdin.on('error', () => {}) // early upstream response or downstream abort
  job.stdout.on('error', abort)
  job.once('error', abort)
  job.once('close', code => {
    jobs.delete(job)
    if (code !== 0 || !res.headersSent) fail(res)
    else if (!res.destroyed) res.end()
  })
  job.stdout.on('data', chunk => {
    if (res.destroyed) return
    if (!res.headersSent) {
      header = Buffer.concat([header, chunk])
      for (;;) {
        const end = header.indexOf('\r\n\r\n')
        if (end > 65536 || (end < 0 && header.length > 65536)) return abort()
        if (end < 0) return
        const fields = header.subarray(0, end).toString('latin1').split('\r\n')
        header = header.subarray(end + 4)
        const status = Number(/^HTTP\/1\.[01] (\d{3})\b/.exec(fields.shift())?.[1])
        if (!(status >= 100 && status < 600)) return abort()
        if (status < 200) continue
        if (status >= 300 && status < 400) return abort()
        const out = {}
        for (const line of fields) {
          const k = line.indexOf(':')
          if (k < 1) continue
          const name = line.slice(0, k).toLowerCase()
          if (/^(content-type|content-encoding|x-should-retry|retry-after|request-id|x-request-id|x-oneapi-request-id|anthropic-ratelimit-[a-z0-9-]+)$/.test(name)) {
            out[name] = line.slice(k + 1).trim()
          }
        }
        if (status === 504 || status === 524) out['x-should-retry'] = 'false'
        try { res.writeHead(status, out); res.flushHeaders() } catch { return abort() }
        chunk = header
        header = null
        break
      }
    }
    if (chunk.length && !res.write(chunk)) {
      job.stdout.pause()
      res.once('drain', () => job.stdout.resume())
    }
  })
  job.stdin.end(body)
}

async function handle(req, res) {
  const h = req.headers
  if (h.host !== '127.0.0.1:' + port || h.origin ||
      (!h.authorization && !h['x-api-key']) ||
      (h.authorization && h.authorization !== 'Bearer ' + local) ||
      (h['x-api-key'] && h['x-api-key'] !== local)) return fail(res, 401)
  if (!((req.method === 'POST' && /^\/v1\/messages(?:\/count_tokens)?(?:\?beta=true)?$/.test(req.url)) ||
        (req.method === 'GET' && req.url === '/v1/models'))) return fail(res, 404)
  if (Number(h['content-length']) > maxBytes) return fail(res, 413)
  const chunks = []
  let size = 0
  for await (const part of req) {
    if ((size += part.length) > maxBytes) return fail(res, 413)
    chunks.push(part)
  }
  if (!req.complete || closing || res.destroyed) return
  let body = Buffer.concat(chunks, size)
  chunks.length = 0
  let coding = h['content-encoding']
  if (coding && !['gzip', 'br', 'zstd', 'identity'].includes(coding)) return fail(res, 415)
  if ((!coding || coding === 'identity') && size >= 65536) {
    const zipped = await gzip(body, { level: 3 })
    if (zipped.length < size * 0.95) {
      body = zipped
      coding = 'gzip'
    }
  }
  forward(req, res, body, coding)
}

let init = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', part => {
  if (server || (init += part).length > 8192) return shutdown()
  if (!init.includes('\n')) return
  try { ({ key, curl } = JSON.parse(init)) } catch { return shutdown() }
  init = ''
  if (!/^[-A-Za-z0-9_.]{8,1024}$/.test(key)) return shutdown()
  const probe = spawnSync(curl, ['-q', '--variable', 'TEST=1', '--expand-header', 'x-test: {{TEST}}', '--version'],
    { ...options, timeout: 1700, stdio: 'ignore' })
  if (probe.status !== 0 || closing) return process.exit(1)
  server = http.createServer((req, res) => { handle(req, res).catch(() => fail(res)) })
  server.maxConnections = 16
  server.headersTimeout = 10000
  server.requestTimeout = 30000
  server.on('error', shutdown)
  server.listen(0, '127.0.0.1', () => {
    port = server.address().port
    process.stdout.write(JSON.stringify({ port, local }) + '\n')
  })
})
process.stdin.on('end', shutdown)
process.stdin.on('error', shutdown)
process.stdout.on('error', shutdown)
process.on('SIGTERM', shutdown)
