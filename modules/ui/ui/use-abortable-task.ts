"use client"
import { useEffectEvent, useRef } from "react"
import { useLayoutSync, useSubscription } from "./effects"

type TaskOptions<T> = {
  delay?: number
  reload?: number
  follow?: number | object
  // The task runs again when it changes, and gets it (the mark of a file's content, file-content.ts).
  revision?: string
  onStart?: () => void
  onSuccess?: (result: T) => void
  onError: (error: Error) => void
}

export function useAbortableTask<T>(
  task: (signal: AbortSignal, reload: number, revision?: string) => Promise<T>,
  { delay, reload = 0, follow, revision, onStart, onSuccess, onError }: TaskOptions<T>,
) {
  const begin = useEffectEvent(() => onStart?.())
  const succeed = useEffectEvent((result: T) => onSuccess?.(result))
  const fail = useEffectEvent(onError)
  const seen = useRef({ task, delay, reload, revision, follow })
  const again = useRef(() => {})
  useSubscription(() => {
    const controller = new AbortController()
    const { signal } = controller
    let begun = false, running = false, signalled = false
    begin()
    const run = async () => {
      begun = running = true
      signalled = false
      try {
        const result = await task(signal, reload, revision)
        if (!signal.aborted) succeed(result)
      } catch (error) {
        if (!signal.aborted) fail(error instanceof Error ? error : new Error("Request failed"))
      } finally {
        running = false
        if (signalled && !signal.aborted) start()
      }
    }
    const start = () => { run().catch(console.error) }
    again.current = () => {
      if (running) signalled = true
      else if (begun) start()
    }
    const timer = delay === undefined ? undefined : setTimeout(start, delay)
    if (delay === undefined) start()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [task, delay, reload, revision])
  useLayoutSync(() => {
    const before = seen.current
    seen.current = { task, delay, reload, revision, follow }
    const replaced = before.task !== task || before.delay !== delay || before.reload !== reload || before.revision !== revision
    if (!replaced && before.follow !== follow) again.current()
  }, [task, delay, reload, revision, follow])
}
