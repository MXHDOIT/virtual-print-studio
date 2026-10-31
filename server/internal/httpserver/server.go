package httpserver

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"virtualprinter/server/internal/douyin"
	"virtualprinter/server/internal/printing"
)

type Config struct {
	Addr           string
	Dist           string
	AdminToken     string
	AllowedOrigins []string
	Douyin         douyin.Config
	RulesFile      string
}

func ConfigFromEnv() Config {
	c := Config{Addr: env("PRINTER_ADDR", "127.0.0.1:8080"), Dist: env("PRINTER_DIST", "../dist"), AdminToken: os.Getenv("PRINTER_ADMIN_TOKEN"), RulesFile: env("PRINTER_RULES_FILE", "data/interaction-rules.json"), Douyin: douyin.Config{
		Secret: os.Getenv("DOUYIN_CALLBACK_SECRET"), RoomID: os.Getenv("DOUYIN_ROOM_ID"), Keyword: env("DOUYIN_COMMENT_KEYWORD", "打印"),
		GiftSparkleID: os.Getenv("DOUYIN_GIFT_SPARKLE_ID"), GiftHaloID: os.Getenv("DOUYIN_GIFT_HALO_ID"), GiftCelebrationID: os.Getenv("DOUYIN_GIFT_CELEBRATION_ID"),
	}}
	if raw := os.Getenv("PRINTER_ALLOWED_ORIGINS"); raw != "" {
		for _, v := range strings.Split(raw, ",") {
			c.AllowedOrigins = append(c.AllowedOrigins, strings.TrimSpace(v))
		}
	}
	return c
}
func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

type Server struct {
	controlMu     sync.Mutex
	Engine        *printing.Engine
	cfg           Config
	origins       map[string]bool
	hosts         map[string]bool
	sessionKey    []byte
	mux           *http.ServeMux
	ctx           context.Context
	cancel        context.CancelFunc
	wg            sync.WaitGroup
	sockets       chan struct{}
	mockOrdinal   atomic.Uint64
	mockPrefix    string
	controlLimit  *limiter
	sessionLimit  *limiter
	callbackLimit *limiter
}

type limiter struct {
	mu                  sync.Mutex
	tokens, burst, rate float64
	last                time.Time
}

func newLimiter(burst, rate float64) *limiter {
	return &limiter{tokens: burst, burst: burst, rate: rate, last: time.Now()}
}
func (l *limiter) allow() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	l.tokens = min(l.burst, l.tokens+now.Sub(l.last).Seconds()*l.rate)
	l.last = now
	if l.tokens < 1 {
		return false
	}
	l.tokens--
	return true
}

