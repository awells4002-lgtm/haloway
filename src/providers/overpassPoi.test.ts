import { describe, expect, it } from 'vitest'
import { buildQuery, sanitizeQuery } from './overpassPoi'
import { validateOverpassQuery } from '../../public/_worker.js'

const box = { south: 37.77, west: -122.43, north: 37.79, east: -122.4 }

describe('sanitizeQuery', () => {
  it('escapes Overpass regex metacharacters', () => {
    expect(sanitizeQuery('cafe.*+(test)[x]|y^$')).toBe('cafe\\.\\*\\+\\(test\\)\\[x\\]\\|y\\^\\$')
  })

  it('strips quotes and caps query length', () => {
    expect(sanitizeQuery('  "gas"  ')).toBe('gas')
    expect(sanitizeQuery('a'.repeat(80)).length).toBe(64)
  })

  it('escapes backslashes so they cannot break out of the regex', () => {
    expect(sanitizeQuery('foo\\bar')).toBe('foo\\\\bar')
  })
})

describe('buildQuery', () => {
  it('emits a bounded Haloway POI query that the worker accepts', () => {
    const query = buildQuery({ remainingCoordinates: [], category: 'gas' }, box)
    expect(query).toContain('[out:json]')
    expect(query).toContain('[timeout:12]')
    expect(query).toContain('out center 40;')
    expect(validateOverpassQuery(query)).toBeNull()
  })

  it('escapes user text before interpolating regex filters', () => {
    const query = buildQuery({ remainingCoordinates: [], query: 'Joe\'s "Cafe".*' }, box)
    expect(query).toContain('nwr["name"~"Joe\'s Cafe\\.\\*",i]')
    expect(query).not.toContain('Cafe".*')
    expect(validateOverpassQuery(query)).toBeNull()
  })
})
