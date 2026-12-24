import { describe, expect, it } from 'bun:test'
import { type EventStream, eventStreamResponse } from '../../app/Support/event-stream'
import { activeRealtimeChannelStats, currentRealtimePosition, getRealtimeChannelHistory, publishRealtimeEvent, subscribeRealtimeChannel } from '../../app/Support/realtime-bus'

describe('event streams', () => {
  it('writes events a browser understands and ends when told', async () => {
    let cleaned = 0
    const res = eventStreamResponse((stream) => {
      stream.onClose(() => cleaned++)
      stream.send('log', { line: 'a\nb' }, 'one')
      stream.send('done', {})
      stream.close()
      stream.send('late', {})
      stream.close()
    })
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    expect(await res.text()).toBe('id: one\nevent: log\ndata: {"line":"a\\nb"}\n\nevent: done\ndata: {}\n\n')
    expect(cleaned).toBe(1)
  })

  it('keeps a quiet connection alive', async () => {
    let stream!: EventStream
    const res = eventStreamResponse((s) => { stream = s }, 5)
    await Bun.sleep(30)
    stream.close()
    expect(await res.text()).toStartWith(': keepalive\n\n')
  })

  it('stops listening when the browser goes away', async () => {
    const before = activeRealtimeChannelStats().subscribers
    const res = eventStreamResponse(stream => stream.onClose(subscribeRealtimeChannel('test:leave', m => stream.send(m.event, m.data))))
    expect(activeRealtimeChannelStats().subscribers).toBe(before + 1)
    await res.body!.cancel()
    expect(activeRealtimeChannelStats().subscribers).toBe(before)
  })
})

describe('catching up', () => {
  it('returns what was missed on every channel, from an id of any of them', () => {
    publishRealtimeEvent('test:a', 'old', {})
    const last = publishRealtimeEvent('test:b', 'seen', {})
    publishRealtimeEvent('test:a', 'missed', {})
    publishRealtimeEvent('test:b', 'missed too', {})
    const events = (channel: string, after?: string) => getRealtimeChannelHistory(channel, after).map(m => m.event)
    expect(events('test:a', last.id)).toEqual(['missed'])
    expect(events('test:b', last.id)).toEqual(['missed too'])
    expect(events('test:a', currentRealtimePosition())).toEqual([])
    expect(events('test:a')).toEqual(['old', 'missed'])
    expect(events('test:a', '3')).toEqual(['old', 'missed'])
  })
})
