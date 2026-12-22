import { describe, expect, it } from 'vitest'
import { buildWGConf, buildWGShareURL } from './WGPeersDialog'
import type { SingboxWGPeer } from '@/api/plugins'

const samplePeer: SingboxWGPeer = {
  id: 1,
  inbound_id: 10,
  name: 'iPhone',
  client_private_key: 'PRIV+KEY=',
  client_public_key: 'CLIENT+PUB=',
  preshared_key: 'PSK+123=',
  client_ip: '10.67.0.2/32',
  reserved: '1,2,3',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

describe('WGPeersDialog helpers', () => {
  it('builds a URL-encoded wg:// share link', () => {
    const url = buildWGShareURL(samplePeer, 'SRV+PUB=', 1408, '203.0.113.10', 51820, 'HK (iPhone)')
    expect(url).toBeTruthy()
    expect(url).toContain('wg://203.0.113.10:51820?')
    expect(url).toContain('publicKey=SRV%2BPUB%3D')
    expect(url).toContain('privateKey=PRIV%2BKEY%3D')
    expect(url).toContain('presharedKey=PSK%2B123%3D')
    expect(url).toContain('ip=10.67.0.2%2F32')
    expect(url).toContain('mtu=1408')
    expect(url).toContain('reserved=1%2C2%2C3')
    expect(url).toContain('#HK%20(iPhone)')
  })

  it('builds a WireGuard .conf with secondary entry comments', () => {
    const conf = buildWGConf(
      samplePeer,
      'SRV+PUB=',
      1408,
      [
        { host: '203.0.113.10', label: '电信', enabled: true },
        { host: '203.0.113.20', label: '联通', enabled: true },
      ],
      51820,
    )
    expect(conf).toContain('PrivateKey = PRIV+KEY=')
    expect(conf).toContain('Address = 10.67.0.2/32')
    expect(conf).toContain('MTU = 1408')
    expect(conf).toContain('PublicKey = SRV+PUB=')
    expect(conf).toContain('PresharedKey = PSK+123=')
    expect(conf).toContain('Endpoint = 203.0.113.10:51820')
    expect(conf).toContain('# Endpoint = 203.0.113.20:51820 (联通)')
  })
})
