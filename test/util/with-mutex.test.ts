import { expect } from 'chai'
import { describe, it } from 'mocha'

import { withMutex } from '../../src/util/with-mutex'

const snooze = async (ms: number): Promise<void> =>
  await new Promise(resolve => setTimeout(resolve, ms))

describe('withMutex', function () {
  it('runs one call at a time, in order', async function () {
    const events: string[] = []
    let running = 0
    let maxRunning = 0
    const f = withMutex(async (name: string, ms: number) => {
      ++running
      maxRunning = Math.max(maxRunning, running)
      events.push(`start ${name}`)
      await snooze(ms)
      events.push(`end ${name}`)
      --running
      return name
    })

    const results = await Promise.all([f('a', 10), f('b', 0), f('c', 5)])

    expect(results).deep.equals(['a', 'b', 'c'])
    expect(maxRunning).equals(1)
    expect(events).deep.equals([
      'start a',
      'end a',
      'start b',
      'end b',
      'start c',
      'end c'
    ])
  })

  it('rejects only the call that failed', async function () {
    const f = withMutex(async (n: number) => {
      if (n === 2) throw new Error('two')
      return n
    })

    const settle = async (promise: Promise<number>): Promise<string> =>
      await promise.then(
        value => `value ${value}`,
        (error: unknown) => `error ${String(error)}`
      )
    const results = await Promise.all([f(1), f(2), f(3)].map(settle))

    expect(results).deep.equals(['value 1', 'error Error: two', 'value 3'])
  })

  it('runs again after a call fails', async function () {
    let calls = 0
    const f = withMutex(async () => {
      if (++calls === 1) throw new Error(`failure ${calls}`)
      return calls
    })

    const error = await f().catch((error: unknown) => error)
    expect(String(error)).equals('Error: failure 1')

    // A failure must not be replayed to later callers:
    expect(await f()).equals(2)
    expect(await f()).equals(3)
    expect(calls).equals(3)
  })

  it('runs a queued call after the call ahead of it fails', async function () {
    let calls = 0
    const f = withMutex(async () => {
      ++calls
      await snooze(5)
      if (calls === 1) throw new Error('first call fails')
      return calls
    })

    // Queue the second call while the first is still running:
    const first = f()
    const second = f()

    expect(String(await first.catch((error: unknown) => error))).equals(
      'Error: first call fails'
    )
    expect(await second).equals(2)
  })
})
