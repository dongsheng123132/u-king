// Tests use a fake wallet and a synthetic loopback endpoint. No external requests.
import { strict as assert } from 'node:assert'
import { readFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { gunzipSync, gzipSync } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'

const curl = process.platform === 'win32'
  ? (process.env.SystemRoot || 'C:\\Windows') + '\\System32\\curl.exe'
  : '/usr/bin/curl'
const key = 'fixture-key-only'
const calls = []
let state = 'plain'
let started, dropped
const fake = createServer(async (req, res) => {
  const parts = []
  for await (const b of req) parts.push(b)
  const wire = Buffer.concat(parts)
  const encoding = req.headers['content-encoding']
  calls.push({ url: req.url, encoding, sent: wire.length, headers: req.headers,
    data: encoding === 'gzip' ? gunzipSync(wire) : wire })
  if (state === 'hang') {
    res.once('close', dropped)
    started()
    return
  }
  if (state === 'stream') {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('event: first\ndata: one\n\n')
    started = () => res.end('event: last\ndata: two\n\n')
    return
  }
  if (state === 'redirect') return res.writeHead(307, { location: '/unwanted' }).end()
  if (state === 'close') return req.socket.destroy()
  if (state === 'slow-error') return res.writeHead(524, { 'content-type': 'application/json' }).end('{"error":"upstream_timeout"}')
  res.writeHead(200, { 'content-type': 'application/json', 'x-oneapi-request-id': 'demo' }).end('{"ok":true}')
})
fake.listen(0, '127.0.0.1')
await once(fake, 'listening')
const source = readFileSync(new URL('../src-tauri/resources/claude-upload.cjs', import.meta.url), 'utf8')
  .replace("const origin = 'https://api.u-claw.org.cn'", "const origin = 'http://127.0.0.1:" + fake.address().port + "'")
  .replace("'=https'", "'=http'")
assert(!source.includes('https://'))
const child = spawn(process.execPath, ['--input-type=commonjs', '-e', source], {
  windowsHide: true, stdio: ['pipe', 'pipe', 'inherit']
})
const timeout = setTimeout(() => { child.kill(); fake.closeAllConnections(); throw Error('fixture timeout') }, 25000)
try {
  child.stdin.write(JSON.stringify({curl, key}) + '\n')
  const lines = createInterface({input: child.stdout})
  const hello = await Promise.race([once(lines,'line'), once(child,'exit').then(() => null)])
  assert(hello, 'Node and system curl with variable support required')
  const {port, local} = JSON.parse(hello[0])
  assert.notEqual(local, key)
  const uri = '/v1/messages?beta=true'
  const auth = {authorization: 'Bearer ' + local, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'beta-demo'}
  function open(headers=auth, path=uri) {
    return request({host:'127.0.0.1',port,path,method:'POST',headers,agent:false,timeout:6000})
  }
  async function send(body,headers,path) {
    const req = open(headers,path)
    const response = once(req,'response')
    req.end(body)
    const [res] = await response
    const parts = []
    for await (const part of res) parts.push(part)
    return {code:res.statusCode, headers:res.headers, text:Buffer.concat(parts).toString()}
  }
  const small = Buffer.from('{"messages":[]}')
  assert.equal((await send(small, {})).code,401)
  assert.equal((await send(small, {authorization:'Bearer wrong'})).code,401)
  assert.equal((await send(small, {...auth,'x-api-key':'unexpected'})).code,401)
  assert.equal((await send(small, {...auth,origin:'https://example.org'})).code,401)
  assert.equal((await send(small,auth,'/v1/anything')).code,404)
  assert.equal((await send(small,auth,'/v1/messages?key=invalid')).code,404)
  assert.equal(calls.length, 0)
  const answer = await send(small)
  assert.equal(answer.code,200)
  assert.equal(answer.headers['x-oneapi-request-id'],'demo')
  assert.equal(calls[0].headers['x-api-key'],key)
  assert.equal(calls[0].headers.authorization,undefined)
  assert.equal(calls[0].headers['anthropic-beta'],'beta-demo')
  assert.equal(calls[0].url,uri)
  assert.equal(calls[0].encoding,undefined)
  assert.deepEqual(calls[0].data,small)
  const big = Buffer.from(JSON.stringify({messages:[{role:'user',content:'synthetic tool output '.repeat(315000)}]}))
  const zipped = await send(big, {'x-api-key':local})
  assert.equal(zipped.code,200)
  assert.equal(calls[1].encoding,'gzip')
  assert(calls[1].sent < big.length/5)
  assert.deepEqual(calls[1].data,big)
  console.log('synthetic text bytes',big.length,'wire bytes',calls[1].sent)
  const binary = randomBytes(131072)
  await send(binary)
  assert.equal(calls[2].encoding,undefined)
  assert.deepEqual(calls[2].data,binary)
  await send(gzipSync(binary), {...auth,'content-encoding':'gzip'})
  assert.deepEqual(calls[3].data,binary)
  await send(small,auth,'/v1/messages/count_tokens')
  assert.equal(calls[4].url,'/v1/messages/count_tokens')
  state = 'stream'
  const req = open()
  const first = once(req,'response')
  req.end(small)
  const [res] = await first
  const [chunk] = await once(res,'data')
  assert.match(chunk.toString(),/one/)
  const last = once(res,'data')
  started()
  assert.match((await last)[0].toString(),/two/)
  await once(res,'end')
  state='slow-error'
  const err = await send(small)
  assert.equal(err.code,524)
  assert.equal(err.headers['x-should-retry'],'false')
  assert.match(err.text,/upstream_timeout/)
  for (state of ['redirect','close']) {
    const failure = await send(small)
    assert.equal(failure.code,502)
    assert.equal(failure.headers['x-should-retry'],'false')
  }
  state='hang'
  const pending = new Promise(resolve=>{started=resolve})
  const cancelled = new Promise(resolve=>{dropped=resolve})
  const hanging = open()
  hanging.on('error',()=>{})
  hanging.end(small)
  await pending
  hanging.destroy()
  await cancelled
  assert.equal(calls.length,10)
  console.log('PASS: auth, routes, raw/gzip, streaming, cancellation, no replay')
} finally {
  clearTimeout(timeout)
  child.stdin.end()
  fake.closeAllConnections()
  fake.close()
  if (child.exitCode===null) await once(child,'exit')
}