func New(cfg Config) (*Server, error) {
	host, port, err := net.SplitHostPort(cfg.Addr)
	if err != nil {
		return nil, fmt.Errorf("PRINTER_ADDR 必须为 host:port: %w", err)
	}
	ip := net.ParseIP(host)
	local := host == "localhost" || (ip != nil && ip.IsLoopback())
	if !local && (len(cfg.AdminToken) < 24 || len(cfg.AllowedOrigins) == 0) {
		return nil, errors.New("非回环监听必须设置至少 24 字符的 PRINTER_ADMIN_TOKEN 和 PRINTER_ALLOWED_ORIGINS")
	}
	if cfg.AdminToken != "" && len(cfg.AdminToken) < 24 {
		return nil, errors.New("PRINTER_ADMIN_TOKEN 至少需要 24 字符")
	}
	if len(cfg.AllowedOrigins) == 0 {
		for _, h := range []string{"127.0.0.1", "localhost", "[::1]"} {
			for _, p := range []string{port, "5173", "4173"} {
				cfg.AllowedOrigins = append(cfg.AllowedOrigins, "http://"+h+":"+p)
			}
		}
	}
	rules, err := loadRules(cfg.RulesFile, printing.DefaultRules(cfg.Douyin.Keyword))
	if err != nil {
		return nil, fmt.Errorf("读取互动规则失败: %w", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	s := &Server{Engine: printing.New(), cfg: cfg, origins: map[string]bool{}, hosts: map[string]bool{}, sessionKey: make([]byte, 32), mux: http.NewServeMux(), ctx: ctx, cancel: cancel, sockets: make(chan struct{}, 16), mockPrefix: randomID(), controlLimit: newLimiter(60, 20), sessionLimit: newLimiter(5, .2), callbackLimit: newLimiter(120, 100)}
	if err := s.Engine.SetRules(rules); err != nil {
		cancel()
		return nil, err
	}
	s.cfg.Douyin.RulesProvider = s.Engine.Rules
	if _, err := rand.Read(s.sessionKey); err != nil {
		cancel()
		return nil, err
	}
	for _, origin := range cfg.AllowedOrigins {
		u, err := url.Parse(origin)
		if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
			cancel()
			return nil, fmt.Errorf("无效的允许来源: %q", origin)
		}
		s.origins[origin] = true
		s.hosts[u.Host] = true
	}
	s.routes()
	s.wg.Add(1)
	go s.autoLoop()
	return s, nil
}
func randomID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b[:])
}
func (s *Server) Close() { s.cancel(); s.wg.Wait() }
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Referrer-Policy", "no-referrer")
	if strings.HasPrefix(r.URL.Path, "/api/") {
		w.Header().Set("Cache-Control", "no-store")
	}
	s.mux.ServeHTTP(w, r)
}
func (s *Server) routes() {
	s.tierRoutes()
	s.mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, map[string]any{"ok": true}) })
	s.mux.HandleFunc("POST /api/session", s.session)
	s.mux.Handle("/api/douyin/callback", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.callbackLimit.allow() {
			fail(w, 429, "回调请求过于频繁")
			return
		}
		douyin.New(s.cfg.Douyin, s.Engine.Submit, s.Engine.Interact).ServeHTTP(w, r)
	}))
	s.mux.HandleFunc("GET /api/state", s.protect(false, func(w http.ResponseWriter, r *http.Request) { writeJSON(w, 200, s.state()) }))
	s.mux.HandleFunc("POST /api/mock", s.protect(true, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Count    int `json:"count"`
			Priority int `json:"priority"`
		}
		if !decode(w, r, &req) {
			return
		}
		if req.Count < 1 || req.Count > 100 || req.Priority < 0 || req.Priority > 10 {
			fail(w, 400, "count 必须为 1～100，priority 必须为 0～10")
			return
		}
		results := make([]printing.Result, 0, req.Count)
		for i := 0; i < req.Count; i++ {
			results = append(results, s.mock(req.Priority))
		}
		writeJSON(w, 200, map[string]any{"results": results})
	}))
	s.mux.HandleFunc("POST /api/tasks", s.protect(true, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Task     printing.Task `json:"task"`
			Priority int           `json:"priority"`
		}
		if !decode(w, r, &req) {
			return
		}
		writeJSON(w, 200, s.Engine.Submit(req.Task, req.Priority, ""))
	}))
	s.mux.HandleFunc("POST /api/interactions/mock", s.protect(true, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Kind       string `json:"kind"`
			GiftEffect string `json:"giftEffect,omitempty"`
			Count      int    `json:"count"`
			Nickname   string `json:"nickname,omitempty"`
		}
		if !decode(w, r, &req) {
			return
		}
		nickname := strings.TrimSpace(req.Nickname)
		if nickname == "" {
			nickname = "模拟观众"
		}
		result := s.Engine.Interact(printing.InteractionEvent{
			EventID: "mock-interaction-" + randomID(), UserID: "mock-interaction-viewer", Nickname: nickname,
			Kind: req.Kind, GiftEffect: req.GiftEffect, Count: req.Count, Source: "mock",
		})
		if !result.Accepted {
			fail(w, http.StatusBadRequest, result.Reason)
			return
		}
		writeJSON(w, http.StatusOK, result)
	}))
	s.mux.HandleFunc("POST /api/control", s.protect(true, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Action string          `json:"action"`
			Value  json.RawMessage `json:"value"`
		}
		if !decode(w, r, &req) {
			return
		}
		s.controlMu.Lock()
		err := s.Engine.Control(req.Action, req.Value)
		s.controlMu.Unlock()
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		writeJSON(w, 200, s.state())
	}))
	s.mux.HandleFunc("GET /ws", s.protect(true, s.websocket))
	s.mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) { fail(w, 404, "接口不存在") })
	files := http.FileServer(http.Dir(s.cfg.Dist))
	s.mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			fail(w, 405, "仅支持 GET")
			return
		}
		if !s.hosts[r.Host] {
			fail(w, 403, "不允许的请求地址")
			return
		}
		// Expose only the build output; no source, credentials or directory listing.
		path := r.URL.Path
		if path == "/" {
			path = "/index.html"
		}
		clean := filepath.Clean(path)
		info, err := os.Stat(filepath.Join(s.cfg.Dist, clean))
		if err != nil || info.IsDir() {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-cache")
		files.ServeHTTP(w, r)
	})
}

type state struct {
	printing.State
	Integration struct {
		DouyinConfigured      bool   `json:"douyinConfigured"`
		Keyword               string `json:"keyword"`
		RoomConfigured        bool   `json:"roomConfigured"`
		GiftEffectsConfigured bool   `json:"giftEffectsConfigured"`
		FollowSupported       bool   `json:"followSupported"`
	} `json:"integration"`
}

