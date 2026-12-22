import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Pill } from '@/components/Pill'
import { useSettings, usePatchSettings } from '@/api/settings'
import { useChangePassword } from '@/api/auth'
import { useVersion } from '@/api/version'
import { useUI } from '@/store/ui'
import { cn } from '@/lib/utils'
import { PageHeader } from '@/components/PageHeader'

const schema = z.object({
  public_display_mode: z.enum(['raw', 'level', 'both']),
  retention_30s: z.string().regex(/^\d+(s|m|h|d)$/),
  retention_5m: z.string().regex(/^\d+(s|m|h|d)$/),
  retention_1h: z.string().regex(/^\d+(s|m|h|d)$/),
  default_telemetry_interval_seconds: z.coerce.number<number>().int().min(5).max(3600),
  file_sandbox_enabled: z.boolean(),
  file_sandbox_paths: z.string(),
  audit_retention_days: z.coerce.number<number>().int().min(1).max(3650),
  pty_recording_enabled: z.boolean(),
  pty_max_concurrent_per_admin: z.coerce.number<number>().int().min(1).max(64),
  file_upload_max_mb: z.coerce.number<number>().min(0.1).max(4096),
  // Runtime debug-log gate on agents. Server pushes the value into every
  // online agent via ConfigUpdate.LogVerbose on save.
  agent_log_verbose: z.boolean(),
})
type FormVals = z.infer<typeof schema>

type TabKey = 'about' | 'account' | 'storage' | 'keys' | 'security' | 'audit' | 'appearance' | 'traffic'

const TABS: { key: TabKey; labelKey: string; defaultLabel: string }[] = [
  { key: 'about', labelKey: 'settings.tab.about', defaultLabel: 'About' },
  { key: 'account', labelKey: 'settings.tab.account', defaultLabel: 'Account' },
  { key: 'storage', labelKey: 'settings.tab.storage', defaultLabel: 'Storage' },
  { key: 'keys', labelKey: 'settings.tab.keys', defaultLabel: 'Recovery key' },
  { key: 'security', labelKey: 'settings.tab.security', defaultLabel: 'Security & sandbox' },
  { key: 'audit', labelKey: 'settings.tab.audit', defaultLabel: 'Audit & retention' },
  { key: 'appearance', labelKey: 'settings.tab.appearance', defaultLabel: 'Appearance' },
  { key: 'traffic', labelKey: 'settings.tab.traffic', defaultLabel: 'Traffic' },
]

