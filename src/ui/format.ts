export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds / 60))
  if (total < 60) return `${total} min`
  const hours = Math.floor(total / 60)
  const minutes = total % 60
  return minutes === 0 ? `${hours} hr` : `${hours} hr ${minutes} min`
}

export function formatDistance(meters: number): string {
  const miles = meters / 1609.344
  if (miles < 0.1) return `${Math.round(meters)} m`
  if (miles < 10) return `${miles.toFixed(1)} mi`
  return `${Math.round(miles)} mi`
}

export function formatArrival(secondsFromNow: number): string {
  const arrival = new Date(Date.now() + secondsFromNow * 1000)
  return arrival.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

export function formatOffRoute(miles: number): string {
  return `${miles.toFixed(1)} mi off route`
}

export function formatAddedMinutes(seconds: number): string {
  return `+${Math.max(1, Math.round(seconds / 60))} min`
}
