import React from 'react'
import { View, Text } from 'react-native'
import { useTheme } from '@/theme'
import type { MetricChannel } from './MetricBar'

type Tone = 'ok' | 'warn' | 'err'

// DStatus-inspired KPI / Gauge card: bg-elev, border, radius-lg, optional
// bottom progress bar for percentage gauges (CPU / Memory / Disk).
export function Kpi({
  label,
  value,
  sub,
  tone,
  channel,
  progress,
}: {
  label: string
  value: React.ReactNode
  sub?: React.ReactNode
  tone?: Tone
  channel?: MetricChannel
  progress?: number | null
}) {
  const t = useTheme()
  const channelColor =
    channel === 'cpu' ? t.metricCpu
    : channel === 'mem' ? t.metricMem
    : channel === 'disk' ? t.metricDisk
    : channel === 'traffic' ? t.metricTraffic
    : t.primary
  const tc = tone === 'ok' ? t.ok : tone === 'warn' ? t.warn : tone === 'err' ? t.err : t.text
  const barColor = tone === 'err' ? t.err : tone === 'warn' ? t.warn : channelColor
  const pctWidth = progress == null ? null : Math.min(100, Math.max(0, progress))
  return (
    <View style={{
      backgroundColor: t.surface, borderWidth: 1, borderColor: t.border,
      borderRadius: t.radiusLg, paddingVertical: 12, paddingHorizontal: 13,
    }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <Text style={{ fontFamily: t.font(500), fontSize: 10.5, textTransform: 'uppercase', letterSpacing: 0.5, color: t.muted }}>
          {label}
        </Text>
        {channel ? (
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: barColor }} />
        ) : null}
      </View>
      <Text style={{ fontFamily: t.mono(500), fontSize: 25, lineHeight: 28, marginTop: 6, letterSpacing: -0.26, color: tc }}>
        {value}
      </Text>
      {pctWidth != null ? (
        <View style={{ height: 4, borderRadius: 2, backgroundColor: t.sunken, overflow: 'hidden', marginTop: 8 }}>
          <View style={{ width: `${pctWidth}%` as `${number}%`, height: 4, borderRadius: 2, backgroundColor: barColor }} />
        </View>
      ) : null}
      {sub != null && sub !== '' ? (
        <Text style={{ fontFamily: t.mono(), fontSize: 11, color: t.muted, marginTop: 6 }}>{sub}</Text>
      ) : null}
    </View>
  )
}
