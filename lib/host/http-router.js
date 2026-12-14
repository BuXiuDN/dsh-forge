/** Same-origin HTTP fallback routes under `/dsh-forge`. */

import { isObject, errorText } from './shared.js'
import { ROUTE_TABLE } from '../typert-spec.js'

const ROUTE_PREFIX = '/dsh-forge'
const MAX_BODY_BYTES = 64 * 1024

function isLoopback(address) {
  if (typeof address !== 'string') return false
  return address === '::1' || address === '127.0.0.1' || address.startsWith('127.') || address.startsWith('::ffff:127.')
}

export class HttpHost {
  /* ---------------------------------------------------------------- http */

  registerHttp(ctx) {
    ctx.inject(['webServer'], scope => {
      scope.effect(() => scope.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        auth: 'required',
        handler: (req, res, peer) => this.handleHttp(req, res, peer),
      }), 'forge-mode: http')
    })
  }

  agentFor(sessionId) {
    if (typeof sessionId !== 'string' || sessionId === '') return undefined
    const agent = this.ctx.agents.get(sessionId)
    if (agent === undefined || !this.isLive(agent)) return undefined
    return agent
  }

  async handleHttp(req, res, peer) {
    if (!isLoopback(req.socket?.remoteAddress)) {
      res.writeHead(403)
      res.end('forbidden')
      return
    }
    const connection = this.ctx.get('connection')
    // 0.3 authenticates at the web server and supplies the admitted peer.
    // 0.2 checks the request here. Never infer identity from request headers.
    const legacy = typeof connection?.requestRejection === 'function'
    if (!legacy && typeof connection?.admit !== 'function') {
      this.sendJson(res, 503, { ok: false, error: { code: 'AUTH_UNAVAILABLE', message: 'DSH connection authentication unavailable; use the desktop client or /forge doctor.' } })
      return
    }
    let rejection
    try {
      if (legacy) rejection = connection.requestRejection(req)
      else if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted) rejection = 403
    } catch (error) {
      this.ctx.logger.warn('forge-mode: HTTP authentication failed: %s', errorText(error))
      rejection = 503
    }
    if (rejection !== undefined) {
      this.sendJson(res, rejection, { ok: false, error: { code: 'AUTH_REJECTED', message: 'DSH authentication rejected this request. Reconnect in the desktop client.' } })
      return
    }
    if (req.method === 'POST' && !/^application\/json(?:\s*;|$)/i.test(String(req.headers?.['content-type'] ?? ''))) {
      this.sendJson(res, 415, { ok: false, error: { code: 'JSON_REQUIRED', message: 'Content-Type application/json is required.' } })
      return
    }
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (!url.pathname.startsWith(ROUTE_PREFIX)) {
      res.writeHead(404)
      res.end()
      return
    }
    const tail = url.pathname.slice(ROUTE_PREFIX.length) || '/'
    // Any request other than the heartbeat, the health probe and the config
    // read is the Client operating over HTTP, which is what `health().rpc`
    // must report. (`/hello` fires every 10s and would otherwise hide a
    // working typert transport.)
    if (!(tail === '/hello' || tail === '/health' || (req.method === 'GET' && tail === '/config'))) {
      this.noteTransport('http')
    }
    try {
      // `/command` is not part of the typert surface: it proxies the slash
      // command service, so it stays a hand-written route.
      if (req.method === 'POST' && tail === '/command') {
        const body = await this.readBody(req)
        const agent = this.agentFor(body?.sessionId)
        const commands = this.ctx.get('commands')
        if (agent === undefined) {
          this.sendJson(res, 200, { ok: false, error: { message: this.hostText(null, 'offline') } })
          return
        }
        if (commands === undefined) {
          this.sendJson(res, 200, { ok: false, error: { message: this.hostText(null, 'commandsUnavailable') } })
          return
        }
        const line = String(body?.line ?? '')
        if (!/^\/forge(?:\s|$)/.test(line)) {
          this.sendJson(res, 200, { ok: false, error: { message: this.hostText(null, 'forgeOnly') } })
          return
        }
        const execution = await commands.execute(agent, line, [], AbortSignal.timeout(30000))
        this.sendJson(res, 200, { ok: true, value: execution ?? null })
        return
      }
      // Every other route comes from the shared table (also used to generate
      // the typert descriptors and checked against the Client by a contract
      // test), so the HTTP surface cannot drift from the RPC surface.
      const route = ROUTE_TABLE.find(item => item.http.method === req.method && item.http.path === tail)
      if (route !== undefined) {
        const source = req.method === 'GET'
          ? Object.fromEntries(url.searchParams)
          : await this.readBody(req)
        const args = route.http.args.map(name => {
          if (name === 'agent') return this.agentFor(source.sessionId)
          if (name === 'patch' && route.http.bodyPatch === true) {
            return isObject(source.patch) ? source.patch : isObject(source) ? source : {}
          }
          return source[name]
        })
        if (route.http.args.includes('agent') && args[0] === undefined) {
          if (route.http.offline === 'refused') {
            this.sendJson(res, 200, { ok: true, value: { status: 'refused', reason: this.hostText(null, 'liveRoot') } })
          } else {
            this.sendJson(res, 200, { ok: false, error: { message: this.hostText(null, 'offline') } })
          }
          return
        }
        const value = await this[route.method](...args)
        if (route.http.envelope === 'raw') this.sendJson(res, 200, value)
        else this.sendJson(res, 200, { ok: true, value })
        return
      }
      res.writeHead(404)
      res.end()
    } catch (error) {
      this.ctx.logger.warn('forge-mode: http handler failed %o', error)
      const message = errorText(error)
      const status = error instanceof SyntaxError || /body too large/.test(message) ? 400 : 500
      this.sendJson(res, status, { ok: false, error: { message } })
    }
  }

  readBody(req) {
    return new Promise((resolve, reject) => {
      let size = 0
      const chunks = []
      req.on('data', chunk => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          reject(new Error('body too large'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8')
        if (raw.trim() === '') {
          resolve({})
          return
        }
        try {
          resolve(JSON.parse(raw))
        } catch (error) {
          reject(error)
        }
      })
      req.on('error', reject)
      req.on('aborted', () => reject(new Error('request aborted before the JSON body completed')))
    })
  }

  sendJson(res, status, value) {
    const body = JSON.stringify(value)
    try {
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'content-length': Buffer.byteLength(body),
      })
      res.end(body)
    } catch {
      /* the socket may already be gone */
    }
  }
}
