package httpserver

import (
	"crypto/md5"
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"virtualprinter/server/internal/printing"
)

const configuredRules = `{"commentKeyword":" 签到 ","tier3Gift":{"id":"verified-A","name":"礼物甲"},"tier4Gift":{"id":"verified-B","name":"礼物乙"}}`

func TestRulesHTTPPersistenceReloadAndBroadcast(t *testing.T) {
	h := startServer(t, "")
	h.app.cfg.RulesFile = filepath.Join(t.TempDir(), "rules", "interaction-rules.json")
	observer := h.connect(t, "observer")
	readState(t, observer, func(s printing.State) bool { return s.Rules.CommentKeyword == "打印" })
	w := h.request("POST", "/api/rules", configuredRules, h.origin, nil)
	requireStatus(t, w, 200)
	var current state
	if json.Unmarshal(w.Body.Bytes(), &current) != nil || current.Rules.CommentKeyword != "签到" || current.Integration.Keyword != "签到" || current.Integration.FollowSupported {
		t.Fatalf("updated rules missing from state: %s", w.Body.String())
	}
	readState(t, observer, func(s printing.State) bool { return s.Rules == current.Rules })
	saved, err := os.ReadFile(h.app.cfg.RulesFile)
	if err != nil {
		t.Fatal(err)
	}
	var diskRules printing.Rules
	if json.Unmarshal(saved, &diskRules) != nil || diskRules != current.Rules {
		t.Fatalf("disk rules differ from runtime: %s", saved)
	}
	if info, err := os.Stat(h.app.cfg.RulesFile); err != nil || info.Mode().Perm() != 0600 {
		t.Fatalf("rule file not private: %v, %v", info, err)
	}
	copyConfig := h.app.cfg
	copyConfig.Douyin.Keyword = "旧环境文案"
	reloaded, err := New(copyConfig)
	if err != nil {
		t.Fatal(err)
	}
	defer reloaded.Close()
	if reloaded.state().Rules != current.Rules {
		t.Fatal("saved rules were not restored on startup")
	}
	// Reset clears the scene and counts, never saved event mapping.
	requireStatus(t, h.request("POST", "/api/control", `{"action":"reset"}`, h.origin, nil), 200)
	if h.app.state().Rules != current.Rules {
		t.Fatal("reset erased rules")
	}
}

func TestRulesFailureKeepsPreviousFileAndRuntime(t *testing.T) {
	h := startServer(t, "")
	h.app.cfg.RulesFile = filepath.Join(t.TempDir(), "rules.json")
	requireStatus(t, h.request("POST", "/api/rules", configuredRules, h.origin, nil), 200)
	before := h.app.state()
	saved, _ := os.ReadFile(h.app.cfg.RulesFile)
	for _, body := range []string{
		`null`, `{}`, `{"commentKeyword":"签到"}`,
		`{"commentKeyword":"","tier3Gift":{},"tier4Gift":{}}`,
		`{"commentKeyword":"签到","tier3Gift":{"id":"a"},"tier4Gift":{}}`,
		`{"commentKeyword":"签到","tier3Gift":{},"tier4Gift":{"name":"甲"}}`,
		`{"commentKeyword":"签到","tier3Gift":{"id":"same","name":"甲"},"tier4Gift":{"id":"same","name":"乙"}}`,
		`{"commentKeyword":"签到","tier3Gift":null,"tier4Gift":{}}`,
		`{"commentKeyword":"签到","tier3Gift":{},"tier4Gift":{},"unknown":1}`,
		configuredRules + `{}`,
	} {
		requireStatus(t, h.request("POST", "/api/rules", body, h.origin, nil), 400)
		if !reflect.DeepEqual(before, h.app.state()) {
			t.Fatal("invalid rules changed running state")
		}
		if disk, _ := os.ReadFile(h.app.cfg.RulesFile); string(disk) != string(saved) {
			t.Fatal("invalid rules changed disk")
		}
	}
	// Atomic replacement over a directory fails after the temporary file was
	// written. Runtime must still use the previous successfully saved rules.
	h.app.cfg.RulesFile = filepath.Join(t.TempDir(), "occupied")
	if err := os.Mkdir(h.app.cfg.RulesFile, 0700); err != nil {
		t.Fatal(err)
	}
	newRules := strings.ReplaceAll(configuredRules, "签到", "新的文案")
	requireStatus(t, h.request("POST", "/api/rules", newRules, h.origin, nil), 500)
	if !reflect.DeepEqual(before, h.app.state()) {
		t.Fatal("failed disk write changed running state")
	}
	entries, _ := os.ReadDir(filepath.Dir(h.app.cfg.RulesFile))
	if len(entries) != 1 || entries[0].Name() != "occupied" {
		t.Fatalf("temporary file leaked: %+v", entries)
	}
}

