package httpserver

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"virtualprinter/server/internal/printing"
)

const testToken = "local-test-token-1234567890123456"

type harness struct {
	app    *Server
	http   *httptest.Server
	origin string
}

func startServer(t *testing.T, token string) *harness {
	t.Helper()
	endpoint := httptest.NewUnstartedServer(nil)
	origin := "http://" + endpoint.Listener.Addr().String()
	dist := t.TempDir()
	if err := os.WriteFile(filepath.Join(dist, "index.html"), []byte("<html>printer test</html>"), 0600); err != nil {
		t.Fatal(err)
	}
	app, err := New(Config{Addr: endpoint.Listener.Addr().String(), Dist: dist, AdminToken: token, AllowedOrigins: []string{origin}})
	if err != nil {
		endpoint.Listener.Close()
		t.Fatal(err)
	}
	endpoint.Config.Handler = app
	endpoint.Start()
	t.Cleanup(func() { app.Close(); endpoint.Close() })
	return &harness{app: app, http: endpoint, origin: origin}
}

func (h *harness) request(method, path, body, origin string, headers map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, h.origin+path, strings.NewReader(body))
	if origin != "" {
		r.Header.Set("Origin", origin)
	}
	if body != "" {
		r.Header.Set("Content-Type", "application/json")
	}
	for name, value := range headers {
		if name == "Host" {
			r.Host = value
		} else {
			r.Header.Set(name, value)
		}
	}
	w := httptest.NewRecorder()
	h.app.ServeHTTP(w, r)
	return w
}

func requireStatus(t *testing.T, got *httptest.ResponseRecorder, want int) {
	t.Helper()
	if got.Code != want {
		t.Fatalf("status %d, want %d: %s", got.Code, want, got.Body.String())
	}
}

func testPrintTask(id string) printing.Task {
	return printing.Task{TaskID: id, UserID: "viewer", Nickname: "测试观众", AvatarURL: "", Score: 90, Source: "mock", CreatedAt: time.Now().UnixMilli()}
}

func TestOriginAndHostProtection(t *testing.T) {
	h := startServer(t, "")
	for _, test := range []struct {
		name, method, path, body, origin, host string
		status                                 int
	}{
		{"read without origin", "GET", "/api/state", "", "", "", 200},
		{"same origin mutation", "POST", "/api/mock", `{"count":1}`, h.origin, "", 200},
		{"missing origin mutation", "POST", "/api/mock", `{"count":1}`, "", "", 403},
		{"foreign mutation", "POST", "/api/mock", `{"count":1}`, "https://attacker.invalid", "", 403},
		{"foreign read", "GET", "/api/state", "", "https://attacker.invalid", "", 403},
		{"null origin", "POST", "/api/mock", `{"count":1}`, "null", "", 403},
		{"rebound host read", "GET", "/api/state", "", "", "attacker.invalid", 403},
		{"rebound host mutation", "POST", "/api/mock", `{"count":1}`, h.origin, "attacker.invalid", 403},
		{"rebound host static", "GET", "/", "", "", "attacker.invalid", 403},
		{"local static", "GET", "/", "", "", "", 200},
	} {
		t.Run(test.name, func(t *testing.T) {
			headers := map[string]string{}
			if test.host != "" {
				headers["Host"] = test.host
			}
			requireStatus(t, h.request(test.method, test.path, test.body, test.origin, headers), test.status)
		})
	}
	if h.app.Engine.Snapshot().Stats.Accepted != 1 {
		t.Fatal("rejected requests changed queue")
	}
}

