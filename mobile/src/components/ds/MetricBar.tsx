import React from 'react'
import { View, Text } from 'react-native'
import { useTheme } from '@/theme'
import { barKind } from './helpers'

export type MetricChannel = 'cpu' | 'mem' | 'disk' | 'traffic'

// DStatus-style channel-colored bar: CPU blue, Memory violet, Disk emerald,
// Traffic cyan, transitioning to warn (>=80%) and err (>=92%).
export function MetricBar({
  label,
  value,
  channel,
}: {
  label?: string
  value: number | null
  channel?: MetricChannel
}) {
  const t = useTheme()
  const v = value == null ? 0 : Math.min(100, Math.max(0, value))
  const kind = barKind(value)
  const channelColor =
    channel === 'cpu' ? t.metricCpu
    : channel === 'mem' ? t.metricMem
    : channel === 'disk' ? t.metricDisk
    : channel === 'traffic' ? t.metricTraffic
    : t.primary
  const fill = kind === 'err' ? t.err : kind === 'warn' ? t.warn : channelColor
  const valColor = kind === 'err' ? t.err : kind === 'warn' ? t.warn : t.muted
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
      {label ? (
        <Text style={{ fontFamily: t.mono(), fontSize: 10, width: 26, letterSpacing: 0.4, color: t.muted }}>{label}</Text>
      ) : null}
      <View style={{ flex: 1, height: 6, borderRadius: 3, backgroundColor: t.sunken, overflow: 'hidden' }}>
        <View style={{ width: `${v}%` as `${number}%`, height: 6, borderRadius: 3, backgroundColor: fill }} />
      </View>
      <Text style={{ fontFamily: t.mono(kind ? 600 : 400), fontSize: 11, width: 34, textAlign: 'right', color: valColor }}>
        {value == null ? '—' : `${Math.round(value)}%`}
      </Text>
    </View>
  )
}
