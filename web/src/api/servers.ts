import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './client'

export interface IPCandidate {
  server_id: number
  addr: string
  kind: string
  source: string
  detected_at: string
}

export function useServerIPCandidates(id: number) {
  return useQuery({
    queryKey: ['server-ip-candidates', id],
    queryFn: () => api.get<IPCandidate[]>(`/api/servers/${id}/ip-candidates`),
    enabled: !!id,
  })
}

export type ServerEntryIP = {
  host: string
  label?: string
  enabled: boolean
}

export type ServerRecord = {
  id: number
  name: string
  public_alias: { Valid: boolean; String: string } | null
  public_group: { Valid: boolean; String: string } | null
  country_code: { Valid: boolean; String: string } | null
  show_on_public: boolean
  ssh_host: { Valid: boolean; String: string } | null
  ssh_port: number
  ssh_user: { Valid: boolean; String: string } | null
  entry_ips?: ServerEntryIP[]
  install_stage: 'pending' | 'installing' | 'done' | 'failed'
  install_log: string
  install_error: { Valid: boolean; String: string } | null
  install_started_at: { Valid: boolean; Time: string } | null
  agent_version: { Valid: boolean; String: string } | null
  agent_os: { Valid: boolean; String: string } | null
  agent_arch: { Valid: boolean; String: string } | null
  agent_kernel: { Valid: boolean; String: string } | null
  agent_last_seen: { Valid: boolean; Time: string } | null
  agent_fingerprint: { Valid: boolean; String: string } | null
  created_at: string
  connected?: boolean
}

export type Latest = {
  ts: string
  cpu_pct?: number
  mem_used?: number
  mem_total?: number
  load_1?: number
  net_rx_bps?: number
  net_tx_bps?: number
  tcp_conn?: number
  disks_json?: string
}

export type ServerWithLatest = ServerRecord & { latest: Latest | null }

export function useServers(opts?: {
  withLatest?: boolean
  refetchInterval?: number | ((q: any) => number | false)
}) {
  const path = opts?.withLatest ? '/api/servers?with=latest' : '/api/servers'
  return useQuery({
    queryKey: opts?.withLatest ? ['servers', 'with-latest'] : ['servers'],
    queryFn: () => api.get<ServerWithLatest[]>(path),
    refetchInterval: opts?.refetchInterval,
  })
}

export function useServer(
  id: number,
  opts?: { refetchInterval?: number | ((q: any) => number | false) },
) {
  return useQuery({
    queryKey: ['server', id],
    queryFn: () => api.get<ServerRecord>(`/api/servers/${id}`),
    refetchInterval: opts?.refetchInterval,
    enabled: !!id,
  })
}

export type Range = '1h' | '24h' | '7d'

export type Point = {
  ts: string
  cpu_pct?: number
  mem_used?: number
  mem_total?: number
  load_1?: number
  net_rx_bps?: number
  net_tx_bps?: number
  tcp_conn?: number
  disks_json?: string
}

export function useTelemetry(id: number, range: Range, isPublic: boolean) {
  const path = isPublic
    ? `/api/public/servers/${id}/telemetry?range=${range}`
    : `/api/servers/${id}/telemetry?range=${range}`
  return useQuery({
    queryKey: [isPublic ? 'public-telemetry' : 'admin-telemetry', id, range],
    queryFn: () => api.get<Point[]>(path),
    staleTime: range === '1h' ? 30_000 : range === '24h' ? 5 * 60_000 : 30 * 60_000,
    enabled: !!id,
  })
}

export type InstallInput = {
  name: string
  ssh_host: string
  ssh_port?: number
  ssh_user: string
  ssh_password?: string
  ssh_key?: string
  arch: 'amd64' | 'arm64'
  public_alias?: string
  public_group?: string
  country_code?: string
  show_on_public?: boolean
}

export function useInstall() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: InstallInput) =>
      api.post<{ server_id: number }>('/api/servers/install', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['servers'] }),
  })
}

// ReinstallInput retries the SSH install on an existing server row.
// ssh_host/ssh_port/ssh_user are optional — the server defaults them to
// what's stored. The common case is retrying with a key after password
// auth turned out to be disabled, so only ssh_key changes.
export type ReinstallInput = {
  ssh_host?: string
  ssh_port?: number
  ssh_user?: string
  ssh_password?: string
  ssh_key?: string
  arch?: 'amd64' | 'arm64'
}