func TestRulesLoadRejectsInvalidFileAndUsesConfiguredDefault(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "rules.json")
	defaults := printing.DefaultRules(" 环境文案 ")
	if rules, err := loadRules(path, defaults); err != nil || rules.CommentKeyword != "环境文案" || rules.Tier3Gift.ID != "" || rules.Tier4Gift.ID != "" {
		t.Fatalf("missing file defaults: %+v %v", rules, err)
	}
	for _, body := range []string{`null`, `{}`, `{`, configuredRules + `{}`, strings.Repeat(" ", (16<<10)+1)} {
		if err := os.WriteFile(path, []byte(body), 0600); err != nil {
			t.Fatal(err)
		}
		if _, err := loadRules(path, defaults); err == nil {
			t.Fatalf("invalid rule file accepted: %q", body[:min(len(body), 30)])
		}
	}
	if err := os.WriteFile(path, []byte(`{"commentKeyword":"x","tier3Gift":{"id":"same","name":"甲"},"tier4Gift":{"id":"same","name":"乙"}}`), 0600); err != nil {
		t.Fatal(err)
	}
	if server, err := New(Config{Addr: "127.0.0.1:8080", RulesFile: path}); err == nil {
		server.Close()
		t.Fatal("invalid saved rules must fail startup explicitly")
	}
	t.Setenv("PRINTER_RULES_FILE", "")
	if ConfigFromEnv().RulesFile != "data/interaction-rules.json" {
		t.Fatal("default persistence path missing")
	}
	t.Setenv("PRINTER_RULES_FILE", path)
	if ConfigFromEnv().RulesFile != path {
		t.Fatal("configured persistence path ignored")
	}
}

func TestTierMockValidationAuthenticationAndNoImplicitPriority(t *testing.T) {
	h := startServer(t, testToken)
	auth := map[string]string{"Authorization": "Bearer " + testToken}
	for _, path := range []string{"/api/rules", "/api/tiers/mock"} {
		requireStatus(t, h.request("POST", path, configuredRules, h.origin, nil), 401)
		requireStatus(t, h.request("POST", path, configuredRules, "", auth), 403)
		requireStatus(t, h.request("POST", path, configuredRules, "https://attacker.invalid", auth), 403)
	}
	before := h.app.Engine.Snapshot()
	for _, body := range []string{
		`null`, `{}`, `{"tier":0,"count":1}`, `{"tier":5,"count":1}`,
		`{"tier":1,"count":0}`, `{"tier":1,"count":11}`, `{"tier":1.5,"count":1}`,
		`{"tier":1,"count":1,"priority":11}`, `{"tier":1,"count":1,"priority":-1}`,
		`{"tier":4,"count":1,"giftId":"cake"}`, `{"tier":2,"count":1,"source":"live"}`,
	} {
		requireStatus(t, h.request("POST", "/api/tiers/mock", body, h.origin, auth), 400)
	}
	if !reflect.DeepEqual(before, h.app.Engine.Snapshot()) {
		t.Fatal("invalid preview changed queue")
	}
	for tier := 1; tier <= 4; tier++ {
		body, _ := json.Marshal(map[string]int{"tier": tier, "count": 2, "priority": 0})
		w := h.request("POST", "/api/tiers/mock", string(body), h.origin, auth)
		requireStatus(t, w, 200)
		var result struct {
			Results []printing.Result `json:"results"`
		}
		if json.Unmarshal(w.Body.Bytes(), &result) != nil || len(result.Results) != 2 || !result.Results[0].Accepted || !result.Results[1].Accepted {
			t.Fatalf("preview result: %s", w.Body.String())
		}
	}
	s := h.app.Engine.Snapshot()
	if len(s.Waiting) != 8 || s.Stats.Accepted != 8 {
		t.Fatalf("wrong preview task count: %+v", s.Stats)
	}
	for i, job := range s.Waiting {
		if job.Task.Tier != i/2+1 || job.Priority != 0 || job.Task.Source != "mock" {
			t.Fatalf("tier changed FIFO or source: %+v", job)
		}
		if job.Task.Tier == 4 && job.Task.GiftID == "" || job.Task.Tier != 4 && job.Task.GiftID != "" {
			t.Fatalf("wrong ornament: %+v", job.Task)
		}
	}
	if h.app.state().Integration.FollowSupported {
		t.Fatal("mock follow advertised real platform support")
	}
	h.app.controlLimit = newLimiter(0, 0)
	requireStatus(t, h.request("POST", "/api/tiers/mock", `{"tier":1,"count":1}`, h.origin, auth), 429)
	requireStatus(t, h.request("POST", "/api/rules", configuredRules, h.origin, auth), 429)
}

