import { Suspense } from 'react'
import { Outlet, Link, useLocation } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Activity, Settings } from 'lucide-react'
import { ThemeToggle } from '@/components/ThemeToggle'
import { LangToggle } from '@/components/LangToggle'
import { cn } from '@/lib/utils'

export function PublicLayout() {
  const { t } = useTranslation()
  const loc = useLocation()
  const isHome = loc.pathname === '/'

  return (
    <div className="min-h-dvh flex flex-col bg-background text-foreground shep-canvas-glow">
      <header className="sticky top-0 z-30 h-12 border-b bg-elev/90 backdrop-blur-md">
        <div className="container flex h-12 items-center justify-between px-4 sm:px-6 gap-3">
          <Link to="/" className="flex items-center gap-2.5 shrink-0">
            <span className="grid place-items-center h-6 w-6 rounded-md bg-primary text-primary-foreground font-mono font-bold text-xs shadow-[0_0_12px_hsl(var(--glow-primary)/0.45)]">
              Sh
            </span>
            <span className="font-semibold tracking-tight text-sm">{t('app.name')}</span>
            <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full bg-sunken border px-2 py-0.5 font-mono text-2xs text-muted-foreground">
              <span className="h-1.5 w-1.5 rounded-full bg-ok shep-pulse" />
              status
            </span>
          </Link>

          <nav className="flex items-center gap-1">
            <Link
              to="/"
              className={cn(
                'inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-medium transition-colors',
                isHome
                  ? 'bg-sunken text-foreground border border-border'
                  : 'text-muted-foreground hover:text-foreground hover:bg-sunken/60',
              )}
            >
              <Activity className="h-3.5 w-3.5 text-primary" />
              <span>{t('wall.nav_home', 'Status')}</span>
            </Link>
            <Link
              to="/admin/dashboard"
              title={t('wall.nav_admin', 'Admin')}
              aria-label={t('wall.nav_admin', 'Admin')}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-sunken/60 transition-colors"
            >
              <Settings className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{t('wall.nav_admin', 'Admin')}</span>
            </Link>
            <span className="h-4 w-px bg-border mx-1" aria-hidden />
            <ThemeToggle />
            <LangToggle />
          </nav>
        </div>
      </header>
      <main className="container flex-1 px-4 sm:px-6 py-5 sm:py-6">
        <Suspense fallback={null}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  )
}
