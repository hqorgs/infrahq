/** Server-sent events: one place for the format, the keepalive and the clean-up. */

/** The server closes a connection that says nothing for 10 seconds. */
const KEEPALIVE_MS = 5_000

export interface EventStream {
  send: (event: string, data: unknown, id?: string) => void
  /** Ends the stream after what was sent. */
  close: () => void
  /** Runs once, when either side ends the stream. */
  onClose: (cleanUp: () => void) => void
}

export function eventStreamResponse(start: (stream: EventStream) => void, keepaliveMs = KEEPALIVE_MS): Response {
  const encoder = new TextEncoder()
  const cleanUps: Array<() => void> = []
  let open = true
  let timer: ReturnType<typeof setInterval> | undefined

  const end = () => {
    if (!open)
      return
    open = false
    clearInterval(timer)
    for (const cleanUp of cleanUps.splice(0))
      cleanUp()
  }

  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        if (!open)
          return
        try {
          controller.enqueue(encoder.encode(text))
        }
        catch {
          // The reader left without saying so.
          end()
        }
      }
      timer = setInterval(write, keepaliveMs, ': keepalive\n\n')
      start({
        send: (event, data, id) => write(`${id ? `id: ${id}\n` : ''}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`),
        close: () => {
          if (!open)
            return
          end()
          controller.close()
        },
        onClose: (cleanUp) => {
          if (open)
            cleanUps.push(cleanUp)
          else
            cleanUp()
        },
      })
    },
    cancel: end,
  })

  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'x-accel-buffering': 'no',
    },
  })
}
