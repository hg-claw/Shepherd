import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, Copy as CopyIcon, Trash2 } from 'lucide-react'
import {
  listSubgenTemplates,
  listSubgenOixGroups,
  createSubgenTemplate,
  updateSubgenTemplate,
  deleteSubgenTemplate,
  previewSubgenTemplate,
  type SubgenTemplate,
} from '@/api/subgen'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Pill } from '@/components/Pill'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableEmpty } from '@/components/ui/table'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { useUI } from '@/store/ui'
import { ConfirmDialog } from '@/components/ConfirmDialog'

const POLICIES = ['PROXY', 'DIRECT', 'REJECT'] as const
type Policy = (typeof POLICIES)[number] | string

// Working model parsed out of / serialized back into rules_json.
interface CategoryRule { name: string; policy: Policy }
interface CustomRule { match: string; policy: Policy }
interface CustomGroupModel { name: string; type: string; members: string[] }
interface RulesModel {
  dns_mode: string
  categories: CategoryRule[]
  custom_rules: CustomRule[]
  final: string
  include_auto_select: boolean
  general: string
  mitm: string
  url_rewrite: string
  clash_general: string
  custom_nodes: string
  custom_groups: CustomGroupModel[]
  disabled_groups: string[]
}

export function parseRules(rules_json: string): RulesModel {
  let raw: any = {}
  try { raw = JSON.parse(rules_json || '{}') } catch { raw = {} }
  return {
    dns_mode: String(raw.dns_mode ?? 'private'),
    categories: Array.isArray(raw.categories)
      ? raw.categories.map((c: any) => ({ name: String(c.name ?? ''), policy: String(c.policy ?? 'PROXY') }))
      : [],
    custom_rules: Array.isArray(raw.custom_rules)
      ? raw.custom_rules.map((c: any) => ({ match: String(c.match ?? ''), policy: String(c.policy ?? 'PROXY') }))
      : [],
    final: String(raw.final ?? 'PROXY'),
    include_auto_select: Boolean(raw.include_auto_select),
    general: String(raw.general ?? ''),
    mitm: String(raw.mitm ?? ''),
    url_rewrite: String(raw.url_rewrite ?? ''),
    clash_general: String(raw.clash_general ?? ''),
    custom_nodes: String(raw.custom_nodes ?? ''),
    custom_groups: Array.isArray(raw.custom_groups)
      ? raw.custom_groups.map((g: any) => ({
          name: String(g.name ?? ''),
          type: String(g.type ?? 'select'),
          members: Array.isArray(g.members) ? g.members.map((m: any) => String(m)) : [],
        }))
      : [],
    disabled_groups: Array.isArray(raw.disabled_groups)
      ? raw.disabled_groups.map(String)
      : [],
  }
}

// selectedToDisabled returns the catalog groups that are NOT checked, preserving
// catalog order — this is what gets persisted as disabled_groups.
export function selectedToDisabled(allGroups: string[], checked: Set<string>): string[] {
  return allGroups.filter((g) => !checked.has(g))
}

function customRulesToText(rules: CustomRule[]): string {
  // Each line: TYPE,VALUE,policy  (match already holds "TYPE,VALUE")
  return rules.map((r) => `${r.match},${r.policy}`).join('\n')
}

function textToCustomRules(text: string): CustomRule[] {
  const out: CustomRule[] = []
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) continue
    const parts = t.split(',')
    if (parts.length < 3) continue
    const policy = parts[parts.length - 1].trim()
    const match = parts.slice(0, parts.length - 1).map((p) => p.trim()).join(',')
    out.push({ match, policy })
  }
  return out
}

function customGroupsToText(groups: CustomGroupModel[]): string {
  return groups.map((g) => `${g.name} = ${g.type}, ${g.members.join(', ')}`).join('\n')
}

function textToCustomGroups(text: string): CustomGroupModel[] {
  const out: CustomGroupModel[] = []
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (!t) continue
    const eq = t.indexOf('=')
    if (eq < 0) continue
    const name = t.slice(0, eq).trim()
    const parts = t.slice(eq + 1).split(',').map((p) => p.trim()).filter(Boolean)
    if (!name || parts.length < 2) continue // need a type + at least one member
    out.push({ name, type: parts[0], members: parts.slice(1) })
  }
  return out
}

