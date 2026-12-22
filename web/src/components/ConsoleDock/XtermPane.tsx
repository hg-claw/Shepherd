import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import { consoleWSURL } from '@/api/console'
import { useConsoleTabs } from '@/store/consoleTabs'

interface Props {
  tabId: string
  sid: string
}

export function XtermPane({ tabId, sid }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const setStatus = useConsoleTabs((s) => s.setStatus)
  useEffect(() => {
    if (!ref.current) return
    const term = new Terminal({ convertEol: false, fontFamily: 'Menlo, monospace', fontSize: 13 })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(ref.current)
    fit.fit()

    let exited = false
    const ws = new WebSocket(consoleWSURL(sid))
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => {
      setStatus(tabId, 'open')
      ws.send(JSON.stringify({ op: 'resize', rows: term.rows, cols: term.cols }))
    }
    ws.onmessage = (ev: MessageEvent) => {
      if (typeof ev.data === 'string') {
        try {
          const m = JSON.parse(ev.data)
          if (m.op === 'exited') {
            exited = true
            setStatus(tabId, 'exited', m.code)
          }
        } catch {
          // ignore parse errors
        }
        return
      }
      term.write(new Uint8Array(ev.data as ArrayBuffer))
    }
    ws.onerror = () => {
      if (!exited) term.write('\r\n\x1b[31m[connection error]\x1b[0m\r\n')
    }
    ws.onclose = (ev) => {
      if (!exited) {
        exited = true
        term.write('\r\n\x1b[33m[connection closed]\x1b[0m\r\n')
        setStatus(tabId, 'exited', ev.code)
      }
    }
    term.onData((d) => {
      if (ws.readyState === 1) ws.send(new TextEncoder().encode(d))
    })

    const ro = new ResizeObserver(() => {
      const el = ref.current
      if (!el || el.clientWidth === 0 || el.clientHeight === 0) return
      fit.fit()
      if (ws.readyState === 1) {
        ws.send(JSON.stringify({ op: 'resize', rows: term.rows, cols: term.cols }))
      }
    })
    ro.observe(ref.current)

    return () => {
      exited = true
      ws.onclose = null
      ws.onerror = null
      ws.close()
      term.dispose()
      ro.disconnect()
    }
  }, [tabId, sid, setStatus])

  return <div ref={ref} className="h-full w-full" />
}
