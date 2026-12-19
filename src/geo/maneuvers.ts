import type { Maneuver } from '../types/navigation'
import { lineLengthMeters, nearestProgressMeters } from './polyline'

export function formatManeuverInstruction(
  type: string,
  modifier: string | undefined,
  name: string,
): string {
  const road = name.trim() || 'the road'
  const turn = modifier?.replace(/_/g, ' ')

  switch (type) {
    case 'depart':
      return `Head toward ${road}`
    case 'arrive':
      return 'Arrive at destination'
    case 'turn':
      return turn ? `Turn ${turn} onto ${road}` : `Turn onto ${road}`
    case 'new name':
      return `Continue onto ${road}`
    case 'continue':
      return turn ? `Continue ${turn} on ${road}` : `Continue on ${road}`
    case 'merge':
      return turn ? `Merge ${turn} onto ${road}` : `Merge onto ${road}`
    case 'on ramp':
      return `Take the ramp onto ${road}`
    case 'off ramp':
      return `Take the exit onto ${road}`
    case 'fork':
      return turn ? `Keep ${turn} at the fork onto ${road}` : `Keep toward ${road}`
    case 'end of road':
      return turn ? `Turn ${turn} onto ${road}` : `Continue onto ${road}`
    case 'roundabout':
    case 'rotary':
      return `Enter the roundabout toward ${road}`
    case 'roundabout turn':
      return turn ? `At the roundabout, turn ${turn}` : 'Exit the roundabout'
    case 'exit roundabout':
    case 'exit rotary':
      return `Exit the roundabout onto ${road}`
    case 'notification':
      return `Continue on ${road}`
    default:
      return turn ? `${capitalize(type)} ${turn} onto ${road}` : `Continue on ${road}`
  }
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export function nextManeuver(
  maneuvers: Maneuver[],
  coordinates: [number, number][],
  progressMeters: number,
): Maneuver | null {
  if (maneuvers.length === 0) return null
  const total = lineLengthMeters(coordinates)
  for (const maneuver of maneuvers) {
    const at = nearestProgressMeters(coordinates, maneuver.location)
    if (at >= progressMeters - 12) {
      return maneuver
    }
  }
  if (progressMeters >= total - 20) {
    return maneuvers[maneuvers.length - 1]
  }
  return maneuvers[maneuvers.length - 1]
}

export function maneuverSymbol(maneuver: Maneuver | null): string {
  if (!maneuver) return '↑'
  if (maneuver.type === 'arrive') return '●'
  const modifier = maneuver.modifier ?? ''
  if (modifier.includes('left')) return '↰'
  if (modifier.includes('right')) return '↱'
  if (modifier.includes('uturn')) return '↩'
  return '↑'
}