export default function TemplatesTab() {
  const { t: tr } = useTranslation()
  const toast = useUI((s) => s.toast)
  const qc = useQueryClient()

  const tplQ = useQuery({ queryKey: ['subgen-templates'], queryFn: listSubgenTemplates })

  const invalidate = () => qc.invalidateQueries({ queryKey: ['subgen-templates'] })

  const remove = useMutation({
    mutationFn: deleteSubgenTemplate,
    onSuccess: invalidate,
    onError: (e: any) => toast('error', String(e?.message ?? e)),
  })

  // editor state: either editing an existing custom template (id set) or
  // creating a new one (id null). `seed` provides the prefill rules.
  const [editing, setEditing] = useState<{ id: number | null; name: string; rules: string } | null>(null)
  const [removeTarget, setRemoveTarget] = useState<SubgenTemplate | null>(null)

  const templates = tplQ.data ?? []

  const openNew = () => setEditing({ id: null, name: '', rules: '{}' })
  const openEdit = (t: SubgenTemplate) => setEditing({ id: t.id, name: t.name, rules: t.rules_json })
  const openClone = (t: SubgenTemplate) =>
    setEditing({ id: null, name: `${t.name} copy`, rules: t.rules_json })

  if (tplQ.isError) {
    return (
      <div className="text-err text-sm">
        {tr('subgen.templates.load_error', 'Failed to load templates: {{message}}', {
          message: (tplQ.error as Error).message,
        })}
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {tr('subgen.templates.description', 'Templates describe how nodes map to policies and which rule-sets to include. Built-in templates are read-only — clone one to customize.')}
        </p>
        <Button size="sm" onClick={openNew}>
          <Plus className="h-3.5 w-3.5 mr-1" /> {tr('subgen.templates.new', 'New template')}
        </Button>
      </div>

      <Table>
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead>{tr('subgen.templates.name', 'Name')}</TableHead>
            <TableHead>{tr('subgen.templates.type', 'Type')}</TableHead>
            <TableHead className="text-right">{tr('admin.actions', 'Actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {templates.map((t) => (
            <TableRow key={t.id}>
              <TableCell className="font-mono">{t.name}</TableCell>
              <TableCell>
                {t.builtin
                  ? <Pill kind="neutral">{tr('subgen.templates.builtin_pill', 'built-in')}</Pill>
                  : <Pill kind="neutral">{tr('subgen.templates.custom_pill', 'custom')}</Pill>}
              </TableCell>
              <TableCell className="text-right whitespace-nowrap">
                {t.builtin ? (
                  <Button variant="outline" size="xs"
                    onClick={() => openClone(t)}>
                    <CopyIcon className="h-3.5 w-3.5 mr-1" /> {tr('subgen.templates.clone', 'Clone')}
                  </Button>
                ) : (
                  <>
                    <Button variant="outline" size="xs" className="mr-1"
                      onClick={() => openEdit(t)}>
                      <Pencil className="h-3.5 w-3.5 mr-1" /> {tr('subgen.templates.edit_action', 'Edit')}
                    </Button>
                    <Button variant="ghost" size="xs" className="w-7 p-0"
                      disabled={remove.isPending}
                      onClick={() => setRemoveTarget(t)}
                      aria-label={tr('subgen.templates.delete_aria', 'delete')}>
                      <Trash2 className="h-3.5 w-3.5 text-destructive" />
                    </Button>
                  </>
                )}
              </TableCell>
            </TableRow>
          ))}
          {templates.length === 0 && (
            <TableEmpty colSpan={3}>{tr('subgen.empty.templates', 'No templates yet.')}</TableEmpty>
          )}
        </TableBody>
      </Table>

      {editing && (
        <TemplateEditor
          key={editing.id ?? 'new'}
          editing={editing}
          onClose={() => setEditing(null)}
          onSaved={() => { invalidate(); setEditing(null) }}
        />
      )}

      <ConfirmDialog
        open={removeTarget != null}
        onOpenChange={(open) => { if (!open) setRemoveTarget(null) }}
        title={tr('subgen.delete_template')}
        description={tr('subgen.delete_template_confirm', { name: removeTarget?.name ?? '' })}
        onConfirm={() => { if (removeTarget) remove.mutate(removeTarget.id) }}
      />
    </div>
  )
}

// ── Template editor ──────────────────────────────────────────────────────────

type PreviewTarget = 'surge' | 'shadowrocket' | 'clash'

