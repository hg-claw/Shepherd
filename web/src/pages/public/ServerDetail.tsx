import { Link, useParams } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { ArrowLeft } from 'lucide-react'
import { usePublicServers } from '@/api/public'
import { useWallLiveConnection } from '@/api/wallLive'
import { PublicServerDetailView } from '@/components/PublicServerDetailView'

export default function PublicServerDetail() {
  const { id: idStr } = useParams<{ id: string }>()
  const id = Number(idStr)
  const { t } = useTranslation()

  useWallLiveConnection()
  const wall = usePublicServers()
  const card = wall.data?.find((c) => c.id === id)

  if (wall.isLoading) return <div className="text-muted-foreground">{t('common.loading')}</div>
  if (wall.error || !card) {
    return (
      <div className="flex flex-col gap-3">
        <h1 className="text-title font-semibold m-0">{t('common.not_found', 'Not found')}</h1>
        <p className="text-muted-foreground">
          {t('public_detail.not_found', 'Host #{{id}} was not found.', { id })}
        </p>
        <div>
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            {t('common.back', 'Back')}
          </Link>
        </div>
      </div>
    )
  }

  return <PublicServerDetailView card={card} mode="page" />
}