func (s *Server) state() state {
	v := state{State: s.Engine.Snapshot()}
	v.Integration.DouyinConfigured = s.cfg.Douyin.Secret != "" && s.cfg.Douyin.RoomID != ""
	v.Integration.RoomConfigured = s.cfg.Douyin.RoomID != ""
	v.Integration.GiftEffectsConfigured = s.cfg.Douyin.GiftSparkleID != "" && s.cfg.Douyin.GiftHaloID != "" && s.cfg.Douyin.GiftCelebrationID != ""
	v.Integration.Keyword = v.Rules.CommentKeyword
	return v
}
func (s *Server) originOK(r *http.Request) bool {
	return s.hosts[r.Host] && s.origins[r.Header.Get("Origin")]
}
func (s *Server) protect(mutation bool, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !s.hosts[r.Host] || (mutation && !s.originOK(r)) || (r.Header.Get("Origin") != "" && !s.originOK(r)) {
			fail(w, 403, "请求必须来自允许的管理页面")
			return
		}
		if !s.authorized(r) {
			fail(w, 401, "请先在管理页输入访问令牌")
			return
		}
		if mutation && !s.controlLimit.allow() {
			fail(w, 429, "操作过于频繁，请稍后重试")
			return
		}
		next(w, r)
	}
}
func (s *Server) authorized(r *http.Request) bool {
	if s.cfg.AdminToken == "" {
		return true
	}
	if v, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer "); ok && v != "" && subtle.ConstantTimeCompare([]byte(v), []byte(s.cfg.AdminToken)) == 1 {
		return true
	}
	c, err := r.Cookie("printer_session")
	if err != nil {
		return false
	}
	parts := strings.Split(c.Value, ".")
	if len(parts) != 2 {
		return false
	}
	expiry, err := strconv.ParseInt(parts[0], 10, 64)
	if err != nil || time.Now().Unix() > expiry {
		return false
	}
	return hmac.Equal([]byte(parts[1]), []byte(s.mac(parts[0])))
}
func (s *Server) mac(value string) string {
	mac := hmac.New(sha256.New, s.sessionKey)
	mac.Write([]byte(value))
	return hex.EncodeToString(mac.Sum(nil))
}
func (s *Server) session(w http.ResponseWriter, r *http.Request) {
	if !s.originOK(r) {
		fail(w, 403, "请求必须来自允许的管理页面")
		return
	}
	if !s.sessionLimit.allow() {
		fail(w, 429, "尝试过于频繁，请稍后再试")
		return
	}
	var req struct {
		Token string `json:"token"`
	}
	if !decode(w, r, &req) {
		return
	}
	if s.cfg.AdminToken != "" && subtle.ConstantTimeCompare([]byte(req.Token), []byte(s.cfg.AdminToken)) != 1 {
		fail(w, 401, "访问令牌不正确")
		return
	}
	expiry := time.Now().Add(12 * time.Hour)
	value := strconv.FormatInt(expiry.Unix(), 10)
	http.SetCookie(w, &http.Cookie{Name: "printer_session", Value: value + "." + s.mac(value), Path: "/", Expires: expiry, HttpOnly: true, Secure: strings.HasPrefix(r.Header.Get("Origin"), "https://"), SameSite: http.SameSiteStrictMode})
	writeJSON(w, 200, map[string]bool{"ok": true})
}
func decode(w http.ResponseWriter, r *http.Request, dst any) bool {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		fail(w, 415, "需要 application/json")
		return false
	}
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	d := json.NewDecoder(r.Body)
	d.DisallowUnknownFields()
	if err := d.Decode(dst); err != nil {
		fail(w, 400, "请求内容无效或超过大小限制")
		return false
	}
	var extra any
	if d.Decode(&extra) != io.EOF {
		fail(w, 400, "请求只能包含一个 JSON 对象")
		return false
	}
	return true
}
func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
func fail(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}

func (s *Server) mock(priority int) printing.Result {
	return s.mockTier(1, priority)
}

