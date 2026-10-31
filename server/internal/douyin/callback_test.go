package douyin

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"virtualprinter/server/internal/printing"
)

var fixedNow = time.UnixMilli(1793433600000)

const commentBody = `[{"msg_id":"event-1","sec_openid":"viewer-1","content":"打印","nickname":"小鱼","avatar_url":"https://example.com/avatar.jpg","timestamp":1649068964}]`

func configuredHandler(submit func(printing.Task, int, string) printing.Result) *callback {
	h := New(Config{Secret: "callback-test-secret", RoomID: "room-123"}, submit).(*callback)
	h.now = func() time.Time { return fixedNow }
	return h
}

func signedRequest(h *callback, body string) *http.Request {
	r := httptest.NewRequest(http.MethodPost, "/api/douyin/callback", strings.NewReader(body))
	r.Header.Set("Content-Type", "application/json; charset=utf-8")
	r.Header.Set("x-roomid", h.config.RoomID)
	r.Header.Set("x-msg-type", "live_comment")
	r.Header.Set("x-timestamp", strconv.FormatInt(fixedNow.UnixMilli(), 10))
	r.Header.Set("x-nonce-str", "test-nonce")
	r.Header.Set("x-signature", signature(r.Header, []byte(body), h.config.Secret))
	return r
}

func acceptTask(printing.Task, int, string) printing.Result { return printing.Result{Accepted: true} }

func perform(h http.Handler, r *http.Request) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func readReport(t *testing.T, w *httptest.ResponseRecorder) report {
	t.Helper()
	if w.Code != http.StatusOK {
		t.Fatalf("callback returned %d: %s", w.Code, w.Body.String())
	}
	var result report
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	return result
}

func TestSignatureOfficialVector(t *testing.T) {
	headers := make(http.Header)
	headers.Set("x-nonce-str", "123456")
	headers.Set("x-timestamp", "456789")
	headers.Set("x-roomid", "268")
	headers.Set("x-msg-type", "live_gift")
	got := signature(headers, []byte("abc123你好"), "123abc")
	if got != "PDcKhdlsrKEJif6uMKD2dw==" {
		t.Fatalf("official vector mismatch: %s", got)
	}
}

func TestValidCommentNormalizesAndPreservesSignedBytes(t *testing.T) {
	var got printing.Task
	h := configuredHandler(func(task printing.Task, priority int, key string) printing.Result {
		got = task
		if priority != 0 || key != task.TaskID {
			t.Errorf("wrong rule priority/key: %d %s", priority, key)
		}
		return printing.Result{Accepted: true}
	})
	body := "\n  " + strings.ReplaceAll(commentBody, ",", ",\n") + "\n"
	result := readReport(t, perform(h, signedRequest(h, body)))
	if result != (report{Accepted: 1}) {
		t.Fatalf("unexpected callback report: %+v", result)
	}
	if got.UserID != "viewer-1" || got.Nickname != "小鱼" || got.AvatarURL != "https://example.com/avatar.jpg" || got.Source != "live" || got.CreatedAt != fixedNow.UnixMilli() {
		t.Fatalf("wrong normalized task: %+v", got)
	}
	if got.Score < 0 || got.Score > 100 || !strings.HasPrefix(got.TaskID, "douyin-") {
		t.Fatalf("invalid task ID or score: %+v", got)
	}
}

func TestInvalidCallbackNeverSubmits(t *testing.T) {
	tests := []struct {
		name   string
		status int
		mutate func(*http.Request)
	}{
		{"method", 405, func(r *http.Request) { r.Method = http.MethodGet }},
		{"content type", 415, func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }},
		{"missing nonce", 400, func(r *http.Request) { r.Header.Del("x-nonce-str") }},
		{"duplicate header", 400, func(r *http.Request) { r.Header.Add("x-roomid", "room-123") }},
		{"oversized header", 400, func(r *http.Request) { r.Header.Set("x-nonce-str", strings.Repeat("x", 513)) }},
		{"wrong room", 403, func(r *http.Request) { r.Header.Set("x-roomid", "other-room") }},
		{"invalid timestamp", 403, func(r *http.Request) { r.Header.Set("x-timestamp", "tomorrow") }},
		{"old timestamp", 403, func(r *http.Request) {
			r.Header.Set("x-timestamp", strconv.FormatInt(fixedNow.Add(-6*time.Minute).UnixMilli(), 10))
		}},
		{"future timestamp", 403, func(r *http.Request) {
			r.Header.Set("x-timestamp", strconv.FormatInt(fixedNow.Add(6*time.Minute).UnixMilli(), 10))
		}},
		{"timestamp overflow", 403, func(r *http.Request) { r.Header.Set("x-timestamp", "9223372036854775807") }},
		{"forged signature", 403, func(r *http.Request) { r.Header.Set("x-signature", "forged") }},
		{"changed signed header", 403, func(r *http.Request) { r.Header.Set("x-nonce-str", "changed") }},
		{"changed raw body", 403, func(r *http.Request) { r.Body = http.NoBody }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			h := configuredHandler(func(printing.Task, int, string) printing.Result {
				t.Fatal("invalid callback reached queue")
				return printing.Result{}
			})
			r := signedRequest(h, commentBody)
			tt.mutate(r)
			w := perform(h, r)
			if w.Code != tt.status {
				t.Fatalf("got %d, want %d: %s", w.Code, tt.status, w.Body.String())
			}
		})
	}
}

