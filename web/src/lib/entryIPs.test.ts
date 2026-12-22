import { describe, it, expect } from 'vitest'
import { effectiveServerEntries, formatURLHost } from './entryIPs'

describe('effectiveServerEntries', () => {
  it('falls back to ssh_host when entry_ips is absent or empty', () => {
    expect(effectiveServerEntries({ ssh_host: { Valid: true, String: '9.9.9.9' } })).toEqual([
      { host: '9.9.9.9', enabled: true },
    ])
    expect(effectiveServerEntries({ ssh_host: { Valid: true, String: '9.9.9.9' }, entry_ips: [] })).toEqual([
      { host: '9.9.9.9', enabled: true },
    ])
  })

  it('fully overrides ssh_host when enabled entry_ips are present', () => {
    const res = effectiveServerEntries({
      ssh_host: { Valid: true, String: '9.9.9.9' },
      entry_ips: [
        { host: '1.1.1.1', label: '电信', enabled: true },
        { host: '2.2.2.2', label: '联通', enabled: true },
        { host: '3.3.3.3', label: '停用', enabled: false },
      ],
    })
    expect(res).toEqual([
      { host: '1.1.1.1', label: '电信', enabled: true },
      { host: '2.2.2.2', label: '联通', enabled: true },
    ])
  })

  it('falls back to ssh_host when all entry_ips are disabled', () => {
    expect(
      effectiveServerEntries({
        ssh_host: { Valid: true, String: '9.9.9.9' },
        entry_ips: [{ host: '1.1.1.1', enabled: false }],
      }),
    ).toEqual([{ host: '9.9.9.9', enabled: true }])
  })
})

describe('formatURLHost', () => {
  it('brackets bare IPv6 and leaves IPv4/domains untouched', () => {
    expect(formatURLHost('1.2.3.4')).toBe('1.2.3.4')
    expect(formatURLHost('ct.example.com')).toBe('ct.example.com')
    expect(formatURLHost('2001:db8::1')).toBe('[2001:db8::1]')
    expect(formatURLHost('[2001:db8::1]')).toBe('[2001:db8::1]')
  })
})
