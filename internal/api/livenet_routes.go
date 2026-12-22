package api

import (
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"github.com/hg-claw/Shepherd/internal/auth"
	"github.com/hg-claw/Shepherd/internal/livenet"
)

const (
	wsLivePingPeriod   = 30 * time.Second
	wsLivePongWait     = 90 * time.Second
	wsLiveWriteTimeout = 5 * time.Second
)

type LiveNetAPI struct {
	Hub *livenet.Hub
}

var liveNetUpgrader = websocket.Upgrader{
	ReadBufferSize: 1024, WriteBufferSize: 4 * 1024,
	CheckOrigin: func(*http.Request) bool { return true },
}

// wsLiveConn adapts *websocket.Conn to livenet.Conn with a write deadline so a
// stalled browser can't block the hub indefinitely. On write failure it closes
// the underlying socket so the handler's ReadMessage loop unblocks and frees
// its goroutine and connection slot.
type wsLiveConn struct {
	mu   sync.Mutex
	conn *websocket.Conn
}

func (c *wsLiveConn) WriteJSON(v any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(wsLiveWriteTimeout))
	err := c.conn.WriteJSON(v)
	if err != nil {
		_ = c.conn.Close()
	}
	return err
}

func (c *wsLiveConn) WritePing() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(wsLiveWriteTimeout))
	err := c.conn.WriteMessage(websocket.PingMessage, nil)
	if err != nil {
		_ = c.conn.Close()
	}
	return err
}

// runLiveWSReadLoop installs a pong-refreshed read deadline and periodic pings
// so silently dropped clients (mobile sleep, NAT idle timeout) are reaped
// promptly instead of leaking goroutines and connection slots.
func runLiveWSReadLoop(conn *websocket.Conn, wc *wsLiveConn) {
	_ = conn.SetReadDeadline(time.Now().Add(wsLivePongWait))
	conn.SetPongHandler(func(string) error {
		_ = conn.SetReadDeadline(time.Now().Add(wsLivePongWait))
		return nil
	})
	done := make(chan struct{})
	defer close(done)
	go func() {
		t := time.NewTicker(wsLivePingPeriod)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				if err := wc.WritePing(); err != nil {
					return
				}
			}
		}
	}()
	for {
		if _, _, err := conn.ReadMessage(); err != nil {
			return
		}
		_ = conn.SetReadDeadline(time.Now().Add(wsLivePongWait))
	}
}

// AttachWS streams ~1s live throughput for one server to an admin browser.
func (a *LiveNetAPI) AttachWS(w http.ResponseWriter, r *http.Request) {
	if _, ok := auth.AdminFromContext(r.Context()); !ok {
		writeError(w, http.StatusUnauthorized, "unauth")
		return
	}
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		writeError(w, 400, "bad id")
		return
	}
	conn, err := liveNetUpgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer func() { _ = conn.Close() }()
	wsConn := &wsLiveConn{conn: conn}
	// Hub.Attach already replays the per-server ring (including the latest
	// sample), so we do not push Latest a second time.
	detach := a.Hub.Attach(id, wsConn)
	defer detach()
	runLiveWSReadLoop(conn, wsConn)
}
