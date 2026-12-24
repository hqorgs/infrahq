/**
 * S3-compatible storage for tests, on this machine. It lets nobody in without
 * a signature it can work out itself, so an address InfraHQ signs wrongly is
 * refused here as it would be by a real one.
 */
import { createHash, createHmac } from 'node:crypto'

const hmac = (key: string | Buffer, text: string) => createHmac('sha256', key).update(text).digest()

export interface FakeStorage {
  endpoint: string
  objects: Map<string, Uint8Array>
  requests: string[]
  /** Answers with this instead, when set. */
  refuse: ((method: string, path: string) => Response | undefined) | null
  stop: () => void
}

export function startStorage(accessKey: string, secretKey: string, region: string): FakeStorage {
  const refused = (code: string) => new Response(`<?xml version="1.0"?><Error><Code>${code}</Code></Error>`, { status: 403 })
  const storage: Omit<FakeStorage, 'endpoint' | 'stop'> = { objects: new Map(), requests: [], refuse: null }
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const [, path = '', query = ''] = /^https?:\/\/[^/]+([^?]*)\??(.*)$/.exec(request.url) ?? []
      storage.requests.push(`${request.method} ${decodeURIComponent(path)}`)
      const given = new URLSearchParams(query)
      const signed = query.split('&').filter(part => !part.startsWith('X-Amz-Signature=')).sort().join('&')
      const at = given.get('X-Amz-Date') ?? ''
      const day = at.slice(0, 8)
      const scope = `${day}/${region}/s3/aws4_request`
      const asked = `${request.method}\n${path}\n${signed}\nhost:${request.headers.get('host')}\n\nhost\nUNSIGNED-PAYLOAD`
      const text = `AWS4-HMAC-SHA256\n${at}\n${scope}\n${createHash('sha256').update(asked).digest('hex')}`
      const signature = hmac(hmac(hmac(hmac(hmac(`AWS4${secretKey}`, day), region), 's3'), 'aws4_request'), text).toString('hex')
      if (given.get('X-Amz-Credential') !== `${accessKey}/${scope}`)
        return refused('InvalidAccessKeyId')
      if (given.get('X-Amz-Signature') !== signature)
        return refused('SignatureDoesNotMatch')
      const instead = storage.refuse?.(request.method, decodeURIComponent(path))
      if (instead)
        return instead
      const key = decodeURIComponent(path)
      if (request.method === 'PUT') {
        storage.objects.set(key, new Uint8Array(await request.arrayBuffer()))
        return new Response(null, { status: 200 })
      }
      if (request.method === 'DELETE')
        return new Response(null, { status: storage.objects.delete(key) ? 204 : 404 })
      const object = storage.objects.get(key)
      return object ? new Response(object) : new Response('<Error><Code>NoSuchKey</Code></Error>', { status: 404 })
    },
  })
  return Object.assign(storage, { endpoint: `http://127.0.0.1:${server.port}`, stop: () => void server.stop(true) })
}