func TestAuthenticationSessionAndCookieTampering(t *testing.T) {
	h := startServer(t, testToken)
	requireStatus(t, h.request("GET", "/api/state", "", "", nil), 401)
	requireStatus(t, h.request("GET", "/api/state", "", "", map[string]string{"Authorization": "Bearer wrong"}), 401)
	requireStatus(t, h.request("GET", "/api/state", "", "", map[string]string{"Authorization": testToken}), 401)
	requireStatus(t, h.request("GET", "/api/state", "", "", map[string]string{"Authorization": "Basic " + testToken}), 401)
	requireStatus(t, h.request("GET", "/api/state", "", "", map[string]string{"Authorization": "Bearer " + testToken}), 200)
	requireStatus(t, h.request("POST", "/api/session", `{"token":"wrong"}`, h.origin, nil), 401)
	requireStatus(t, h.request("POST", "/api/session", `{"token":"`+testToken+`"}`, "https://attacker.invalid", nil), 403)
	w := h.request("POST", "/api/session", `{"token":"`+testToken+`"}`, h.origin, nil)
	requireStatus(t, w, 200)
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode || cookies[0].Path != "/" || cookies[0].Expires.Before(time.Now().Add(11*time.Hour)) {
		t.Fatalf("session cookie options: %+v", cookies)
	}
	if strings.Contains(cookies[0].Value, testToken) {
		t.Fatal("admin token exposed in cookie")
	}
	cookieHeader := cookies[0].Name + "=" + cookies[0].Value
	requireStatus(t, h.request("GET", "/api/state", "", "", map[string]string{"Cookie": cookieHeader}), 200)
	requireStatus(t, h.request("POST", "/api/mock", `{"count":1}`, h.origin, map[string]string{"Cookie": cookieHeader}), 200)
	requireStatus(t, h.request("GET", "/api/state", "", "", map[string]string{"Cookie": cookieHeader + "tampered"}), 401)
	// A correctly signed but expired session must still be rejected.
	expired := fmt.Sprint(time.Now().Add(-time.Minute).Unix())
	requireStatus(t, h.request("GET", "/api/state", "", "", map[string]string{"Cookie": "printer_session=" + expired + "." + h.app.mac(expired)}), 401)
	if strings.Contains(w.Body.String(), testToken) {
		t.Fatal("admin token exposed in response")
	}
}

func TestUnsafeConfigurationRejected(t *testing.T) {
	for _, cfg := range []Config{
		{Addr: "0.0.0.0:8080"},
		{Addr: "0.0.0.0:8080", AdminToken: testToken},
		{Addr: "0.0.0.0:8080", AllowedOrigins: []string{"https://printer.example"}},
		{Addr: "127.0.0.1:8080", AdminToken: "short"},
		{Addr: "127.0.0.1:8080", AllowedOrigins: []string{"https://example.com/path"}},
		{Addr: "127.0.0.1:8080", AllowedOrigins: []string{"https://user:pass@example.com"}},
		{Addr: "broken"},
	} {
		if s, err := New(cfg); err == nil {
			s.Close()
			t.Fatalf("unsafe config accepted: %+v", cfg)
		}
	}
	s, err := New(Config{Addr: "0.0.0.0:8080", AdminToken: testToken, AllowedOrigins: []string{"https://printer.example"}})
	if err != nil {
		t.Fatal(err)
	}
	s.Close()
}