func TestMissingConfigurationDisablesCallback(t *testing.T) {
	for _, config := range []Config{{}, {RoomID: "room-123"}, {Secret: "callback-test-secret"}} {
		h := New(config, acceptTask)
		w := perform(h, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(commentBody)))
		if w.Code != 503 {
			t.Fatalf("missing configuration must return 503, got %d", w.Code)
		}
	}
	h := New(Config{RoomID: "room-123", Secret: "callback-test-secret"}, nil)
	if w := perform(h, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(commentBody))); w.Code != 503 {
		t.Fatal("nil submit callback must be disabled")
	}
}

func TestBoundedBatchAndMalformedJSON(t *testing.T) {
	for _, body := range []string{"null", "{}", "[", `[] []`, `["not an event"`, "[\xff]", "[" + strings.Repeat("{},", maxEvents) + "{}]"} {
		h := configuredHandler(func(printing.Task, int, string) printing.Result {
			t.Fatal("invalid batch must not submit")
			return printing.Result{}
		})
		w := perform(h, signedRequest(h, body))
		if w.Code != 400 {
			t.Fatalf("invalid batch returned %d: %s", w.Code, w.Body.String())
		}
	}
	h := configuredHandler(acceptTask)
	body := `[{"content":"` + strings.Repeat("x", maxBodyBytes) + `"}]`
	if w := perform(h, signedRequest(h, body)); w.Code != 413 {
		t.Fatalf("oversized body must return 413, got %d", w.Code)
	}
	if result := readReport(t, perform(h, signedRequest(h, "[]"))); result != (report{}) {
		t.Fatalf("empty array should acknowledge no events: %+v", result)
	}
}

func TestKeywordRuleAndInvalidEvents(t *testing.T) {
	h := configuredHandler(acceptTask)
	body := `[
		{"msg_id":"1","sec_openid":"u","content":" 打印 \n"},
		{"msg_id":"2","sec_openid":"u","content":"我要打印"},
		{"msg_id":"3","sec_openid":"u","content":"打印","test":true},
		{"msg_id":"","sec_openid":"u","content":"打印"},
		{"msg_id":"4","sec_openid":"","content":"打印"},
		{"msg_id":5,"sec_openid":"u","content":"打印"},
		null,
		"bad"
	]`
	result := readReport(t, perform(h, signedRequest(h, body)))
	if result != (report{Accepted: 1, Ignored: 2, Rejected: 5}) {
		t.Fatalf("wrong per-event accounting: %+v", result)
	}
	h.config.Keyword = "签到"
	if result := readReport(t, perform(h, signedRequest(h, commentBody))); result.Ignored != 1 {
		t.Fatalf("custom keyword did not apply: %+v", result)
	}
}

func TestNonCommentEventsDoNotCreateTasks(t *testing.T) {
	for _, kind := range []string{"live_gift", "live_like", "future_type"} {
		h := configuredHandler(func(printing.Task, int, string) printing.Result {
			t.Fatal("non-comment event created a task")
			return printing.Result{}
		})
		body := `[{"msg_id":"g1","sec_openid":"u","test":true,"gift_num":50},{"msg_id":"g2","sec_openid":"u"}]`
		r := signedRequest(h, body)
		r.Header.Set("x-msg-type", kind)
		r.Header.Set("x-signature", signature(r.Header, []byte(body), h.config.Secret))
		if result := readReport(t, perform(h, r)); result != (report{Ignored: 2}) {
			t.Fatalf("unexpected non-comment result: %+v", result)
		}
	}
}

func TestReplayAndQueueFullAcknowledgement(t *testing.T) {
	engine := printing.New()
	if err := engine.Control("capacity", json.RawMessage("1")); err != nil {
		t.Fatal(err)
	}
	h := configuredHandler(engine.Submit)
	first := readReport(t, perform(h, signedRequest(h, commentBody)))
	second := readReport(t, perform(h, signedRequest(h, commentBody)))
	full := readReport(t, perform(h, signedRequest(h, strings.ReplaceAll(commentBody, "event-1", "event-2"))))
	fullRetry := readReport(t, perform(h, signedRequest(h, strings.ReplaceAll(commentBody, "event-1", "event-2"))))
	if first.Accepted != 1 || second.Duplicate != 1 || full.Rejected != 1 || fullRetry.Duplicate != 1 {
		t.Fatalf("wrong retry/full handling: %+v %+v %+v %+v", first, second, full, fullRetry)
	}
	state := engine.Snapshot()
	if len(state.Waiting) != 1 || state.Stats.Accepted != 1 || state.Stats.Completed != 0 {
		t.Fatalf("replay changed accepted/complete state: %+v", state)
	}
}

func TestTaskNormalizationBoundsFallbackAndStableIdentity(t *testing.T) {
	event := commentEvent{MessageID: "e", UserID: "u", Nickname: strings.Repeat("名", 100), AvatarURL: "javascript:alert(1)"}
	a := normalizedTask("room-a", event, fixedNow)
	b := normalizedTask("room-a", event, fixedNow.Add(time.Second))
	c := normalizedTask("room-b", event, fixedNow)
	if a.TaskID != b.TaskID || a.TaskID == c.TaskID || a.Score != b.Score || a.AvatarURL != "" || utf8.RuneCountInString(a.Nickname) != 64 {
		t.Fatalf("normalization bounds/stability failed: %+v %+v %+v", a, b, c)
	}
	event.Nickname = " \n "
	for _, avatar := range []string{"http://example.com/a.png", "/avatars/photo-01.jpg", "https://user:password@example.com/a.png", strings.Repeat("x", 2049)} {
		event.AvatarURL = avatar
		task := normalizedTask("r", event, fixedNow)
		if task.Nickname != "观众" || task.AvatarURL != "" {
			t.Fatalf("missing nickname/avatar should use fallback: %+v", task)
		}
	}
}