export default function Settings() {
  const { t } = useTranslation()
  const settings = useSettings()
  const patch = usePatchSettings()
  const toast = useUI((s) => s.toast)
  const [tab, setTab] = useState<TabKey>('about')

  const form = useForm<FormVals>({
    resolver: zodResolver(schema),
    defaultValues: {
      public_display_mode: 'both',
      retention_30s: '24h',
      retention_5m: '7d',
      retention_1h: '90d',
      default_telemetry_interval_seconds: 30,
      file_sandbox_enabled: false,
      file_sandbox_paths: '',
      audit_retention_days: 90,
      pty_recording_enabled: false,
      pty_max_concurrent_per_admin: 5,
      file_upload_max_mb: 100,
      agent_log_verbose: false,
    },
  })

  useEffect(() => {
    if (!settings.data) return
    const uploadBytes = Number(settings.data.file_upload_max_bytes ?? 104857600)
    form.reset({
      public_display_mode: (settings.data.public_display_mode as 'raw' | 'level' | 'both') ?? 'both',
      retention_30s: settings.data.retention_30s ?? '24h',
      retention_5m: settings.data.retention_5m ?? '7d',
      retention_1h: settings.data.retention_1h ?? '90d',
      default_telemetry_interval_seconds: Number(settings.data.default_telemetry_interval_seconds ?? 30),
      file_sandbox_enabled: settings.data.file_sandbox_enabled === 'true',
      file_sandbox_paths: settings.data.file_sandbox_paths ?? '',
      audit_retention_days: Number(settings.data.audit_retention_days ?? 90),
      pty_recording_enabled: settings.data.pty_recording_enabled === 'true',
      pty_max_concurrent_per_admin: Number(settings.data.pty_max_concurrent_per_admin ?? 5),
      file_upload_max_mb: uploadBytes / (1024 * 1024),
      agent_log_verbose: settings.data.agent_log_verbose === 'true',
    })
  }, [settings.data, form])

  const onSubmit = form.handleSubmit(async (vals) => {
    try {
      await patch.mutateAsync({
        public_display_mode: vals.public_display_mode,
        retention_30s: vals.retention_30s,
        retention_5m: vals.retention_5m,
        retention_1h: vals.retention_1h,
        default_telemetry_interval_seconds: String(vals.default_telemetry_interval_seconds),
        file_sandbox_enabled: String(vals.file_sandbox_enabled),
        file_sandbox_paths: vals.file_sandbox_paths,
        audit_retention_days: String(vals.audit_retention_days),
        pty_recording_enabled: String(vals.pty_recording_enabled),
        pty_max_concurrent_per_admin: String(vals.pty_max_concurrent_per_admin),
        file_upload_max_bytes: String(Math.round(vals.file_upload_max_mb * 1024 * 1024)),
        agent_log_verbose: String(vals.agent_log_verbose),
      })
      toast('success', t('admin.saved'))
    } catch (err: any) {
      toast('error', err?.message ?? t('common.error'))
    }
  })

  return (
    <div className="space-y-4">
      <div>
        <PageHeader title={t('admin.settings')} />
        <p className="text-muted-foreground text-sm mt-1">
          {t(
            'settings.sub',
            'Shepherd instance configuration. Changes write to the ',
          )}
          <code className="bg-sunken px-1 py-0.5 rounded text-xs font-mono">settings</code>
          {t('settings.sub2', ' table immediately.')}
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-5 md:gap-7">
        <nav className="flex md:flex-col gap-1 overflow-x-auto md:overflow-visible -mx-3 px-3 md:mx-0 md:px-0">
          {TABS.map((it) => (
            <button
              key={it.key}
              onClick={() => setTab(it.key)}
              className={cn(
                'text-left px-3 py-2 rounded-md text-sm transition-colors whitespace-nowrap',
                'text-muted-foreground hover:text-foreground hover:bg-sunken',
                tab === it.key && 'bg-sunken text-foreground font-medium',
              )}
            >
              {t(it.labelKey, it.defaultLabel)}
            </button>
          ))}
        </nav>

        <div className="min-w-0 space-y-4">
          {tab === 'about' && <AboutTab />}

          {tab === 'account' && <AccountTab />}

          {tab === 'keys' && <KeysTab />}

          {tab === 'appearance' && <AppearanceTab />}

          {tab === 'traffic' && <TrafficTab settings={settings.data} patch={patch} toast={toast} />}

          {(tab === 'storage' || tab === 'security' || tab === 'audit') && (
            <form onSubmit={onSubmit} className="space-y-4">
              {tab === 'storage' && (
                <StorageTab register={form.register} errors={form.formState.errors} form={form} />
              )}
              {tab === 'security' && <SecurityTab form={form} />}
              {tab === 'audit' && (
                <AuditTab register={form.register} errors={form.formState.errors} />
              )}
              <div className="flex items-center gap-2 pt-1">
                <Button type="submit" size="sm" className="px-4" disabled={patch.isPending}>
                  {patch.isPending ? t('admin.saving', 'Saving…') : t('admin.save')}
                </Button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  )
}

function KV({ k, v }: { k: string; v: React.ReactNode }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-1 sm:gap-3.5 py-3 border-b border-dashed">
      <span className="text-muted-foreground text-sm">{k}</span>
      <span className="font-mono text-sm break-words">{v}</span>
    </div>
  )
}


function AboutTab() {
  const versionQ = useVersion()
  return (
    <div className="space-y-4">
      <div className="border rounded-lg bg-elev overflow-hidden">
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
          <span className="text-foreground font-medium text-sm">About this install</span>
        </div>
        <div className="px-4 py-1">
          <KV k="Version" v={versionQ.data?.version ?? '…'} />
          <KV k="Admin" v={<span>admin (single-user)</span>} />
          <KV
            k="Database"
            v={`${versionQ.data?.db_driver ?? 'sqlite'} — set via DATABASE_DRIVER / DATABASE_DSN, see Storage`}
          />
          <KV k="Public wall" v={<span>enabled · /</span>} />
        </div>
      </div>
      <p className="text-muted-foreground text-xs">
        Workspace name, default channels, timezone, and team membership are not configurable in
        this release.
      </p>
    </div>
  )
}

function AccountTab() {
  const { t } = useTranslation()
  const toast = useUI((s) => s.toast)
  const changePwd = useChangePassword()
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')

  const mismatch = confirm !== '' && next !== confirm
  const canSubmit = cur !== '' && next.length >= 8 && next === confirm && !changePwd.isPending

  const submit = async () => {
    try {
      await changePwd.mutateAsync({ current_password: cur, new_password: next })
      toast(
        'success',
        t('settings.account.changed', 'Password updated — other sessions were signed out.'),
      )
      setCur('')
      setNext('')
      setConfirm('')
    } catch (e) {
      toast('error', e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="border rounded-lg bg-elev overflow-hidden">
      <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
        <span className="text-foreground font-medium text-sm">
          {t('settings.account.title', 'Change password')}
        </span>
        <span className="text-fg-dim font-mono text-2xs ml-auto">
          {t('settings.account.hint', 'Other sessions are signed out on change.')}
        </span>
      </div>
      <form
        className="px-4 py-3.5 space-y-3 max-w-sm"
        onSubmit={(e) => {
          e.preventDefault()
          if (canSubmit) void submit()
        }}
      >
        <div className="space-y-1.5">
          <Label htmlFor="cur-pwd">{t('settings.account.current', 'Current password')}</Label>
          <Input
            id="cur-pwd"
            type="password"
            autoComplete="current-password"
            value={cur}
            onChange={(e) => setCur(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="new-pwd">{t('settings.account.new', 'New password (min 8 chars)')}</Label>
          <Input
            id="new-pwd"
            type="password"
            autoComplete="new-password"
            value={next}
            onChange={(e) => setNext(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="confirm-pwd">{t('settings.account.confirm', 'Confirm new password')}</Label>
          <Input
            id="confirm-pwd"
            type="password"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
          />
          {mismatch && (
            <p className="text-err text-xs">
              {t('settings.account.mismatch', 'Passwords do not match.')}
            </p>
          )}
        </div>
        <Button type="submit" size="sm" className="px-4" disabled={!canSubmit}>
          {changePwd.isPending ? t('admin.saving', 'Saving…') : t('settings.account.submit', 'Update password')}
        </Button>
      </form>
    </div>
  )
}

function StorageTab({
  register,
  errors,
  form,
}: {
  register: ReturnType<typeof useForm<FormVals>>['register']
  errors: Record<string, { message?: string } | undefined>
  form: ReturnType<typeof useForm<FormVals>>
}) {
  const verboseOn = form.watch('agent_log_verbose')
  const versionQ = useVersion()
  const driver = versionQ.data?.db_driver ?? 'sqlite'
  const driverLabel = driver === 'postgres' ? 'Postgres' : driver === 'sqlite' ? 'SQLite' : driver
  return (
    <div className="space-y-4">
      <div className="border rounded-lg bg-elev overflow-hidden">
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
          <span className="text-foreground font-medium text-sm">Database</span>
          <span className="text-fg-dim font-mono text-2xs ml-auto">
            Set DATABASE_DRIVER=postgres and DATABASE_DSN=postgres://… before
            starting, then restart (manual dump/restore required).
          </span>
        </div>
        <div className="px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-3">
            <Pill kind="ok">{driverLabel}</Pill>
            <span className="font-mono text-xs text-muted-foreground truncate">
              {driver === 'postgres'
                ? 'configured via DATABASE_DSN'
                : 'configured via DATABASE_DSN or default file:./shepherd.db?_fk=1'}
            </span>
          </div>
        </div>
      </div>

      <div className="border rounded-lg bg-elev overflow-hidden">
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
          <span className="text-foreground font-medium text-sm">Retention</span>
          <span className="text-fg-dim font-mono text-2xs ml-auto">
            Older points get pruned every hour.
          </span>
        </div>
        <RetentionRow
          label="raw"
          desc="raw samples at the agent interval"
          register={register('retention_30s')}
          error={errors.retention_30s?.message}
        />
        <RetentionRow
          label="5m"
          desc="downsample → 5m bucket every 5m"
          register={register('retention_5m')}
          error={errors.retention_5m?.message}
        />
        <RetentionRow
          label="1h"
          desc="downsample → 1h bucket hourly"
          register={register('retention_1h')}
          error={errors.retention_1h?.message}
        />
      </div>

      <div className="border rounded-lg bg-elev overflow-hidden">
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
          <span className="text-foreground font-medium text-sm">Default telemetry interval</span>
        </div>
        <div className="px-4 py-3.5">
          <div className="flex items-center gap-3">
            <Input
              type="number"
              {...register('default_telemetry_interval_seconds')}
              className="w-28 h-8 font-mono text-sm"
            />
            <span className="text-fg-dim font-mono text-xs">seconds · 5–3600</span>
          </div>
          {errors.default_telemetry_interval_seconds?.message && (
            <p className="text-xs text-destructive mt-1">
              {errors.default_telemetry_interval_seconds.message}
            </p>
          )}
        </div>
      </div>

      <div className="border rounded-lg bg-elev overflow-hidden">
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
          <span className="text-foreground font-medium text-sm">Diagnostics</span>
          <span className="text-fg-dim font-mono text-2xs ml-auto">
            pushed to online agents · no restart
          </span>
        </div>
        <div className="p-4">
          <ToggleRow
            label="Agent verbose log"
            hint="Agent prints DBG-prefixed lines for ws connect/close and file upload begin/end. Flip on while reproducing an issue; flip off when done."
            value={verboseOn}
            onChange={(v) => form.setValue('agent_log_verbose', v)}
          />
        </div>
      </div>
    </div>
  )
}

function KeysTab() {
  return (
    <div className="border rounded-lg bg-elev overflow-hidden">
      <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
        <span className="text-foreground font-medium text-sm">
          Recovery key (AUTO_RECOVER_KEY)
        </span>
      </div>
      <div className="px-4 py-3.5 space-y-3">
        <p className="text-fg-dim text-xs">
          Pre-shared, server-global. Embedded into agent config at install time so an agent can
          re-enroll after a fingerprint change (disk swap, container rebuild). View / rotate from
          the server CLI for now.
        </p>
        <code className="block bg-sunken rounded-md border px-3 py-2.5 font-mono text-xs text-muted-foreground break-all">
          configured via AUTO_RECOVER_KEY env var; not exposed over the admin API
        </code>
        <p className="text-fg-dim text-xs">
          To rotate: stop the server, change AUTO_RECOVER_KEY, restart. Agents pick up the new
          value on their next reconnect.
        </p>
      </div>
    </div>
  )
}

function SecurityTab({ form }: { form: ReturnType<typeof useForm<FormVals>> }) {
  const sandboxOn = form.watch('file_sandbox_enabled')
  const ptyRec = form.watch('pty_recording_enabled')
  return (
    <div className="space-y-4">
      <div className="border rounded-lg bg-elev overflow-hidden">
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
          <span className="text-foreground font-medium text-sm">File browser sandbox</span>
          <span className="text-fg-dim font-mono text-2xs ml-auto">
            Outside paths return 403 even with sudo.
          </span>
        </div>
        <div className="p-4 space-y-3">
          <ToggleRow
            label="Enable sandbox"
            hint="Disabling exposes the entire filesystem to admin sessions."
            value={sandboxOn}
            onChange={(v) => form.setValue('file_sandbox_enabled', v)}
          />
          <div>
            <Label className="text-xs">Allowed paths (one per line)</Label>
            <textarea
              className="mt-1.5 w-full min-h-[100px] rounded-md border border-input bg-background px-3 py-2 text-sm font-mono ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 resize-y"
              placeholder="/var/log&#10;/etc/shepherd"
              {...form.register('file_sandbox_paths')}
            />
            <p className="text-fg-dim font-mono text-2xs mt-1">
              default · /tmp /var/log /etc/shepherd /home /opt /srv
            </p>
          </div>
          <NumberRow
            label="Max upload size"
            suffix="MB"
            min={0.1}
            max={4096}
            step={0.1}
            register={form.register('file_upload_max_mb')}
            error={form.formState.errors.file_upload_max_mb?.message}
          />
        </div>
      </div>

      <div className="border rounded-lg bg-elev overflow-hidden">
        <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
          <span className="text-foreground font-medium text-sm">PTY sessions</span>
          <span className="text-fg-dim font-mono text-2xs ml-auto">
            Recordings stored as asciicast v2.
          </span>
        </div>
        <div className="p-4 space-y-3">
          <ToggleRow
            label="Record PTY sessions"
            hint="Records every key and output line as asciinema for replay."
            value={ptyRec}
            onChange={(v) => form.setValue('pty_recording_enabled', v)}
          />
          <NumberRow
            label="Max concurrent PTY sessions per admin"
            min={1}
            max={64}
            register={form.register('pty_max_concurrent_per_admin')}
            error={form.formState.errors.pty_max_concurrent_per_admin?.message}
          />
        </div>
      </div>
    </div>
  )
}

function AuditTab({
  register,
  errors,
}: {
  register: ReturnType<typeof useForm<FormVals>>['register']
  errors: Record<string, { message?: string } | undefined>
}) {
  return (
    <div className="border rounded-lg bg-elev overflow-hidden">
      <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
        <span className="text-foreground font-medium text-sm">Retention</span>
        <span className="text-fg-dim font-mono text-2xs ml-auto">
          Covers PTY sessions, file transfers, batch runs, settings changes.
        </span>
      </div>
      <div className="p-4 space-y-3">
        <NumberRow
          label="Retain audit events"
          suffix="days"
          min={1}
          max={3650}
          register={register('audit_retention_days')}
          error={errors.audit_retention_days?.message}
        />
        <p className="text-fg-dim font-mono text-2xs">
          PTY recordings are pruned alongside their session row; storage used is reported in the
          server logs.
        </p>
      </div>
    </div>
  )
}

function AppearanceTab() {
  const { t } = useTranslation()
  return (
    <div className="border rounded-lg bg-elev overflow-hidden">
      <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
        <span className="text-foreground font-medium text-sm">Appearance</span>
      </div>
      <div className="px-4 py-3.5">
        <p className="text-muted-foreground text-sm">
          {t(
            'settings.appearance_hint',
            'Theme and language live in the top bar so you can change them on any page.',
          )}
        </p>
      </div>
    </div>
  )
}

function TrafficTab({
  settings,
  patch,
  toast,
}: {
  settings: Record<string, string> | undefined
  patch: ReturnType<typeof usePatchSettings>
  toast: (kind: 'success' | 'error', msg: string) => void
}) {
  const { t } = useTranslation()
  const currentTz = settings?.traffic_reset_tz ?? 'UTC'
  const [tz, setTz] = useState(currentTz)
  useEffect(() => {
    setTz(currentTz)
  }, [currentTz])

  const saveTz = async () => {
    const v = tz.trim() || 'UTC'
    if (v === currentTz) return
    try {
      await patch.mutateAsync({ traffic_reset_tz: v })
      toast('success', t('admin.saved', 'Saved'))
    } catch (err: any) {
      toast('error', err?.message ?? t('common.error', 'Error'))
    }
  }

  return (
    <div className="border rounded-lg bg-elev overflow-hidden">
      <div className="flex items-center gap-2 px-3.5 py-2.5 border-b">
        <span className="text-foreground font-medium text-sm">Traffic reset</span>
      </div>
      <form
        className="px-4 py-3.5 space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          void saveTz()
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <Label className="text-xs w-40 shrink-0">traffic_reset_tz</Label>
          <Input
            className="w-48 h-8 font-mono text-sm"
            value={tz}
            onChange={(e) => setTz(e.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            disabled={patch.isPending || (tz.trim() || 'UTC') === currentTz}
          >
            {patch.isPending ? t('admin.saving', 'Saving…') : t('admin.save', 'Save')}
          </Button>
        </div>
        <p className="text-fg-dim font-mono text-2xs">
          IANA timezone name (e.g. Asia/Shanghai, America/New_York). Default: UTC.
        </p>
      </form>
    </div>
  )
}

function RetentionRow({
  label,
  desc,
  register,
  error,
}: {
  label: string
  desc: string
  register: ReturnType<ReturnType<typeof useForm<FormVals>>['register']>
  error?: string
}) {
  return (
    <div className="flex items-center px-4 py-3 border-b last:border-b-0 gap-3">
      <div className="flex-1 min-w-0">
        <div className="font-medium text-sm">{label}</div>
        <div className="text-fg-dim font-mono text-2xs">{desc}</div>
      </div>
      <Input {...register} className="w-24 h-8 font-mono text-sm" />
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  )
}

function ToggleRow({
  label,
  hint,
  value,
  onChange,
}: {
  label: string
  hint?: string
  value: boolean
  onChange: (v: boolean) => void
}) {
  return (
    <div className="flex items-start gap-3 py-1">
      <div className="flex-1">
        <div className="font-medium text-sm">{label}</div>
        {hint && <div className="text-fg-dim text-xs">{hint}</div>}
      </div>
      <button
        type="button"
        onClick={() => onChange(!value)}
        className={cn(
          'px-3 h-7 rounded-full border text-xs font-mono transition-colors shrink-0',
          value
            ? 'bg-accent text-accent-foreground border-transparent'
            : 'bg-sunken text-muted-foreground hover:text-foreground',
        )}
      >
        {value ? 'on' : 'off'}
      </button>
    </div>
  )
}

function NumberRow({
  label,
  suffix,
  min,
  max,
  step,
  register,
  error,
}: {
  label: string
  suffix?: string
  min?: number
  max?: number
  step?: number
  register: ReturnType<ReturnType<typeof useForm<FormVals>>['register']>
  error?: string
}) {
  return (
    <div className="flex items-center gap-3 py-1">
      <div className="flex-1 font-medium text-sm">{label}</div>
      <Input
        type="number"
        min={min}
        max={max}
        step={step}
        {...register}
        className="w-24 h-8 font-mono text-sm"
      />
      {suffix && <span className="text-fg-dim text-xs font-mono w-12">{suffix}</span>}
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  )
}