func TestInputValidationAndDisabledDouyinCallback(t *testing.T) {
	h := startServer(t, "")
	requireStatus(t, h.request("POST", "/api/douyin/callback", `[]`, "", nil), 503)
	for _, test := range []struct {
		name, path, body string
		headers          map[string]string
		status           int
	}{
		{"empty batch", "/api/mock", `{"count":0}`, nil, 400},
		{"too many", "/api/mock", `{"count":101}`, nil, 400},
		{"fractional count", "/api/mock", `{"count":1.5}`, nil, 400},
		{"invalid priority", "/api/mock", `{"count":1,"priority":11}`, nil, 400},
		{"unknown field", "/api/mock", `{"count":1,"unexpected":true}`, nil, 400},
		{"trailing object", "/api/mock", `{"count":1} {}`, nil, 400},
		{"invalid json", "/api/mock", `{`, nil, 400},
		{"wrong media", "/api/mock", `{"count":1}`, map[string]string{"Content-Type": "text/plain"}, 415},
		{"oversized", "/api/tasks", `{"task":{"taskId":"` + strings.Repeat("x", 70<<10) + `"}}`, nil, 400},
		{"unknown control", "/api/control", `{"action":"delete-all"}`, nil, 400},
		{"invalid speed", "/api/control", `{"action":"speed","value":0}`, nil, 400},
		{"invalid pause", "/api/control", `{"action":"pause","value":null}`, nil, 400},
	} {
		t.Run(test.name, func(t *testing.T) {
			requireStatus(t, h.request("POST", test.path, test.body, h.origin, test.headers), test.status)
		})
	}
	w := h.request("POST", "/api/tasks", `{"task":{"taskId":"invalid","userId":"a","nickname":"test","score":101,"source":"mock","createdAt":0}}`, h.origin, nil)
	requireStatus(t, w, 200)
	var result printing.Result
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || result.Accepted || result.Reason == "" {
		t.Fatalf("invalid task accepted: %s", w.Body.String())
	}
	if h.app.Engine.Snapshot().Stats.Accepted != 0 {
		t.Fatal("invalid requests inserted tasks")
	}
}

func TestQueueManagementOverHTTP(t *testing.T) {
	h := startServer(t, "")
	requireStatus(t, h.request("POST", "/api/control", `{"action":"capacity","value":2}`, h.origin, nil), 200)
	w := h.request("POST", "/api/mock", `{"count":3,"priority":4}`, h.origin, nil)
	requireStatus(t, w, 200)
	var results struct {
		Results []printing.Result `json:"results"`
	}
	if json.Unmarshal(w.Body.Bytes(), &results) != nil || len(results.Results) != 3 || !results.Results[0].Accepted || !results.Results[1].Accepted || results.Results[2].Accepted {
		t.Fatalf("batch response: %s", w.Body.String())
	}
	w = h.request("GET", "/api/state", "", "", nil)
	var s state
	if json.Unmarshal(w.Body.Bytes(), &s) != nil || s.Stats.Received != 3 || s.Stats.Accepted != 2 || s.Stats.Rejected != 1 || len(s.Waiting) != 2 || s.Waiting[0].Priority != 4 || s.Integration.DouyinConfigured {
		t.Fatalf("state response: %s", w.Body.String())
	}
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("private state can be cached")
	}
	requireStatus(t, h.request("POST", "/api/control", `{"action":"clear"}`, h.origin, nil), 200)
	if h.app.Engine.Snapshot().Stats.Cleared != 2 {
		t.Fatal("HTTP clear did not clear queue")
	}
	epoch := s.Epoch
	requireStatus(t, h.request("POST", "/api/control", `{"action":"reset"}`, h.origin, nil), 200)
	if current := h.app.Engine.Snapshot(); current.Epoch == epoch || current.Stats != (printing.Stats{}) {
		t.Fatal("HTTP reset did not replace epoch and counters")
	}
}

type socketMessage struct {
	Type       string         `json:"type"`
	State      printing.State `json:"state"`
	Lease      string         `json:"lease"`
	Code       string         `json:"code"`
	TaskID     string         `json:"taskId"`
	DispatchID string         `json:"dispatchId"`
	Accepted   bool           `json:"accepted"`
}

func (h *harness) connect(t *testing.T, role string) *websocket.Conn {
	t.Helper()
	headers := http.Header{"Origin": []string{h.origin}}
	if h.app.cfg.AdminToken != "" {
		headers.Set("Authorization", "Bearer "+h.app.cfg.AdminToken)
	}
	conn, resp, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(h.origin, "http")+"/ws?role="+role, headers)
	if err != nil {
		if resp != nil {
			body, _ := io.ReadAll(resp.Body)
			t.Fatalf("websocket: %v, %s", err, body)
		}
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	return conn
}

