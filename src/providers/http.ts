export class HttpError extends Error {
  readonly status: number

  constructor(message: string, status: number) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

export async function fetchJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 12000,
): Promise<T> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  const upstream = init.signal
  const onAbort = () => controller.abort()
  upstream?.addEventListener('abort', onAbort)

  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    if (!response.ok) {
      throw new HttpError(`Request failed (${response.status})`, response.status)
    }
    return (await response.json()) as T
  } finally {
    clearTimeout(timeout)
    upstream?.removeEventListener('abort', onAbort)
  }
}

export async function fetchText(
  url: string,
  init: RequestInit = {},
  timeoutMs = 14000,
): Promise<string> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  const upstream = init.signal
  const onAbort = () => controller.abort()
  upstream?.addEventListener('abort', onAbort)

  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    if (!response.ok) {
      throw new HttpError(`Request failed (${response.status})`, response.status)
    }
    return await response.text()
  } finally {
    clearTimeout(timeout)
    upstream?.removeEventListener('abort', onAbort)
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}
