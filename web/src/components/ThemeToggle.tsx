import { Moon, Sun, Laptop, Check } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useUI, type AccentColor } from '@/store/ui'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

const ACCENTS: { id: AccentColor; labelKey: string; fallback: string; hsl: string }[] = [
  { id: 'cobalt',  labelKey: 'theme.accent.cobalt',  fallback: 'Cobalt',  hsl: 'hsl(217 91% 58%)' },
  { id: 'emerald', labelKey: 'theme.accent.emerald', fallback: 'Emerald', hsl: 'hsl(158 68% 46%)' },
  { id: 'violet',  labelKey: 'theme.accent.violet',  fallback: 'Violet',  hsl: 'hsl(263 80% 64%)' },
  { id: 'cyan',    labelKey: 'theme.accent.cyan',    fallback: 'Cyan',    hsl: 'hsl(192 88% 48%)' },
  { id: 'amber',   labelKey: 'theme.accent.amber',   fallback: 'Amber',   hsl: 'hsl(36 92% 52%)' },
]

export function ThemeToggle() {
  const { t } = useTranslation()
  const { themeMode, accentColor, setTheme, setAccentColor } = useUI()
  const Icon = themeMode === 'dark' ? Moon : themeMode === 'light' ? Sun : Laptop

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={t('theme.label', 'Theme')} className="h-8 w-8">
          <Icon className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={() => setTheme('light')}>
          <Sun className="mr-2 h-4 w-4" />
          <span className="flex-1">{t('theme.light', 'Light')}</span>
          {themeMode === 'light' && <Check className="h-3.5 w-3.5 text-primary" />}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setTheme('dark')}>
          <Moon className="mr-2 h-4 w-4" />
          <span className="flex-1">{t('theme.dark', 'Dark')}</span>
          {themeMode === 'dark' && <Check className="h-3.5 w-3.5 text-primary" />}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setTheme('system')}>
          <Laptop className="mr-2 h-4 w-4" />
          <span className="flex-1">{t('theme.system', 'System')}</span>
          {themeMode === 'system' && <Check className="h-3.5 w-3.5 text-primary" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-2xs font-normal text-fg-dim uppercase tracking-[0.06em] py-1">
          {t('theme.accent.label', 'Accent')}
        </DropdownMenuLabel>
        <div className="flex items-center justify-between px-2 py-1.5">
          {ACCENTS.map((a) => {
            const active = accentColor === a.id
            return (
              <button
                key={a.id}
                type="button"
                title={t(a.labelKey, a.fallback)}
                aria-label={t(a.labelKey, a.fallback)}
                onClick={() => setAccentColor(a.id)}
                className={cn(
                  'h-5 w-5 rounded-full grid place-items-center transition-transform hover:scale-110',
                  active && 'ring-2 ring-foreground ring-offset-2 ring-offset-popover scale-105',
                )}
                style={{ backgroundColor: a.hsl }}
              />
            )
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
