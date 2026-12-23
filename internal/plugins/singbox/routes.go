package singbox

import "github.com/hg-claw/Shepherd/internal/plugins"

// registerRoutes wires all sing-box HTTP routes onto the provided mux.
// Called from Plugin.RegisterRoutes.
func registerRoutes(mux plugins.Mux, deps plugins.Deps) {
	// Inbound CRUD.
	mux.HandleFunc("POST /inbounds",        postInboundHandler(deps))
	mux.HandleFunc("GET /inbounds",         getInboundsHandler(deps))
	mux.HandleFunc("PATCH /inbounds/{id}",  patchInboundHandler(deps))
	mux.HandleFunc("DELETE /inbounds/{id}", deleteInboundHandler(deps))

	// WireGuard endpoint peers & keygen.
	mux.HandleFunc("POST /wg/keygen",                       postWGKeygenHandler())
	mux.HandleFunc("POST /snell-v6/lucky-psk",              postSnellV6LuckyPSKHandler())
	mux.HandleFunc("GET /wg-peers",                        getAllWGPeersHandler(deps))
	mux.HandleFunc("GET /inbounds/{id}/peers",             getInboundWGPeersHandler(deps))
	mux.HandleFunc("POST /inbounds/{id}/peers",            postInboundWGPeerHandler(deps))
	mux.HandleFunc("PATCH /inbounds/{id}/peers/{peer_id}", patchInboundWGPeerHandler(deps))
	mux.HandleFunc("DELETE /inbounds/{id}/peers/{peer_id}", deleteInboundWGPeerHandler(deps))

	// Certificate management.
	mux.HandleFunc("POST /certificates",           postCertHandler(deps))
	mux.HandleFunc("GET /certificates",            getCertsHandler(deps))
	mux.HandleFunc("DELETE /certificates/{id}",    deleteCertHandler(deps))
	mux.HandleFunc("POST /certificates/{id}/renew", postCertRenewHandler(deps))

	// Version management + server-level deploy.
	mux.HandleFunc("GET /versions",       getVersionsHandler(deps))
	mux.HandleFunc("PATCH /servers/{id}", patchSBServerVersionHandler(deps))

	// Traffic queries.
	mux.HandleFunc("GET /traffic",       trafficQueryHandler(deps.DB))
	mux.HandleFunc("GET /traffic/batch", trafficBatchQueryHandler(deps.DB))
}
