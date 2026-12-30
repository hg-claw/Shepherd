import { render, screen, fireEvent, waitFor, within, act } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nextProvider } from 'react-i18next'
import i18n from '@/i18n'
import InboundDialog from './InboundDialog'
import * as pluginsAPI from '@/api/plugins'

vi.mock('@/api/servers', () => ({
  useServers: () => ({
    data: [
      { id: 1, name: 'S1', ssh_host: { String: '10.0.0.5', Valid: true } },
    ],
  }),
}))

vi.mock('@/api/plugins', () => ({
  listSingboxCerts:     vi.fn().mockResolvedValue([
    {
      id: 1,
      domain: 'proxy.example.com',
      status: 'active',
      issuer: 'LE',
      expires_at: null,
      challenge_type: 'http-01',
      last_renew_attempt_at: null,
      last_error: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ]),
  // Fixtures for the relay-wiring controls: two landings (id 11 and the
  // snell id 13 — the dialog's upstream picker must offer both) and one
  // relay (the picker must NOT offer it — only landings can be upstreams).
  listSingboxInbounds:  vi.fn().mockResolvedValue([
    {
      id: 11,
      server_id: 1,
      server_name: 'S1',
      tag: 'landing-fixture-tag',
      alias: '',
      port: 443,
      role: 'landing',
      protocol: 'trojan-tls',
      password: 'landing-pass',
      sni: 'example.com',
      cert_id: null,
      upstream_inbound_id: null,
      upstream_tag: null,
      upstream_server_id: null,
      upstream_server_name: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 12,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-fixture-tag',
      alias: '',
      port: 8443,
      role: 'relay',
      protocol: 'trojan-tls',
      relay_mode: 'forward',
      upstream_inbound_id: 11,
      upstream_tag: 'landing-fixture-tag',
      upstream_server_id: 1,
      upstream_server_name: 'S1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    // A snell landing: dialing it from a proxy relay emits a snell
    // OUTBOUND on the relay's host, which needs sing-box 1.14+ there.
    {
      id: 13,
      server_id: 2,
      server_name: 'S2',
      tag: 'landing-snell-tag',
      alias: '',
      port: 8388,
      role: 'landing',
      protocol: 'snell-v5',
      password: 'landing-psk',
      upstream_inbound_id: null,
      upstream_tag: null,
      upstream_server_id: null,
      upstream_server_name: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ]),
  createSingboxInbound: vi.fn().mockResolvedValue({ id: 99, tag: 'landing-new' }),
  patchSingboxInbound:  vi.fn().mockResolvedValue({ id: 1 }),
  generateX25519:           vi.fn().mockResolvedValue({ private_key: 'priv123', public_key: 'pub456' }),
  generateShortID:          vi.fn().mockResolvedValue({ short_id: 'aabb1122' }),
  generateSingboxWGKeypair: vi.fn().mockResolvedValue({ private_key: 'wgpriv', public_key: 'wgpub', preshared_key: 'wgpsk' }),
  generateSnellV6LuckyPSK:  vi.fn().mockResolvedValue({
    psk: 'nwO8hxaENVegWib07ItkQAyVrEYV9W5tcZUG3CBUJ2omcFhm',
    profile: 'ascii',
    length: 48,
    attempts: 1234,
    duration_ms: 8,
  }),
  // Default host fixture: server_id 1 is on sing-box 1.13.14 — below the
  // snell 1.14 gate. Tests that need a different version override this
  // per-render with vi.spyOn(...).mockResolvedValueOnce(...).
  listPluginHosts:      vi.fn().mockResolvedValue([
    {
      id: 1,
      server_id: 1,
      config: null,
      deployed_version: '1.13.14',
      status: 'running',
      last_error: null,
      updated_at: '2026-01-01T00:00:00Z',
    },
  ]),
}))

vi.mock('@/store/ui', () => ({
  useUI: (fn: (s: { toast: (...args: unknown[]) => void }) => unknown) =>
    fn({ toast: vi.fn() }),
}))

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return (
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    </I18nextProvider>
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
})

describe('singbox/InboundDialog', () => {
  it('shows port field for all protocols', () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    // Use the specific id rather than a regex that might match multiple labels
    expect(screen.getByLabelText('Port')).toBeTruthy()
  })

  it('submits Surge SSH forwarding settings and defaults the host from the server', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound').mockResolvedValue({ id: 99 } as never)
    render(
      <InboundDialog serverID={1} serverHost="10.0.0.8" open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )

    fireEvent.click(screen.getByLabelText('Surge SSH forwarding'))
    expect((screen.getByLabelText('SSH host') as HTMLInputElement).value).toBe('10.0.0.8')
    fireEvent.change(screen.getByLabelText('SSH port'), { target: { value: '2222' } })
    fireEvent.change(screen.getByLabelText('SSH username'), { target: { value: 'deploy' } })
    fireEvent.change(screen.getByLabelText('Surge private key name'), { target: { value: 'edge-key' } })
    fireEvent.click(screen.getByLabelText('Use localhost for the generated node address'))
    fireEvent.click(screen.getByRole('button', { name: /^create$/i }))

    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({
      ssh_forward_enabled: true,
      ssh_host: '10.0.0.8',
      ssh_port: 2222,
      ssh_username: 'deploy',
      ssh_private_key: 'edge-key',
      ssh_use_localhost: true,
    }))
  })

  it('shows uuid field when protocol is vless-reality (default)', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    // vless-reality is the default protocol — UUID field must be visible
    await waitFor(() => expect(screen.getByLabelText(/uuid/i)).toBeTruthy())
  })

  it('shows password field when protocol is trojan-tls', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'trojan-tls' } })
    await waitFor(() => expect(screen.getByLabelText(/password/i)).toBeTruthy())
  })

  it('shows ss_method dropdown for shadowsocks-2022', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'shadowsocks-2022' } })
    await waitFor(() => expect(screen.getByLabelText(/method/i)).toBeTruthy())
  })

  it('locks protocol select in edit mode', async () => {
    const inbound = {
      id: 5,
      server_id: 1,
      server_name: 'S1',
      tag: 'landing-abc',
      alias: '',
      port: 443,
      role: 'landing' as const,
      protocol: 'trojan-tls' as const,
      password: 'hunter2',
      sni: 'example.com',
      cert_id: 1,
      upstream_inbound_id: null,
      upstream_tag: null,
      upstream_server_id: null,
      upstream_server_name: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    expect((select as HTMLSelectElement).disabled).toBe(true)
  })

  it('hides reality fields and shows password + cert when switching from vless-reality to trojan-tls', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    // Default = vless-reality — short-id label should be present
    await waitFor(() => expect(screen.getByLabelText(/short id/i)).toBeTruthy())

    // Switch to trojan-tls
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'trojan-tls' } })

    await waitFor(() => {
      expect(screen.queryByLabelText(/short id/i)).toBeNull()
      expect(screen.getByLabelText(/password/i)).toBeTruthy()
    })
  })

  it('passes alias to createSingboxInbound when filled', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const aliasInput = screen.getByLabelText(/alias/i)
    fireEvent.change(aliasInput, { target: { value: 'my-node' } })

    const createBtn = screen.getByRole('button', { name: /create/i })
    fireEvent.click(createBtn)

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ alias: 'my-node' }),
      )
    )
  })

  it('password new button fills the password input with a non-empty value (trojan-tls)', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    // Switch to trojan-tls (no UUID field, so the only "new" button belongs to password)
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'trojan-tls' } })

    await waitFor(() => expect(screen.getByLabelText('Password')).toBeTruthy())

    const pwInput = screen.getByLabelText('Password') as HTMLInputElement
    const newBtn  = screen.getByRole('button', { name: /^new$/i })
    fireEvent.click(newBtn)

    expect(pwInput.value).not.toBe('')
  })

  it('shows PSK and obfs field for snell-v5, hides sni/uuid', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'snell-v5' } })

    await waitFor(() => expect(screen.getByLabelText(/psk/i)).toBeTruthy())
    expect(screen.getByLabelText(/obfuscation/i)).toBeTruthy()
    expect(screen.queryByLabelText(/sni/i)).toBeNull()
    expect(screen.queryByLabelText(/uuid/i)).toBeNull()
  })

  it('shows mode field instead of obfs for snell-v6', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'snell-v6' } })

    await waitFor(() => expect(screen.getByLabelText(/traffic mode/i)).toBeTruthy())
    expect(screen.queryByLabelText(/obfuscation/i)).toBeNull()
    expect(screen.getByRole('button', { name: /lucky psk/i })).toBeTruthy()
  })

  it('generates a Snell v6 Lucky PSK via the backend endpoint', async () => {
    const spy = vi.spyOn(pluginsAPI, 'generateSnellV6LuckyPSK')
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByRole('combobox', { name: /protocol/i }), { target: { value: 'snell-v6' } })
    await waitFor(() => expect(screen.getByRole('button', { name: /lucky psk/i })).toBeTruthy())

    fireEvent.change(screen.getByLabelText(/lucky psk profile/i), { target: { value: 'popcount' } })
    fireEvent.change(screen.getByLabelText(/lucky psk length/i), { target: { value: '32' } })
    fireEvent.click(screen.getByRole('button', { name: /lucky psk/i }))

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ profile: 'popcount', length: 32 })
      expect((screen.getByLabelText(/^psk$/i) as HTMLInputElement).value).toBe('nwO8hxaENVegWib07ItkQAyVrEYV9W5tcZUG3CBUJ2omcFhm')
    })
  })

  it('submits extra: JSON.stringify({ obfs_mode }) for snell-v5', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'snell-v5' } })

    await waitFor(() => expect(screen.getByLabelText(/obfuscation/i)).toBeTruthy())
    fireEvent.change(screen.getByLabelText(/obfuscation/i), { target: { value: 'http' } })

    const createBtn = screen.getByRole('button', { name: /create/i })
    fireEvent.click(createBtn)

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ extra: JSON.stringify({ obfs_mode: 'http' }) }),
      )
    )
  })

  it('submits extra: JSON.stringify({ mode }) for snell-v6', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'snell-v6' } })

    await waitFor(() => expect(screen.getByLabelText(/mode/i)).toBeTruthy())
    fireEvent.change(screen.getByLabelText(/mode/i), { target: { value: 'unsafe-raw' } })

    const createBtn = screen.getByRole('button', { name: /create/i })
    fireEvent.click(createBtn)

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({ extra: JSON.stringify({ mode: 'unsafe-raw' }) }),
      )
    )
  })

  it('preserves unrelated extra_json keys when editing a snell inbound', async () => {
    const spy = vi.spyOn(pluginsAPI, 'patchSingboxInbound').mockResolvedValue({ id: 7 } as never)
    const inbound = {
      id: 7,
      server_id: 1,
      server_name: 'S1',
      tag: 'landing-snell',
      alias: 'SG snell',
      port: 8443,
      role: 'landing' as const,
      protocol: 'snell-v5' as const,
      password: 'psk-value',
      // An API client put `custom_key` here; the dialog doesn't know it
      // but must not drop it — `extra` is a whole-column overwrite.
      extra_json: JSON.stringify({ obfs_mode: 'none', custom_key: 'keep-me' }),
      upstream_inbound_id: null,
      upstream_tag: null,
      upstream_server_id: null,
      upstream_server_name: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )

    await waitFor(() => expect(screen.getByLabelText(/obfuscation/i)).toBeTruthy())
    fireEvent.change(screen.getByLabelText(/obfuscation/i), { target: { value: 'http' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(spy).toHaveBeenCalled())
    const patch = spy.mock.calls[0][1] as { extra: string }
    expect(JSON.parse(patch.extra)).toEqual({ obfs_mode: 'http', custom_key: 'keep-me' })
  })

  it('SS new button fills ss password with a base64 key of correct length for aes-128-gcm', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'shadowsocks-2022' } })

    await waitFor(() => expect(screen.getByLabelText('Password (base64)')).toBeTruthy())

    // Method defaults to 2022-blake3-aes-128-gcm; set it explicitly
    const methodSelect = screen.getByRole('combobox', { name: /method/i })
    fireEvent.change(methodSelect, { target: { value: '2022-blake3-aes-128-gcm' } })

    const ssPwInput = screen.getByLabelText('Password (base64)') as HTMLInputElement
    const newBtn    = screen.getByRole('button', { name: /^new$/i })
    fireEvent.click(newBtn)

    expect(ssPwInput.value).not.toBe('')
    // aes-128-gcm key must decode to exactly 16 bytes
    expect(atob(ssPwInput.value).length).toBe(16)
  })

  it('sends alias: "" to patchSingboxInbound when alias is cleared in edit mode', async () => {
    const spy = vi.spyOn(pluginsAPI, 'patchSingboxInbound').mockResolvedValue({ id: 5 } as never)
    const inbound = {
      id: 5,
      server_id: 1,
      server_name: 'S1',
      tag: 'landing-abc',
      alias: 'HK 01',
      port: 443,
      role: 'landing' as const,
      protocol: 'trojan-tls' as const,
      password: 'hunter2',
      sni: 'example.com',
      cert_id: 1,
      upstream_inbound_id: null,
      upstream_tag: null,
      upstream_server_id: null,
      upstream_server_name: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )

    // Clear the alias field
    const aliasInput = screen.getByLabelText(/alias/i)
    fireEvent.change(aliasInput, { target: { value: '' } })

    // Submit via Save button
    const saveBtn = screen.getByRole('button', { name: /^save$/i })
    fireEvent.click(saveBtn)

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        5,
        expect.objectContaining({ alias: '' }),
      )
    )
  })

  // ── Relay wiring (role / upstream / relay_mode) — create-only ──

  it('landing is the default role and shows no relay controls', () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    expect(screen.queryByLabelText(/upstream/i)).not.toBeInTheDocument()
  })

  it('choosing relay reveals the upstream picker and mode toggle', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })
    expect(screen.getByLabelText(/upstream/i)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /proxy/i })).toBeInTheDocument()
  })

  it('the upstream picker lists only landings', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })

    // fixture inbounds include a relay row (id 12, role='relay') — it must
    // never appear as an upstream option, only the landing (id 11) can.
    await waitFor(() => {
      const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
      const labels = opts.map((o) => o.textContent ?? '')
      expect(labels.some((l) => l.includes('landing-fixture-tag'))).toBe(true)
    })
    const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
    const labels = opts.map((o) => o.textContent ?? '')
    expect(labels.some((l) => l.includes('relay-fixture-tag'))).toBe(false)
  })

  it('proxy-mode relay submits role, upstream and its own protocol credentials', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )

    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })

    // Wait for the landings query to resolve so the id=11 option exists
    // before selecting it.
    await waitFor(() => {
      const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
      expect(opts.some((o) => (o.textContent ?? '').includes('landing-fixture-tag'))).toBe(true)
    })
    fireEvent.change(screen.getByLabelText(/upstream/i), { target: { value: '11' } })
    fireEvent.click(screen.getByRole('button', { name: /proxy/i }))

    const protoSelect = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(protoSelect, { target: { value: 'snell-v5' } })

    await waitFor(() => expect(screen.getByLabelText(/psk/i)).toBeTruthy())
    fireEvent.change(screen.getByLabelText(/psk/i), { target: { value: 'relay-psk-value' } })

    const createBtn = screen.getByRole('button', { name: /create/i })
    fireEvent.click(createBtn)

    // This spy isn't cleared between tests (see file-level beforeEach), so
    // match by shape rather than indexing into mock.calls[0] — earlier
    // tests in this file already invoked createSingboxInbound.
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          role: 'relay',
          relay_mode: 'proxy',
          upstream_inbound_id: 11,
          // the relay speaks its OWN protocol, not the landing's
          protocol: 'snell-v5',
          password: 'relay-psk-value',
        }),
      )
    )
  })

  it('forward mode hides the protocol picker and all credential fields', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })

    await waitFor(() => {
      const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
      expect(opts.some((o) => (o.textContent ?? '').includes('landing-fixture-tag'))).toBe(true)
    })
    fireEvent.change(screen.getByLabelText(/upstream/i), { target: { value: '11' } })
    // forward is the default relay mode

    expect(screen.queryByLabelText(/protocol/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/uuid/i)).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/sni/i)).not.toBeInTheDocument()
  })

  it('forward mode submits the landing protocol and no credentials', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })

    await waitFor(() => {
      const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
      expect(opts.some((o) => (o.textContent ?? '').includes('landing-fixture-tag'))).toBe(true)
    })
    // landing fixture (id 11) is trojan-tls; forward is the default relay mode
    fireEvent.change(screen.getByLabelText(/upstream/i), { target: { value: '11' } })

    const createBtn = screen.getByRole('button', { name: /create/i })
    fireEvent.click(createBtn)

    // Spy isn't cleared between tests (see file-level beforeEach) — this
    // role/relay_mode/protocol combination is unique to this test.
    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          role: 'relay',
          relay_mode: 'forward',
          upstream_inbound_id: 11,
          // protocol is inherited from the landing so subgen's forward
          // special-case and the inbound list's protocol label keep working
          protocol: 'trojan-tls',
        }),
      )
    )
    const call = spy.mock.calls.find(
      (c) => (c[0] as unknown as Record<string, unknown>).relay_mode === 'forward',
    )![0] as unknown as Record<string, unknown>
    expect(call.uuid).toBeUndefined()
    expect(call.sni).toBeUndefined()
    expect(call.reality_private_key).toBeUndefined()
    expect(call.cert_id).toBeUndefined()
  })

  it('blocks relay creation without upstream selection and shows error', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    const callsBefore = spy.mock.calls.length

    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )

    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })

    await waitFor(() => {
      expect(screen.getByLabelText(/upstream/i)).toBeInTheDocument()
    })

    // Leave upstream picker on its empty placeholder value, click create
    const createBtn = screen.getByRole('button', { name: /create/i })
    fireEvent.click(createBtn)

    // Error message should appear (case-insensitive match for the English copy)
    await waitFor(() => {
      expect(screen.getByText(/select an upstream landing/i)).toBeInTheDocument()
    })

    // createSingboxInbound was NOT called
    expect(spy.mock.calls.length).toBe(callsBefore)
  })

  // ── relay edit notice (protocol accuracy) ──

  it('does not render REALITY-specific wording when editing a non-reality proxy relay (snell-v5)', async () => {
    const inbound = {
      id: 20,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-snell',
      alias: '',
      port: 9000,
      role: 'relay' as const,
      protocol: 'snell-v5' as const,
      password: 'relay-psk',
      relay_mode: 'proxy' as const,
      upstream_inbound_id: 11,
      upstream_tag: 'landing-fixture-tag',
      upstream_server_id: 1,
      upstream_server_name: 'S1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    // Base notice must still render — this is a relay edit.
    await waitFor(() => expect(screen.getByText(/editing a relay/i)).toBeInTheDocument())
    // Only the base (protocol-agnostic) sentence applies to a snell relay —
    // the REALITY-specific line must not be present.
    expect(screen.queryByText(/REALITY handshake target/i)).toBeNull()
  })

  it('the relay edit notice claims credential ownership, not frozen upstream data', async () => {
    const inbound = {
      id: 23,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-notice',
      alias: '',
      port: 9003,
      role: 'relay' as const,
      protocol: 'trojan-tls' as const,
      password: 'relay-pass',
      relay_mode: 'proxy' as const,
      upstream_inbound_id: 11,
      upstream_tag: 'landing-fixture-tag',
      upstream_server_id: 1,
      upstream_server_name: 'S1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const notice = await waitFor(() => screen.getByText(/editing a relay/i))
    expect(notice.textContent).toMatch(/belong to this relay row/i)
    // The upstream side is NOT frozen at creation: ListAllWithUpstream JOINs
    // the landing on every deploy, and renderInbound / renderRelayOutbound /
    // subgen / the share URL all read it live. Any wording claiming landing
    // edits don't reach the relay is false.
    expect(notice.textContent).not.toMatch(/propagate/i)
    expect(notice.textContent).not.toMatch(/fixed when the relay was created/i)
  })

  it('renders REALITY-specific wording when editing a proxy relay whose own protocol is vless-reality', async () => {
    const inbound = {
      id: 21,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-reality',
      alias: '',
      port: 9001,
      role: 'relay' as const,
      protocol: 'vless-reality' as const,
      uuid: '11111111-1111-1111-1111-111111111111',
      reality_public_key: 'pub456',
      reality_short_id: 'aabb1122',
      relay_mode: 'proxy' as const,
      upstream_inbound_id: 11,
      upstream_tag: 'landing-fixture-tag',
      upstream_server_id: 1,
      upstream_server_name: 'S1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    await waitFor(() => expect(screen.getByText(/REALITY handshake target/i)).toBeInTheDocument())
  })

  it('does not render REALITY-specific wording for a forward relay even when the inherited protocol is vless-reality', async () => {
    // Forward relays inherit the landing's protocol as a label only — no
    // credentials, nothing copied. If the landing happens to be
    // vless-reality, the inherited `protocol` column on this row is also
    // 'vless-reality', but the relay still owns no keypair/handshake data.
    const inbound = {
      id: 22,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-forward-reality',
      alias: '',
      port: 9002,
      role: 'relay' as const,
      protocol: 'vless-reality' as const,
      relay_mode: 'forward' as const,
      upstream_inbound_id: 11,
      upstream_tag: 'landing-fixture-tag',
      upstream_server_id: 1,
      upstream_server_name: 'S1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    await waitFor(() => expect(screen.getByText(/editing a relay/i)).toBeInTheDocument())
    expect(screen.queryByText(/REALITY handshake target/i)).toBeNull()
  })

  // ── snell / sing-box 1.14 version warning ──

  it('warns when snell is picked on a host below sing-box 1.14', async () => {
    // Default host fixture (server_id 1) is on 1.13.14 — below the gate.
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const select = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(select, { target: { value: 'snell-v5' } })
    await waitFor(() => expect(screen.getByText(/1\.14/)).toBeInTheDocument())
  })

  it('does not warn for snell on a host at 1.14, nor for non-snell on a host below 1.14', async () => {
    vi.spyOn(pluginsAPI, 'listPluginHosts').mockResolvedValueOnce([
      {
        id: 1,
        server_id: 1,
        config: null,
        deployed_version: 'v1.14.0-beta.2',
        status: 'running',
        last_error: null,
        updated_at: '2026-01-01T00:00:00Z',
      },
    ])
    const first = render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByRole('combobox', { name: /protocol/i }), { target: { value: 'snell-v5' } })
    await waitFor(() => expect(screen.getByLabelText(/psk/i)).toBeTruthy())
    await waitFor(() => expect(screen.queryByText(/1\.14/)).not.toBeInTheDocument())
    first.unmount()

    // Default fixture host (server_id 1) is on 1.13.14 — a non-snell
    // protocol must never warn, regardless of host version.
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByRole('combobox', { name: /protocol/i }), { target: { value: 'trojan-tls' } })
    await waitFor(() => expect(screen.getByLabelText(/password/i)).toBeTruthy())
    await waitFor(() => expect(screen.queryByText(/1\.14/)).not.toBeInTheDocument())
  })

  it('does not warn for a forward-mode relay whose protocol state is snell', async () => {
    // Select snell-v5 while `role` is still 'landing' — the protocol
    // picker only renders when `!isForward`, so this is the only way to
    // genuinely put `protocol` state into a snell value before flipping
    // to a forward relay (where the picker disappears but the state
    // persists).
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const protoSelect = screen.getByRole('combobox', { name: /protocol/i })
    fireEvent.change(protoSelect, { target: { value: 'snell-v5' } })
    // Sanity check: with role still 'landing' the warning fires (default
    // host fixture is on 1.13.14, below the gate) — proves protocol state
    // really is snell before we flip to forward mode.
    await waitFor(() => expect(screen.getByText(/1\.14/)).toBeInTheDocument())

    // Flip to relay + forward (forward is the default relay mode). The
    // protocol picker disappears — it can no longer be changed via the
    // UI — but `protocol` state persists as snell-v5. isSnellProtocol and
    // the sub-1.14 host-version term are both still true here, so only
    // `!isForward` can be suppressing the warning now.
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })
    expect(screen.queryByLabelText(/protocol/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/1\.14/)).not.toBeInTheDocument()
  })

  it('does not warn when EDITING a forward relay whose inherited protocol is snell', async () => {
    // `role`/`relayMode` are create-only state, so the create-time
    // `isForward` is false for every edit. A forward relay renders as
    // `direct` and never runs snell, so the warning must stay away — which
    // only works if the predicate also consults initial.relay_mode.
    const base = {
      id: 30,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-forward-snell',
      alias: '',
      port: 9100,
      role: 'relay' as const,
      protocol: 'snell-v5' as const,
      upstream_inbound_id: 13,
      upstream_tag: 'landing-snell-tag',
      upstream_server_id: 2,
      upstream_server_name: 'S2',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    // Positive control first: the same row in proxy mode DOES run snell on
    // this host (1.13.14 fixture), so the warning must appear. This proves
    // the negative case below isn't passing for some unrelated reason.
    const proxyView = render(
      <InboundDialog serverID={1} initial={{ ...base, relay_mode: 'proxy' as const }}
        open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    await waitFor(() => expect(screen.getByText(/Snell requires sing-box 1\.14/i)).toBeInTheDocument())
    proxyView.unmount()

    render(
      <InboundDialog serverID={1} initial={{ ...base, relay_mode: 'forward' as const }}
        open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    // Wait for the dialog to be fully rendered before asserting absence.
    await waitFor(() => expect(screen.getByText(/editing a relay/i)).toBeInTheDocument())
    expect(screen.queryByText(/Snell requires sing-box 1\.14/i)).toBeNull()
  })

  it('warns when a proxy relay dials a snell landing from a host below 1.14', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })
    await waitFor(() => {
      const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
      expect(opts.some((o) => (o.textContent ?? '').includes('landing-snell-tag'))).toBe(true)
    })
    // Snell landing (id 13) + forward mode: the relay renders as `direct`,
    // no snell outbound is emitted, so nothing to warn about.
    fireEvent.change(screen.getByLabelText(/upstream/i), { target: { value: '13' } })
    expect(screen.queryByText(/Snell outbound/i)).toBeNull()

    // Proxy mode against the same landing emits a snell outbound on this
    // host — the relay's own protocol (vless-reality) never triggers the
    // inbound-side warning, so only the upstream warning can fire here.
    fireEvent.click(screen.getByRole('button', { name: /^proxy$/i }))
    await waitFor(() => expect(screen.getByText(/Snell outbound/i)).toBeInTheDocument())

    // A non-snell landing (id 11, trojan-tls) must not warn.
    fireEvent.change(screen.getByLabelText(/upstream/i), { target: { value: '11' } })
    expect(screen.queryByText(/Snell outbound/i)).toBeNull()
  })

  it('does not warn about a snell upstream when the relay host is on 1.14', async () => {
    vi.spyOn(pluginsAPI, 'listPluginHosts').mockResolvedValueOnce([
      {
        id: 1,
        server_id: 1,
        config: null,
        deployed_version: '1.14.2',
        status: 'running',
        last_error: null,
        updated_at: '2026-01-01T00:00:00Z',
      },
    ])
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })
    await waitFor(() => {
      const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
      expect(opts.some((o) => (o.textContent ?? '').includes('landing-snell-tag'))).toBe(true)
    })
    fireEvent.change(screen.getByLabelText(/upstream/i), { target: { value: '13' } })
    fireEvent.click(screen.getByRole('button', { name: /^proxy$/i }))
    await waitFor(() => expect(screen.queryByText(/Snell outbound/i)).toBeNull())
  })

  // ── relay mode toggle a11y ──

  it('exposes the relay mode toggle selection via aria-pressed', async () => {
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })

    // forward is the default relay mode
    expect(screen.getByRole('button', { name: /^forward$/i })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: /^proxy$/i })).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(screen.getByRole('button', { name: /^proxy$/i }))
    expect(screen.getByRole('button', { name: /^forward$/i })).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('button', { name: /^proxy$/i })).toHaveAttribute('aria-pressed', 'true')
  })

  // ── unresolvable upstream ──

  it('blocks relay creation when the selected upstream no longer resolves', async () => {
    // A set-but-unresolvable upstreamID used to fall through the `!upstreamID`
    // guard and submit the relay's own hidden protocol state as the forward
    // relay's inherited label — which the reality carve-out now lets pass
    // backend validation, silently persisting a wrong protocol.
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <I18nextProvider i18n={i18n}>
        <QueryClientProvider client={qc}>
          <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />
        </QueryClientProvider>
      </I18nextProvider>,
    )

    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })
    await waitFor(() => {
      const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
      expect(opts.some((o) => (o.textContent ?? '').includes('landing-fixture-tag'))).toBe(true)
    })
    fireEvent.change(screen.getByLabelText(/upstream/i), { target: { value: '11' } })

    // The landing disappears from the shared cache — e.g. deleted from the
    // inbounds table in another tab, which invalidates this same query key.
    // upstreamID stays '11'; it just no longer resolves.
    // Must be awaited: react-query notifies observers in a microtask, so a
    // synchronous act() would leave the component holding the stale list.
    await act(async () => { qc.setQueryData(['singbox', 'inbounds'], []) })
    await waitFor(() => {
      const opts = within(screen.getByLabelText(/upstream/i)).getAllByRole('option')
      expect(opts.length).toBe(1) // placeholder only
    })

    const callsBefore = spy.mock.calls.length
    fireEvent.click(screen.getByRole('button', { name: /create/i }))

    await waitFor(() => {
      expect(screen.getByText(/select an upstream landing/i)).toBeInTheDocument()
    })
    expect(spy.mock.calls.length).toBe(callsBefore)
  })

  // ── proxy relays own their REALITY handshake target ──

  it('lets a proxy reality relay edit its own handshake target and sends it in the patch', async () => {
    const spy = vi.spyOn(pluginsAPI, 'patchSingboxInbound').mockResolvedValue({ id: 31 } as never)
    const inbound = {
      id: 31,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-proxy-reality',
      alias: '',
      port: 9200,
      role: 'relay' as const,
      protocol: 'vless-reality' as const,
      relay_mode: 'proxy' as const,
      uuid: '22222222-2222-2222-2222-222222222222',
      sni: 'www.icloud.com',
      reality_public_key: 'pub456',
      reality_short_id: 'aabb1122',
      reality_handshake_server: 'www.apple.com',
      reality_handshake_port: 443,
      upstream_inbound_id: 11,
      upstream_tag: 'landing-fixture-tag',
      upstream_server_id: 1,
      upstream_server_name: 'S1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )

    // renderVlessReality reads reality_handshake_server/_port off the relay's
    // OWN row, so the fields must be present and seeded.
    const hs = await waitFor(() => screen.getByLabelText(/handshake host/i) as HTMLInputElement)
    expect(hs.value).toBe('www.apple.com')
    expect((screen.getByLabelText(/handshake port/i) as HTMLInputElement).value).toBe('443')

    fireEvent.change(hs, { target: { value: 'www.microsoft.com' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(spy).toHaveBeenCalled())
    expect(spy).toHaveBeenCalledWith(31, expect.objectContaining({
      reality_handshake_server: 'www.microsoft.com',
      reality_handshake_port: 443,
    }))
  })

  it('still hides the handshake fields when editing a forward relay with an inherited reality protocol', async () => {
    const spy = vi.spyOn(pluginsAPI, 'patchSingboxInbound').mockResolvedValue({ id: 32 } as never)
    const inbound = {
      id: 32,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-forward-reality-2',
      alias: '',
      port: 9201,
      role: 'relay' as const,
      protocol: 'vless-reality' as const,
      relay_mode: 'forward' as const,
      upstream_inbound_id: 11,
      upstream_tag: 'landing-fixture-tag',
      upstream_server_id: 1,
      upstream_server_name: 'S1',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    // A forward relay's reality columns are NULL by design (renderInbound
    // short-circuits to `direct`) — writing the dialog's empty defaults
    // into them would corrupt the row.
    await waitFor(() => expect(screen.getByText(/editing a relay/i)).toBeInTheDocument())
    expect(screen.queryByLabelText(/handshake host/i)).toBeNull()
    expect(screen.queryByLabelText(/handshake port/i)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))
    await waitFor(() => expect(spy).toHaveBeenCalled())
    const patch = spy.mock.calls.find((c) => c[0] === 32)![1] as Record<string, unknown>
    expect(patch.reality_handshake_server).toBeUndefined()
    expect(patch.reality_handshake_port).toBeUndefined()
  })

  it('accepts a tuic:// custom landing URL', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })
    fireEvent.change(screen.getByLabelText(/landing source/i), { target: { value: 'custom' } })

    const url = 'tuic://22222222-2222-2222-2222-222222222222:hexpass@tuic.example.com:8443?sni=edge.example.com'
    fireEvent.change(screen.getByLabelText(/custom landing url/i), { target: { value: url } })
    fireEvent.change(screen.getByRole('combobox', { name: /protocol/i }), { target: { value: 'snell-v5' } })
    await waitFor(() => expect(screen.getByLabelText(/psk/i)).toBeTruthy())
    fireEvent.change(screen.getByLabelText(/psk/i), { target: { value: 'relay-psk-value' } })
    fireEvent.click(screen.getByRole('button', { name: /create/i }))

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          role: 'relay',
          relay_mode: 'proxy',
          custom_upstream_url: url,
          protocol: 'snell-v5',
          password: 'relay-psk-value',
        }),
      ),
    )
  })

  it('creates a direct port forward relay without proxy credentials', async () => {
    const spy = vi.spyOn(pluginsAPI, 'createSingboxInbound')
    render(
      <InboundDialog serverID={1} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    fireEvent.change(screen.getByLabelText(/role/i), { target: { value: 'relay' } })
    fireEvent.change(screen.getByLabelText(/landing source/i), { target: { value: 'direct' } })

    expect(screen.queryByRole('combobox', { name: /protocol/i })).toBeNull()
    expect(screen.queryByText(/surge ssh forwarding/i)).toBeNull()

    fireEvent.change(screen.getByLabelText(/forward target/i), { target: { value: '10.0.0.5:80' } })
    fireEvent.change(screen.getByLabelText(/network/i), { target: { value: 'tcp' } })
    fireEvent.change(screen.getByLabelText(/source ip whitelist/i), { target: { value: '1.2.3.4\n10.0.0.0/24' } })
    fireEvent.change(screen.getByLabelText(/^port$/i), { target: { value: '18080' } })
    fireEvent.change(screen.getByLabelText(/alias/i), { target: { value: 'Origin HTTP' } })
    fireEvent.click(screen.getByRole('button', { name: /create/i }))

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          server_id: 1,
          port: 18080,
          role: 'relay',
          relay_mode: 'forward',
          protocol: 'direct',
          custom_upstream_url: '10.0.0.5:80',
          extra: JSON.stringify({ network: 'tcp', allow_source_ips: ['1.2.3.4', '10.0.0.0/24'] }),
          alias: 'Origin HTTP',
        }),
      ),
    )
  })

  it('edits an existing direct port forward target, network, and clears whitelist', async () => {
    const spy = vi.spyOn(pluginsAPI, 'patchSingboxInbound')
    const inbound = {
      id: 41,
      server_id: 1,
      server_name: 'S1',
      tag: 'relay-http',
      alias: 'Origin HTTP',
      port: 18080,
      role: 'relay' as const,
      protocol: 'direct' as const,
      relay_mode: 'forward' as const,
      custom_upstream_url: '10.0.0.5:80',
      extra_json: '{"network":"tcp","allow_source_ips":["1.2.3.4/32"]}',
      upstream_inbound_id: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }
    render(
      <InboundDialog serverID={1} initial={inbound} open onClose={() => {}} onSaved={() => {}} />,
      { wrapper },
    )
    const targetInput = screen.getByLabelText(/forward target/i) as HTMLInputElement
    expect(targetInput.value).toBe('10.0.0.5:80')
    const allowInput = screen.getByLabelText(/source ip whitelist/i) as HTMLTextAreaElement
    expect(allowInput.value).toBe('1.2.3.4/32')

    fireEvent.change(targetInput, { target: { value: 'example.com:8080' } })
    fireEvent.change(screen.getByLabelText(/network/i), { target: { value: 'both' } })
    fireEvent.change(allowInput, { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }))

    await waitFor(() => expect(spy).toHaveBeenCalled())
    const patch = spy.mock.calls.find((c) => c[0] === 41)![1] as Record<string, unknown>
    expect(patch.custom_upstream_url).toBe('example.com:8080')
    expect(patch.extra).toBe('{}')
  })
})