func (s *Server) mockTier(tier, priority int) printing.Result {
	n := s.mockOrdinal.Add(1)
	names := []string{"晴天", "小橘", "山间来信", "蓝鲸", "晚风", "小熊", "阿柚", "星河"}
	idx := (n - 1) % uint64(len(names))
	var random [1]byte
	_, _ = rand.Read(random[:])
	return s.Engine.Submit(printing.Task{TaskID: fmt.Sprintf("mock-%s-%d", s.mockPrefix, n), UserID: fmt.Sprintf("mock-user-%d", idx+1), Nickname: names[idx], AvatarURL: fmt.Sprintf("/avatars/photo-%02d.jpg", idx+1), Score: float64(random[0] % 101), Source: "mock", CreatedAt: time.Now().UnixMilli(), Tier: tier}, priority, "")
}
func (s *Server) autoLoop() {
	defer s.wg.Done()
	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	var next time.Time
	var epoch string
	var interval float64
	for {
		select {
		case <-s.ctx.Done():
			return
		case now := <-ticker.C:
			s.controlMu.Lock()
			snapshot := s.Engine.Snapshot()
			if !snapshot.Config.Auto {
				s.controlMu.Unlock()
				next = time.Time{}
				continue
			}
			if next.IsZero() || epoch != snapshot.Epoch || interval != snapshot.Config.Interval {
				epoch = snapshot.Epoch
				interval = snapshot.Config.Interval
				next = now.Add(time.Duration(interval * float64(time.Second)))
				s.controlMu.Unlock()
				continue
			}
			if !now.Before(next) {
				s.mock(0)
				next = now.Add(time.Duration(interval * float64(time.Second)))
			}
			s.controlMu.Unlock()
		}
	}
}

func (s *Server) websocket(w http.ResponseWriter, r *http.Request) {
	role := r.URL.Query().Get("role")
	if role != "observer" && role != "printer" {
		fail(w, 400, "role 必须为 observer 或 printer")
		return
	}
	select {
	case s.sockets <- struct{}{}:
		defer func() { <-s.sockets }()
	default:
		fail(w, 503, "连接数量已达上限")
		return
	}
	upgrader := websocket.Upgrader{CheckOrigin: s.originOK, ReadBufferSize: 1024, WriteBufferSize: 4096, HandshakeTimeout: 5 * time.Second}
	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}
	defer conn.Close()
	lease := ""
	if role == "printer" {
		lease = randomID()
		if !s.Engine.RegisterWorker(lease) {
			_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
			_ = conn.WriteJSON(map[string]any{"type": "error", "code": "worker_busy", "message": "已有打印画面在线，请先关闭它，再重新连接。"})
			_ = conn.WriteControl(websocket.CloseMessage, websocket.FormatCloseMessage(4009, "worker_busy"), time.Now().Add(time.Second))
			return
		}
		defer s.Engine.UnregisterWorker(lease)
	}
	changed, unsubscribe := s.Engine.Subscribe()
	defer unsubscribe()
	acks := make(chan any, 16)
	done := make(chan struct{})
	readLimit := newLimiter(40, 10)
	conn.SetReadLimit(4096)
	_ = conn.SetReadDeadline(time.Now().Add(35 * time.Second))
	conn.SetPongHandler(func(string) error { return conn.SetReadDeadline(time.Now().Add(35 * time.Second)) })
	go func() {
		defer close(done)
		for {
			var msg struct {
				Type       string  `json:"type"`
				Epoch      string  `json:"epoch"`
				DispatchID string  `json:"dispatchId"`
				TaskID     string  `json:"taskId"`
				Lease      string  `json:"lease"`
				Phase      string  `json:"phase"`
				Progress   float64 `json:"progress"`
			}
			if conn.ReadJSON(&msg) != nil {
				return
			}
			if !readLimit.allow() {
				return
			}
			if role != "printer" || msg.Lease != lease {
				continue
			}
			switch msg.Type {
			case "complete":
				accepted := s.Engine.Complete(lease, msg.Epoch, msg.DispatchID, msg.TaskID)
				select {
				case acks <- map[string]any{"type": "ack", "taskId": msg.TaskID, "dispatchId": msg.DispatchID, "accepted": accepted}:
				case <-s.ctx.Done():
					return
				default:
					return
				}
			case "progress":
				s.Engine.SetProgress(lease, msg.Epoch, msg.DispatchID, msg.Phase, msg.Progress)
			}
		}
	}()
	write := func(v any) error {
		_ = conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
		return conn.WriteJSON(v)
	}
	sendState := func() error { return write(map[string]any{"type": "state", "state": s.state(), "lease": lease}) }
	if sendState() != nil {
		return
	}
	ping := time.NewTicker(10 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-s.ctx.Done():
			return
		case <-done:
			return
		case <-changed:
			if sendState() != nil {
				return
			}
		case ack := <-acks:
			if write(ack) != nil {
				return
			}
		case <-ping.C:
			if conn.WriteControl(websocket.PingMessage, nil, time.Now().Add(5*time.Second)) != nil {
				return
			}
		}
	}
}