func readUntil(t *testing.T, conn *websocket.Conn, match func(socketMessage) bool) socketMessage {
	t.Helper()
	conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for i := 0; i < 100; i++ {
		var msg socketMessage
		if err := conn.ReadJSON(&msg); err != nil {
			t.Fatalf("read websocket: %v", err)
		}
		if match(msg) {
			return msg
		}
	}
	t.Fatal("matching websocket message not received")
	return socketMessage{}
}

func readState(t *testing.T, conn *websocket.Conn, test func(printing.State) bool) socketMessage {
	t.Helper()
	return readUntil(t, conn, func(msg socketMessage) bool { return msg.Type == "state" && test(msg.State) })
}

func writeComplete(t *testing.T, conn *websocket.Conn, msg socketMessage) {
	t.Helper()
	if msg.State.Active == nil {
		t.Fatal("no active job to complete")
	}
	if err := conn.WriteJSON(map[string]any{"type": "complete", "epoch": msg.State.Epoch, "dispatchId": msg.State.Active.DispatchID, "taskId": msg.State.Active.Task.TaskID, "lease": msg.Lease}); err != nil {
		t.Fatal(err)
	}
}

func TestWebSocketOriginAuthenticationAndRole(t *testing.T) {
	h := startServer(t, testToken)
	url := "ws" + strings.TrimPrefix(h.origin, "http") + "/ws?role=observer"
	for _, test := range []struct {
		name, origin, auth, url string
		status                  int
	}{
		{"missing origin", "", "Bearer " + testToken, url, 403},
		{"foreign origin", "https://attacker.invalid", "Bearer " + testToken, url, 403},
		{"missing auth", h.origin, "", url, 401},
		{"invalid role", h.origin, "Bearer " + testToken, strings.Replace(url, "observer", "admin", 1), 400},
	} {
		t.Run(test.name, func(t *testing.T) {
			headers := http.Header{}
			if test.origin != "" {
				headers.Set("Origin", test.origin)
			}
			if test.auth != "" {
				headers.Set("Authorization", test.auth)
			}
			conn, response, err := websocket.DefaultDialer.Dial(test.url, headers)
			if conn != nil {
				conn.Close()
			}
			if response != nil {
				defer response.Body.Close()
			}
			if err == nil || response == nil || response.StatusCode != test.status {
				t.Fatalf("got response %+v error %v, want %d", response, err, test.status)
			}
		})
	}
}

