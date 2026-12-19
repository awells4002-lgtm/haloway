import type { CorridorMatch, LngLat, RankedStop, WaypointStop } from '../types/navigation'

export type DurationFn = (waypoints: LngLat[]) => Promise<number>

export type InsertionChoice = {
  insertIndex: number
  durationSeconds: number
  addedSeconds: number
}

export function remainingWaypoints(
  current: LngLat,
  stops: WaypointStop[],
  destination: LngLat,
): LngLat[] {
  return [
    current,
    ...stops.filter((stop) => !stop.completed).map((stop) => stop.place.coordinate),
    destination,
  ]
}

export function insertWaypoint(
  waypoints: LngLat[],
  insertIndex: number,
  stop: LngLat,
): LngLat[] {
  const next = waypoints.slice()
  next.splice(insertIndex, 0, stop)
  return next
}

export async function chooseLeastDetourInsertion(
  remaining: LngLat[],
  stop: LngLat,
  durationFor: DurationFn,
  baselineSeconds?: number,
): Promise<InsertionChoice> {
  if (remaining.length < 2) {
    throw new Error('Need a current position and destination to insert a stop')
  }

  const baseline = baselineSeconds ?? (await durationFor(remaining))
  let best: InsertionChoice | null = null

  for (let insertIndex = 1; insertIndex < remaining.length; insertIndex += 1) {
    const candidate = insertWaypoint(remaining, insertIndex, stop)
    const durationSeconds = await durationFor(candidate)
    const addedSeconds = durationSeconds - baseline
    if (!best || addedSeconds < best.addedSeconds) {
      best = { insertIndex, durationSeconds, addedSeconds }
    }
  }

  if (!best) {
    throw new Error('Unable to choose a stop insertion leg')
  }
  return best
}

export function sortByAddedDrivingTime(stops: RankedStop[]): RankedStop[] {
  return stops.slice().sort((a, b) => {
    if (a.addedSeconds !== b.addedSeconds) return a.addedSeconds - b.addedSeconds
    return a.offRouteMiles - b.offRouteMiles
  })
}

export async function rankCorridorMatches(
  matches: CorridorMatch[],
  remaining: LngLat[],
  durationFor: DurationFn,
  options?: { limit?: number; concurrency?: number },
): Promise<RankedStop[]> {
  const limit = options?.limit ?? 12
  const concurrency = options?.concurrency ?? 2
  const shortlist = matches
    .slice()
    .sort((a, b) => a.offRouteMiles - b.offRouteMiles)
    .slice(0, limit)

  const baselineSeconds = await durationFor(remaining)
  const ranked: RankedStop[] = []
  let cursor = 0

  async function worker() {
    while (cursor < shortlist.length) {
      const index = cursor
      cursor += 1
      const match = shortlist[index]
      try {
        const choice = await chooseLeastDetourInsertion(
          remaining,
          match.place.coordinate,
          durationFor,
          baselineSeconds,
        )
        ranked.push({
          ...match,
          addedSeconds: Math.max(0, choice.addedSeconds),
          insertIndex: choice.insertIndex,
        })
      } catch {
        ranked.push({
          ...match,
          addedSeconds: match.offRouteMiles * 180,
          insertIndex: 1,
        })
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, shortlist.length) }, () => worker()))
  return sortByAddedDrivingTime(ranked)
}

export function applyStopInsertion(
  stops: WaypointStop[],
  place: RankedStop['place'],
  insertIndex: number,
): WaypointStop[] {
  const completed = stops.filter((stop) => stop.completed)
  const remaining = stops.filter((stop) => !stop.completed)
  const remainingInsertAt = Math.max(0, insertIndex - 1)
  const nextRemaining = remaining.slice()
  nextRemaining.splice(remainingInsertAt, 0, {
    id: `stop-${place.id}-${Date.now()}`,
    place,
    completed: false,
  })
  return [...completed, ...nextRemaining]
}

export function formatAddedMinutes(addedSeconds: number): string {
  const minutes = Math.max(1, Math.round(addedSeconds / 60))
  return `+${minutes} min`
}