export function useReinstall(id: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: ReinstallInput) =>
      api.post<{ server_id: number }>(`/api/servers/${id}/reinstall`, input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['servers'] }),
  })
}

export interface ScriptInstallInput {
  name: string
  public_alias?: string
  public_group?: string
  country_code?: string
  show_on_public: boolean
  // When the target host is in mainland China and can't reach
  // github.com directly, set cn=true. Routes both the script URL and
  // the install-time release-asset downloads through https://gh-proxy.com/.
  cn?: boolean
}

export interface ScriptInstallResult {
  server_id: number
  token: string
  expires_at: string
  command: string
}

export function useScriptInstall() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: ScriptInstallInput) =>
      api.post<ScriptInstallResult>('/api/servers/script', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['servers'] }),
  })
}

export type PatchInput = {
  name?: string
  public_alias?: string
  public_group?: string
  country_code?: string
  show_on_public?: boolean
  ssh_host?: string
  entry_ips?: ServerEntryIP[]
}

export function usePatchServer(id: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: PatchInput) => api.patch<ServerRecord>(`/api/servers/${id}`, input),
    onSuccess: (data) => {
      qc.setQueryData(['server', id], data)
      qc.invalidateQueries({ queryKey: ['servers'] })
    },
  })
}

export function useDeleteServer() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => api.delete<void>(`/api/servers/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['servers'] }),
  })
}

export function useRepair(id: number) {
  return useMutation({
    mutationFn: () => api.post<{ enrollment_token: string; expires_at: string }>(`/api/servers/${id}/repair`),
  })
}

export function useServerInstallCommand(id: number) {
  return useMutation({
    // cn is a query param, not body, because the server-side handler
    // already takes it that way (`?cn=1`). Mutation accepts an optional
    // {cn} so existing callers without it keep compiling.
    mutationFn: (opts?: { cn?: boolean }) =>
      api.post<ScriptInstallResult>(
        `/api/servers/${id}/install-command${opts?.cn ? '?cn=1' : ''}`,
        {},
      ),
  })
}

export function usePushConfig(id: number) {
  return useMutation({
    mutationFn: (input: { telemetry_interval_seconds: number }) =>
      api.post<void>(`/api/servers/${id}/config`, input),
  })
}

export interface UpdateAgentResult {
  ok: true
  target_version: string
  expires_at: string
}

export type GPU = { name: string; vram_mib: number }
export type HostInventory = {
  server_id: number
  cpu_physical: number
  cpu_logical: number
  cpu_model: string
  mem_total: number
  disk_total: number
  gpus: GPU[]
}

export function useHostInventory(id: number) {
  return useQuery({
    queryKey: ['host-inventory', id],
    queryFn: () => api.get<HostInventory | null>(`/api/servers/${id}/inventory`),
    enabled: !!id,
    staleTime: 60_000,
  })
}

export type HostTraffic = {
  server_id: number
  cum_bytes_up: number
  cum_bytes_down: number
  prev_bytes_up: number
  prev_bytes_down: number
  reset_day: number
  last_reset_at: string | null
}

export function useHostTraffic(id: number) {
  return useQuery({
    queryKey: ['host-traffic', id],
    queryFn: () => api.get<HostTraffic>(`/api/servers/${id}/traffic`),
    enabled: !!id,
    refetchInterval: 10_000,
  })
}

export function useSetTrafficResetDay(id: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (reset_day: number) => api.post(`/api/servers/${id}/traffic/reset-day`, { reset_day }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['host-traffic', id] }),
  })
}

export function useResetTraffic(id: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => api.post(`/api/servers/${id}/traffic/reset`, {}),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['host-traffic', id] }),
  })
}

export function useUpdateAgent(id: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (opts?: { cn?: boolean }) =>
      api.post<UpdateAgentResult>(
        `/api/servers/${id}/update-agent${opts?.cn ? '?cn=1' : ''}`,
        {},
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['server', id] }),
  })
}

export interface BatchUpdateAgentResult {
  results: { server_id: number; ok: boolean; error?: string }[]
}

export function useBatchUpdateAgent() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: { server_ids: number[]; cn?: boolean }) =>
      api.post<BatchUpdateAgentResult>('/api/servers/update-agent', input),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['servers'] }),
  })
}