func TestWebSocketSinglePrinterObserverAndRecovery(t *testing.T) {
	h := startServer(t, "")
	h.app.Engine.Submit(testPrintTask("one"), 0, "")
	h.app.Engine.Submit(testPrintTask("two"), 0, "")
	observer := h.connect(t, "observer")
	readState(t, observer, func(s printing.State) bool { return len(s.Waiting) == 2 && !s.WorkerOnline })
	printer := h.connect(t, "printer")
	first := readState(t, printer, func(s printing.State) bool { return s.Active != nil && s.Active.Task.TaskID == "one" })
	if first.Lease == "" {
		t.Fatal("printer has no lease")
	}
	observed := readState(t, observer, func(s printing.State) bool { return s.WorkerOnline && s.Active != nil })
	if observed.Lease != "" {
		t.Fatal("observer received printer lease")
	}
	second := h.connect(t, "printer")
	rejected := readUntil(t, second, func(msg socketMessage) bool { return msg.Type == "error" })
	if rejected.Code != "worker_busy" {
		t.Fatalf("second printer not rejected: %+v", rejected)
	}
	// Even knowing the valid printer lease must not grant an observer authority.
	writeComplete(t, observer, first)
	// A valid progress frame acts as an ordering barrier on the printer connection.
	if err := printer.WriteJSON(map[string]any{"type": "progress", "epoch": first.State.Epoch, "dispatchId": first.State.Active.DispatchID, "lease": first.Lease, "phase": "printing", "progress": .5}); err != nil {
		t.Fatal(err)
	}
	readState(t, observer, func(s printing.State) bool { return s.Progress.Progress == .5 })
	if h.app.Engine.Snapshot().Stats.Completed != 0 {
		t.Fatal("observer completed a job")
	}
	printer.Close()
	disconnected := readState(t, observer, func(s printing.State) bool { return !s.WorkerOnline })
	if disconnected.State.Active == nil || disconnected.State.Active.DispatchID != first.State.Active.DispatchID || disconnected.State.Stats.Completed != 0 {
		t.Fatal("disconnect lost active task")
	}
	reconnected := h.connect(t, "printer")
	recovered := readState(t, reconnected, func(s printing.State) bool { return s.WorkerOnline && s.Active != nil })
	if recovered.Lease == first.Lease || recovered.State.Active.DispatchID != first.State.Active.DispatchID {
		t.Fatal("reconnect did not renew lease and preserve dispatch")
	}
	writeComplete(t, reconnected, first) // Old connection's lease is invalid.
	writeComplete(t, reconnected, recovered)
	ack := readUntil(t, reconnected, func(msg socketMessage) bool { return msg.Type == "ack" && msg.TaskID == "one" })
	if !ack.Accepted {
		t.Fatal("recovered completion rejected")
	}
	writeComplete(t, reconnected, recovered)
	ack = readUntil(t, reconnected, func(msg socketMessage) bool { return msg.Type == "ack" && msg.TaskID == "one" })
	if !ack.Accepted || h.app.Engine.Snapshot().Stats.Completed != 1 {
		t.Fatal("duplicate completion was not idempotent")
	}
	secondJob := readState(t, observer, func(s printing.State) bool {
		return s.Stats.Completed == 1 && s.Active != nil && s.Active.Task.TaskID == "two"
	})
	secondJob.Lease = recovered.Lease
	requireStatus(t, h.request("POST", "/api/control", `{"action":"reset"}`, h.origin, nil), 200)
	readState(t, reconnected, func(s printing.State) bool { return s.Epoch != first.State.Epoch })
	writeComplete(t, reconnected, secondJob)
	ack = readUntil(t, reconnected, func(msg socketMessage) bool { return msg.Type == "ack" && msg.TaskID == "two" })
	if ack.Accepted || h.app.Engine.Snapshot().Stats.Completed != 0 {
		t.Fatal("pre-reset completion accepted")
	}
}

func TestWebSocketConnectionLimitAndServerClose(t *testing.T) {
	h := startServer(t, "")
	connections := make([]*websocket.Conn, 0, 16)
	for i := 0; i < 16; i++ {
		conn := h.connect(t, "observer")
		readState(t, conn, func(printing.State) bool { return true })
		connections = append(connections, conn)
	}
	conn, response, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(h.origin, "http")+"/ws?role=observer", http.Header{"Origin": []string{h.origin}})
	if conn != nil {
		conn.Close()
	}
	if response != nil {
		defer response.Body.Close()
	}
	if err == nil || response == nil || response.StatusCode != 503 {
		t.Fatalf("connection limit not enforced: %v, %+v", err, response)
	}
	h.app.Close()
	for _, conn := range connections {
		conn.SetReadDeadline(time.Now().Add(3 * time.Second))
		for {
			if _, _, err := conn.ReadMessage(); err != nil {
				if netErr, ok := err.(interface{ Timeout() bool }); ok && netErr.Timeout() {
					t.Fatal("server close did not release websocket")
				}
				break
			}
		}
	}
}

func TestStaticOutputDoesNotExposeSourceOrDirectories(t *testing.T) {
	h := startServer(t, "")
	if err := os.Mkdir(filepath.Join(h.app.cfg.Dist, "assets"), 0700); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{"/assets/", "/go.mod", "/.env", "/server/internal/httpserver/server.go"} {
		requireStatus(t, h.request("GET", path, "", "", nil), 404)
	}
	w := h.request("GET", "/", "", "", nil)
	if !bytes.Contains(w.Body.Bytes(), []byte("printer test")) || w.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("static response: %s", w.Body.String())
	}
}