func TestSavedRulesDriveSignedCallbacksWithoutRestart(t *testing.T) {
	h := startServer(t, "")
	h.app.cfg.Douyin.Secret, h.app.cfg.Douyin.RoomID = "callback-test-secret", "room-test"
	h.app.cfg.RulesFile = filepath.Join(t.TempDir(), "rules.json")
	requireStatus(t, h.request("POST", "/api/rules", configuredRules, h.origin, nil), 200)
	callback := func(kind, body string) map[string]int {
		t.Helper()
		stamp := strconv.FormatInt(time.Now().UnixMilli(), 10)
		canonical := "x-msg-type=" + kind + "&x-nonce-str=test&x-roomid=room-test&x-timestamp=" + stamp
		digest := md5.Sum([]byte(canonical + body + h.app.cfg.Douyin.Secret))
		headers := map[string]string{"x-msg-type": kind, "x-nonce-str": "test", "x-roomid": "room-test", "x-timestamp": stamp, "x-signature": base64.StdEncoding.EncodeToString(digest[:])}
		w := h.request("POST", "/api/douyin/callback", body, "", headers)
		requireStatus(t, w, 200)
		var report map[string]int
		if err := json.Unmarshal(w.Body.Bytes(), &report); err != nil {
			t.Fatal(err)
		}
		return report
	}
	if callback("live_comment", `[{"msg_id":"comment","sec_openid":"viewer","content":"打印"}]`)["ignored"] != 1 {
		t.Fatal("old default keyword remained active")
	}
	if callback("live_comment", `[{"msg_id":"comment","sec_openid":"viewer","content":"签到"}]`)["accepted"] != 1 {
		t.Fatal("saved keyword did not reach callback")
	}
	gift := `[{"msg_id":"gift","sec_openid":"viewer","nickname":"观众甲","sec_gift_id":"verified-B","gift_num":30,"avatar_url":"https://example.com/a.jpg"}]`
	if callback("live_gift", gift)["accepted"] != 1 || callback("live_gift", gift)["duplicate"] != 1 {
		t.Fatal("saved gift mapping or deduplication failed")
	}
	s := h.app.Engine.Snapshot()
	if len(s.Waiting) != 2 || s.Waiting[0].Task.Tier != 1 || s.Waiting[1].Task.Tier != 4 || s.Waiting[1].Task.GiftID == "" || s.Waiting[1].Task.AvatarURL != "https://example.com/a.jpg" {
		t.Fatalf("HTTP callback did not produce requested tiers: %+v", s.Waiting)
	}
	// The same endpoint sees new rules on the next request, without rebuilding
	// the server or changing an existing task's resolved appearance.
	requireStatus(t, h.request("POST", "/api/rules", strings.ReplaceAll(configuredRules, "签到", "出发"), h.origin, nil), 200)
	if callback("live_comment", `[{"msg_id":"later","sec_openid":"viewer","content":"签到"}]`)["ignored"] != 1 ||
		callback("live_comment", `[{"msg_id":"later","sec_openid":"viewer","content":"出发"}]`)["accepted"] != 1 {
		t.Fatal("callback cached stale rules")
	}
	if callback("live_follow", `[{"msg_id":"follow","sec_openid":"viewer","user_follow_action":1}]`)["ignored"] != 1 || h.app.state().Integration.FollowSupported {
		t.Fatal("an unverified follow protocol was enabled")
	}
}