export function TemplateEditor({
  editing, onClose, onSaved,
}: {
  editing: { id: number | null; name: string; rules: string }
  onClose: () => void
  onSaved: () => void
}) {
  const { t } = useTranslation()
  const toast = useUI((s) => s.toast)

  const initial = parseRules(editing.rules)
  const [name, setName] = useState(editing.name)
  const [mode, setMode] = useState<'form' | 'raw'>('form')

  const oixGroupsQ = useQuery({ queryKey: ['subgen-oix-groups'], queryFn: listSubgenOixGroups })
  const oixGroups = oixGroupsQ.data ?? []
  // Source of truth = the DISABLED (unchecked) set, lazily initialized once from
  // the template's disabled_groups. A checkbox is checked iff its group is NOT in
  // this set. (Storing disabled — not checked — avoids re-deriving from the
  // unstable `initial` object on every render.)
  const [disabledGroups, setDisabledGroups] = useState<Set<string>>(
    () => new Set(initial.disabled_groups),
  )
  const toggleGroup = (name: string) =>
    setDisabledGroups((prev) => {
      const next = new Set(prev)
      if (next.has(name)) next.delete(name) // check it (include)
      else next.add(name) // uncheck it (exclude)
      return next
    })
  const checkAllGroups = () => setDisabledGroups(new Set())
  const clearAllGroups = () => setDisabledGroups(new Set(oixGroups))

  const [dnsMode, setDnsMode] = useState(initial.dns_mode)
  const [customText, setCustomText] = useState(customRulesToText(initial.custom_rules))
  const [final, setFinal] = useState<string>(initial.final)
  const [includeAutoSelect, setIncludeAutoSelect] = useState(initial.include_auto_select)
  const [general, setGeneral] = useState(initial.general)
  const [mitm, setMitm] = useState(initial.mitm)
  const [urlRewrite, setUrlRewrite] = useState(initial.url_rewrite)
  const [clashGeneral, setClashGeneral] = useState(initial.clash_general)
  const [customNodes, setCustomNodes] = useState(initial.custom_nodes)
  const [customGroupsText, setCustomGroupsText] = useState(customGroupsToText(initial.custom_groups))
  const [rawJson, setRawJson] = useState('')

  const buildModel = (): RulesModel => ({
    dns_mode: dnsMode,
    categories: [],
    custom_rules: textToCustomRules(customText),
    final,
    include_auto_select: includeAutoSelect,
    general,
    mitm,
    url_rewrite: urlRewrite,
    clash_general: clashGeneral,
    custom_nodes: customNodes,
    custom_groups: textToCustomGroups(customGroupsText),
    disabled_groups: oixGroups.length
      ? selectedToDisabled(oixGroups, new Set(oixGroups.filter((g) => !disabledGroups.has(g))))
      : [...disabledGroups],
  })

  // The rules_json we save and preview: the raw text in raw mode, otherwise the
  // form serialized. As a plain string it stays referentially stable across
  // renders when nothing changed, so it's safe as an effect dependency.
  const rules = mode === 'raw' ? rawJson : JSON.stringify(buildModel())

  const switchToRaw = () => {
    setRawJson(JSON.stringify(buildModel(), null, 2))
    setMode('raw')
  }
  const switchToForm = () => {
    // Re-read whatever's in the raw box back into the form. Invalid JSON falls
    // back to an empty model (parseRules swallows the parse error).
    const m = parseRules(rawJson)
    setDnsMode(m.dns_mode)
    setDisabledGroups(new Set(m.disabled_groups))
    setCustomText(customRulesToText(m.custom_rules))
    setFinal(m.final)
    setIncludeAutoSelect(m.include_auto_select)
    setGeneral(m.general)
    setMitm(m.mitm)
    setUrlRewrite(m.url_rewrite)
    setClashGeneral(m.clash_general)
    setCustomNodes(m.custom_nodes)
    setCustomGroupsText(customGroupsToText(m.custom_groups))
    setMode('form')
  }

  // ── live preview ───────────────────────────────────────────────────────────
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget>('surge')
  const [previewText, setPreviewText] = useState('')
  const [previewErr, setPreviewErr] = useState<string | null>(null)
  const [previewing, setPreviewing] = useState(false)

  useEffect(() => {
    const ctrl = new AbortController()
    // Debounce so each keystroke in raw mode doesn't fire a request.
    const handle = setTimeout(() => {
      setPreviewing(true)
      previewSubgenTemplate(rules, previewTarget, { signal: ctrl.signal })
        .then((txt) => { setPreviewText(txt); setPreviewErr(null) })
        .catch((e) => { if (!ctrl.signal.aborted) setPreviewErr(String(e?.message ?? e)) })
        .finally(() => { if (!ctrl.signal.aborted) setPreviewing(false) })
    }, 400)
    return () => { ctrl.abort(); clearTimeout(handle) }
  }, [rules, previewTarget])

  const save = useMutation({
    mutationFn: () =>
      editing.id == null
        ? createSubgenTemplate(name.trim(), rules)
        : updateSubgenTemplate(editing.id, name.trim(), rules),
    onSuccess: () => { toast('success', t('subgen.templates.saved_toast', 'Template saved')); onSaved() },
    onError: (e: any) => toast('error', String(e?.message ?? e)),
  })

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-w-4xl max-h-[80vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing.id == null ? t('subgen.templates.new', 'New template') : t('subgen.templates.edit', 'Edit template')}</DialogTitle>
        </DialogHeader>

        <div className="grid gap-4 md:grid-cols-2">
          {/* ── editor column ─────────────────────────────────────────────── */}
          <div className="min-h-0 overflow-y-auto space-y-4 pr-1">
            <div>
              <Label className="text-xs">{t('subgen.templates.name', 'Name')}</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} className="h-8 mt-1" />
            </div>

            <div className="inline-flex rounded-md border bg-sunken/30 p-0.5 text-xs">
              <button type="button"
                onClick={() => { if (mode !== 'form') switchToForm() }}
                className={`px-3 h-7 rounded ${mode === 'form' ? 'bg-background shadow-sm' : 'text-muted-foreground'}`}>
                {t('subgen.templates.mode_form', 'Form')}
              </button>
              <button type="button"
                onClick={() => { if (mode !== 'raw') switchToRaw() }}
                className={`px-3 h-7 rounded ${mode === 'raw' ? 'bg-background shadow-sm' : 'text-muted-foreground'}`}>
                {t('subgen.templates.mode_raw', 'Raw JSON')}
              </button>
            </div>

            {mode === 'form' ? (
              <>
                <div>
                  <Label htmlFor="subgen-dns-mode" className="text-xs">{t('subgen.templates.dns_mode', 'DNS mode')}</Label>
                  <select id="subgen-dns-mode" value={dnsMode} onChange={(e) => setDnsMode(e.target.value)}
                    className="mt-1 w-full rounded-md border bg-background px-2 py-1.5 text-sm">
                    <option value="private">{t('subgen.templates.dns_mode_private', 'Private defaults + reviewed domestic exceptions')}</option>
                    <option value="rule-aware">{t('subgen.templates.dns_mode_rule_aware', 'Rule-aware / domain-first (Surge + Mihomo)')}</option>
                  </select>
                  <p className="text-fg-dim text-2xs mt-1">
                    {dnsMode === 'rule-aware'
                      ? t('subgen.templates.dns_rule_aware_warning', 'Opt-in: Surge skips DNS lookups for IP/GEOIP rule matching; unlisted domains default to proxy. Application-initiated DNS can still use domestic DoH. Mihomo uses its native DIRECT resolver. Not a strict DNS-leak mode; ShadowRocket is unsupported.')
                      : t('subgen.templates.dns_private_desc', 'Keeps existing private DNS defaults. Complex custom process/group rules can disable automatic domestic exceptions.')}
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <Label className="text-xs">{t('subgen.templates.proxy_groups', 'Proxy groups')}</Label>
                    <button type="button" onClick={checkAllGroups}
                      className="ml-auto text-2xs text-fg-dim hover:text-fg underline">{t('subgen.templates.select_all_groups', 'Select all')}</button>
                    <button type="button" onClick={clearAllGroups}
                      className="text-2xs text-fg-dim hover:text-fg underline">{t('subgen.templates.clear_groups', 'Clear')}</button>
                  </div>
                  <p className="text-fg-dim text-2xs mt-0.5 mb-2">
                    {t('subgen.templates.groups_description', 'Checked service groups (and their rules) are included in the generated config. Core groups (Proxy / Domestic / Others / Auto) are always present.')}
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {oixGroups.map((name) => (
                      <label key={name} className="flex items-center gap-2 text-sm rounded-md border bg-sunken/30 px-2 py-1">
                        <input type="checkbox" checked={!disabledGroups.has(name)}
                          onChange={() => toggleGroup(name)} aria-label={`group ${name}`} />
                        <span className="font-mono">{name}</span>
                      </label>
                    ))}
                    {oixGroups.length === 0 && (
                      <div className="text-fg-dim text-xs">{t('subgen.templates.no_groups', 'No groups defined.')}</div>
                    )}
                  </div>
                </div>

                <div>
                  <Label className="text-xs">{t('subgen.templates.custom_rules_label', 'Custom rules')}</Label>
                  <p className="text-fg-dim text-2xs mt-0.5 mb-1">
                    {t('subgen.templates.custom_rules_desc_pre', 'One')} <code>TYPE,VALUE,policy</code>{' '}
                    {t('subgen.templates.custom_rules_desc_post', 'per line (e.g.')} <code>DOMAIN-SUFFIX,example.com,DIRECT</code>).
                  </p>
                  <textarea
                    value={customText}
                    onChange={(e) => setCustomText(e.target.value)}
                    rows={5}
                    spellCheck={false}
                    className="w-full px-2 py-1.5 rounded-md border bg-background text-xs font-mono"
                    placeholder="DOMAIN-SUFFIX,example.com,DIRECT"
                  />
                </div>

                <div>
                  <Label className="text-xs">[General]</Label>
                  <p className="text-fg-dim text-2xs mt-0.5 mb-1">
                    {t('subgen.templates.raw_surge_prefix', 'Raw Surge')} <code>[General]</code>{' '}
                    {t('subgen.templates.general_desc_mid', 'overrides by key. Leave empty for private default DNS, reviewed domestic exceptions, and UDP rejection.')}
                  </p>
                  <textarea
                    value={general}
                    onChange={(e) => setGeneral(e.target.value)}
                    rows={4}
                    spellCheck={false}
                    className="w-full px-2 py-1.5 rounded-md border bg-background text-xs font-mono"
                    placeholder="loglevel = notify"
                  />
                </div>

                <div>
                  <Label className="text-xs">[MITM]</Label>
                  <p className="text-fg-dim text-2xs mt-0.5 mb-1">
                    {t('subgen.templates.raw_surge_prefix', 'Raw Surge')} <code>[MITM]</code>{' '}
                    {t('subgen.templates.mitm_desc_post', 'directives. Leave empty to omit the section.')}
                  </p>
                  <textarea
                    value={mitm}
                    onChange={(e) => setMitm(e.target.value)}
                    rows={3}
                    spellCheck={false}
                    className="w-full px-2 py-1.5 rounded-md border bg-background text-xs font-mono"
                    placeholder="hostname = *.googlevideo.com"
                  />
                </div>

                <div>
                  <Label className="text-xs">[URL Rewrite]</Label>
                  <p className="text-fg-dim text-2xs mt-0.5 mb-1">
                    {t('subgen.templates.raw_surge_prefix', 'Raw Surge')} <code>[URL Rewrite]</code>{' '}
                    {t('subgen.templates.url_rewrite_desc_post', 'lines (Surge / ShadowRocket only; Clash ignores). Leave empty to omit.')}
                  </p>
                  <textarea
                    value={urlRewrite}
                    onChange={(e) => setUrlRewrite(e.target.value)}
                    rows={3}
                    spellCheck={false}
                    className="w-full px-2 py-1.5 rounded-md border bg-background text-xs font-mono"
                    placeholder="^https://example.com/x $1 header"
                  />
                </div>

                <div>
                  <Label className="text-xs">[Clash] general</Label>
                  <p className="text-fg-dim text-2xs mt-0.5 mb-1">
                    {t('subgen.templates.clash_general_desc_pre', 'Raw Clash YAML top-level keys (')}<code>dns</code>, <code>mode</code>
                    {t('subgen.templates.clash_general_desc_mid', '…); mappings merge recursively, arrays replace. Leave empty to retain safe defaults.')}
                  </p>
                  <textarea
                    value={clashGeneral}
                    onChange={(e) => setClashGeneral(e.target.value)}
                    rows={4}
                    spellCheck={false}
                    className="w-full px-2 py-1.5 rounded-md border bg-background text-xs font-mono"
                    placeholder="mode: rule"
                  />
                </div>

                <div>
                  <Label className="text-xs">{t('subgen.templates.custom_nodes_label', 'Custom nodes (share links)')}</Label>
                  <p className="text-fg-dim text-2xs mt-0.5 mb-1">
                    {t('subgen.templates.custom_nodes_desc_pre', 'One proxy share link per line (')}<code>vless://</code>, <code>ss://</code>, <code>vmess://</code>, <code>trojan://</code>, <code>hysteria2://</code>, <code>tuic://</code>, <code>anytls://</code>, <code>wg://</code>, <code>wireguard://</code>
                    {t('subgen.templates.custom_nodes_desc_mid', '). The name after')} <code>#</code>{' '}
                    {t('subgen.templates.custom_nodes_desc_post', 'becomes the node name; parsed nodes appear in the preview.')}
                  </p>
                  <textarea
                    value={customNodes}
                    onChange={(e) => setCustomNodes(e.target.value)}
                    rows={4}
                    spellCheck={false}
                    className="w-full px-2 py-1.5 rounded-md border bg-background text-xs font-mono"
                    placeholder="vless://uuid@host:443?security=reality&pbk=...#🇺🇸 US"
                  />
                </div>

                <div>
                  <Label className="text-xs">{t('subgen.templates.custom_groups_label', 'Custom groups')}</Label>
                  <p className="text-fg-dim text-2xs mt-0.5 mb-1">
                    {t('subgen.templates.custom_groups_desc_1', 'One group per line:')} <code>Name = type, member1, member2</code>{' '}
                    {t('subgen.templates.custom_groups_desc_2', '(type = select or url-test). Members are free text (node names, PROXY/DIRECT/REJECT,')} <code>DEVICE:Name</code>{' '}
                    {t('subgen.templates.custom_groups_desc_3', 'for Surge Ponte, or other group names). Use')} <code>{'{{NODES}}'}</code>{' '}
                    {t('subgen.templates.custom_groups_desc_4', 'as a member to include all selected proxy nodes (e.g.')} <code>All = select, {'{{NODES}}'}, DIRECT</code>
                    {t('subgen.templates.custom_groups_desc_5', '). Target a group from a custom rule.')} <code>DEVICE:</code>{' '}
                    {t('subgen.templates.custom_groups_desc_6', 'members render only for Surge.')}
                  </p>
                  <textarea
                    value={customGroupsText}
                    onChange={(e) => setCustomGroupsText(e.target.value)}
                    rows={3}
                    spellCheck={false}
                    className="w-full px-2 py-1.5 rounded-md border bg-background text-xs font-mono"
                    placeholder="Home = select, DEVICE:HomeMac, DIRECT"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={includeAutoSelect}
                      onChange={(e) => setIncludeAutoSelect(e.target.checked)} />
                    {t('subgen.templates.include_auto_select', 'Include auto-select group')}
                  </label>
                  <div className="flex items-center gap-2 text-sm">
                    <span>{t('subgen.templates.final_label', 'Final')}</span>
                    <select value={final} onChange={(e) => setFinal(e.target.value)}
                      className="h-7 px-1.5 rounded border bg-background text-2xs">
                      {POLICIES.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </div>
                </div>
              </>
            ) : (
              <div>
                <Label className="text-xs">rules_json</Label>
                <p className="text-fg-dim text-2xs mt-0.5 mb-1">
                  {t('subgen.templates.rules_json_desc', 'Edit the raw template spec. Switching back to Form re-reads this JSON.')}
                </p>
                <textarea
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                  rows={20}
                  spellCheck={false}
                  className="w-full px-2 py-1.5 rounded-md border bg-background text-2xs font-mono"
                />
              </div>
            )}
          </div>

          {/* ── preview column ────────────────────────────────────────────── */}
          <div className="flex flex-col min-h-0 overflow-y-auto min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <Label className="text-xs">{t('subgen.templates.preview_label', 'Preview')}</Label>
              <select value={previewTarget} onChange={(e) => setPreviewTarget(e.target.value as PreviewTarget)}
                className="h-7 px-1.5 rounded border bg-background text-2xs">
                <option value="surge">surge</option>
                <option value="shadowrocket">shadowrocket</option>
                <option value="clash">clash</option>
              </select>
              {previewing && <span className="text-fg-dim text-2xs">{t('subgen.templates.rendering', 'rendering…')}</span>}
            </div>
            {previewErr ? (
              <pre className="flex-1 overflow-auto rounded-md border bg-sunken/30 p-2 text-2xs font-mono text-err whitespace-pre-wrap break-all">{previewErr}</pre>
            ) : (
              <pre className="flex-1 overflow-auto rounded-md border bg-sunken/30 p-2 text-2xs font-mono whitespace-pre">{previewText}</pre>
            )}
            <p className="text-fg-dim text-2xs mt-1">
              {t('subgen.templates.preview_hint', "Preview uses two sample nodes (🇺🇸 / 🇭🇰) — your subscription's real nodes are substituted at fetch time.")}
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
          <Button size="sm" disabled={!name.trim() || save.isPending}
            onClick={() => save.mutate()}>{t('admin.save', 'Save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
