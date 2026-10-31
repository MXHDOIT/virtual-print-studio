// Package douyin adapts signed live-game callbacks to the printer's task boundary.
// It does not start platform subscriptions or grant permission to receive events.
package douyin

import (
	"crypto/md5" // Required by the platform callback protocol, not used for passwords.
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"virtualprinter/server/internal/printing"
)

const (
	maxBodyBytes = 1 << 20
	maxEvents    = 1000
	maxAge       = 5 * time.Minute
)

type Config struct {
	Secret  string
	RoomID  string
	Keyword string
	// Exact sec_gift_id values verified for this application, never guessed
	// from a gift name, value or the public gift catalogue.
	GiftSparkleID     string
	GiftHaloID        string
	GiftCelebrationID string
	// RulesProvider supplies a consistent snapshot for each callback batch. The
	// server owns storage and updates; this adapter does not cache mutable rules.
	RulesProvider func() printing.Rules
}

type callback struct {
	config   Config
	submit   func(printing.Task, int, string) printing.Result
	interact func(printing.InteractionEvent) printing.Result
	now      func() time.Time
}

// New creates a callback endpoint. Missing configuration disables it with 503;
// the manager's access token is deliberately unrelated to this shared secret.
func New(config Config, submit func(printing.Task, int, string) printing.Result, interactionSink ...func(printing.InteractionEvent) printing.Result) http.Handler {
	config.RoomID = strings.TrimSpace(config.RoomID)
	config.Keyword = strings.TrimSpace(config.Keyword)
	if config.Keyword == "" {
		config.Keyword = "打印"
	}
	h := &callback{config: config, submit: submit, now: time.Now}
	if len(interactionSink) > 0 {
		h.interact = interactionSink[0]
	}
	return h
}

type report struct {
	Accepted  int `json:"accepted"`
	Rejected  int `json:"rejected"`
	Duplicate int `json:"duplicate"`
	Ignored   int `json:"ignored"`
}

type commentEvent struct {
	MessageID string `json:"msg_id"`
	UserID    string `json:"sec_openid"`
	Content   string `json:"content"`
	AvatarURL string `json:"avatar_url"`
	Nickname  string `json:"nickname"`
	Test      bool   `json:"test"`
}

func (h *callback) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		return
	}
	if h.config.Secret == "" || h.config.RoomID == "" || h.submit == nil {
		writeError(w, http.StatusServiceUnavailable, "douyin_not_configured")
		return
	}
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "json_required")
		return
	}
	for _, key := range []string{"x-nonce-str", "x-timestamp", "x-roomid", "x-msg-type", "x-signature"} {
		values := r.Header.Values(key)
		if len(values) != 1 || !validHeaderValue(values[0]) {
			writeError(w, http.StatusBadRequest, "invalid_callback_headers")
			return
		}
	}
	if r.Header.Get("x-roomid") != h.config.RoomID {
		writeError(w, http.StatusForbidden, "room_not_allowed")
		return
	}
	stamp, err := strconv.ParseInt(r.Header.Get("x-timestamp"), 10, 64)
	now := h.now()
	// Compare integer bounds instead of abs(time difference), which can overflow.
	if err != nil || stamp < now.Add(-maxAge).UnixMilli() || stamp > now.Add(maxAge).UnixMilli() {
		writeError(w, http.StatusForbidden, "expired_callback")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		if _, tooLarge := err.(*http.MaxBytesError); tooLarge {
			writeError(w, http.StatusRequestEntityTooLarge, "callback_too_large")
		} else {
			writeError(w, http.StatusBadRequest, "invalid_body")
		}
		return
	}
	expected := signature(r.Header, body, h.config.Secret)
	if subtle.ConstantTimeCompare([]byte(expected), []byte(r.Header.Get("x-signature"))) != 1 {
		writeError(w, http.StatusForbidden, "invalid_signature")
		return
	}
	var events []json.RawMessage
	if !utf8.Valid(body) || json.Unmarshal(body, &events) != nil || events == nil || len(events) > maxEvents {
		writeError(w, http.StatusBadRequest, "invalid_event_batch")
		return
	}
	result := report{}
	rules := printing.DefaultRules(h.config.Keyword)
	if h.config.RulesProvider != nil {
		rules = h.config.RulesProvider()
	}
	for _, raw := range events {
		kind := r.Header.Get("x-msg-type")
		if kind == "live_like" || kind == "live_gift" {
			h.acceptInteraction(kind, raw, &result, rules, now)
			continue
		}
		// No official follow payload is assumed for this callback protocol.
		if kind != "live_comment" {
			result.Ignored++
			continue
		}
		var event commentEvent
		if json.Unmarshal(raw, &event) != nil || !validID(event.MessageID) || !validID(event.UserID) {
			result.Rejected++
			continue
		}
		if event.Test || strings.TrimSpace(event.Content) != rules.CommentKeyword {
			result.Ignored++
			continue
		}
		task := normalizedTask(h.config.RoomID, event, now)
		accepted := h.submit(task, 0, task.TaskID)
		switch {
		case accepted.Duplicate:
			result.Duplicate++
		case accepted.Accepted:
			result.Accepted++
		default:
			result.Rejected++
		}
	}
	// An accepted HTTP callback is not a promise that every event became a job.
	// Returning 200 for bounded-queue rejection avoids pretending retry is reliable.
	writeJSON(w, http.StatusOK, result)
}

type interactionEvent struct {
	MessageID   string `json:"msg_id"`
	UserID      string `json:"sec_openid"`
	Nickname    string `json:"nickname"`
	AvatarURL   string `json:"avatar_url"`
	LikeNum     int    `json:"like_num"`
	GiftNum     int    `json:"gift_num"`
	GiftID      string `json:"sec_gift_id"`
	MagicGiftID string `json:"sec_magic_gift_id"`
	Test        bool   `json:"test"`
}

func (h *callback) acceptInteraction(kind string, raw json.RawMessage, result *report, rules printing.Rules, now time.Time) {
	if h.interact == nil && (kind != "live_gift" || (rules.Tier3Gift.ID == "" && rules.Tier4Gift.ID == "")) {
		result.Ignored++
		return
	}
	var event interactionEvent
	if json.Unmarshal(raw, &event) != nil || !validID(event.MessageID) || !validID(event.UserID) {
		result.Rejected++
		return
	}
	// Platform tests are not live audience statistics. The local mock endpoint
	// is the explicit demonstration path; lucky/random gifts are not enabled.
	if event.Test || event.MagicGiftID != "" {
		result.Ignored++
		return
	}
	if kind == "live_gift" {
		tier := 0
		if rules.Tier3Gift.ID != "" && event.GiftID == rules.Tier3Gift.ID {
			tier = 3
		}
		if rules.Tier4Gift.ID != "" && event.GiftID == rules.Tier4Gift.ID {
			if tier != 0 { // A direct caller cannot bypass ambiguous-rule rejection.
				result.Ignored++
				return
			}
			tier = 4
		}
		if tier != 0 {
			if event.GiftNum < 1 || event.GiftNum > 1000 {
				result.Rejected++
				return
			}
			task := normalizedTaskForKind(h.config.RoomID, "live_gift", commentEvent{
				MessageID: event.MessageID, UserID: event.UserID,
				Nickname: event.Nickname, AvatarURL: event.AvatarURL,
			}, now)
			task.Tier = tier
			accepted := h.submit(task, 0, task.TaskID)
			switch {
			case accepted.Duplicate:
				result.Duplicate++
			case accepted.Accepted:
				result.Accepted++
			default:
				result.Rejected++
			}
			// A gift message creates one print, regardless of a platform-merged
			// gift_num. It must not also enter the legacy decorative channel.
			return
		}
	}
	if h.interact == nil {
		result.Ignored++
		return
	}
	count, eventKind, effect := event.LikeNum, "like", ""
	if kind == "live_gift" {
		count, eventKind = event.GiftNum, "gift"
		matches := 0
		for name, id := range map[string]string{"sparkle": h.config.GiftSparkleID, "halo": h.config.GiftHaloID, "celebration": h.config.GiftCelebrationID} {
			if id != "" && event.GiftID == id {
				effect = name
				matches++
			}
		}
		if matches != 1 {
			result.Ignored++
			return
		}
	}
	if count < 1 || count > 1000 {
		result.Rejected++
		return
	}
	nickname := strings.TrimSpace(event.Nickname)
	if nickname == "" {
		nickname = "观众"
	}
	if runes := []rune(nickname); len(runes) > 64 {
		nickname = string(runes[:64])
	}
	digest := sha256.Sum256([]byte(h.config.RoomID + "\x00" + kind + "\x00" + event.MessageID))
	accepted := h.interact(printing.InteractionEvent{EventID: "douyin-effect-" + hex.EncodeToString(digest[:]), UserID: event.UserID, Nickname: nickname, Kind: eventKind, GiftEffect: effect, Count: count, Source: "live"})
	switch {
	case accepted.Duplicate:
		result.Duplicate++
	case accepted.Accepted:
		result.Accepted++
	default:
		result.Rejected++
	}
}

func validHeaderValue(value string) bool {
	if len(value) == 0 || len(value) > 512 {
		return false
	}
	for _, c := range value {
		if c < 33 || c > 126 {
			return false
		}
	}
	return true
}

func validID(value string) bool {
	return strings.TrimSpace(value) != "" && len(value) <= 256 && utf8.ValidString(value)
}

// The order below is the dictionary order of the four specified headers. Never
// re-encode the JSON before verification: whitespace and byte order are signed.
func signature(headers http.Header, body []byte, secret string) string {
	canonical := "x-msg-type=" + headers.Get("x-msg-type") +
		"&x-nonce-str=" + headers.Get("x-nonce-str") +
		"&x-roomid=" + headers.Get("x-roomid") +
		"&x-timestamp=" + headers.Get("x-timestamp")
	digest := md5.New()
	_, _ = io.WriteString(digest, canonical)
	_, _ = digest.Write(body)
	_, _ = io.WriteString(digest, secret)
	return base64.StdEncoding.EncodeToString(digest.Sum(nil))
}

func normalizedTask(room string, event commentEvent, now time.Time) printing.Task {
	return normalizedTaskForKind(room, "live_comment", event, now)
}

func normalizedTaskForKind(room, kind string, event commentEvent, now time.Time) printing.Task {
	// NUL separators prevent concatenation ambiguity; the identifiers contain no
	// user-visible content, and a stable ID allows retries to reach engine dedupe.
	digest := sha256.Sum256([]byte(room + "\x00" + kind + "\x00" + event.MessageID))
	nickname := strings.TrimSpace(event.Nickname)
	if nickname == "" {
		nickname = "观众"
	}
	nicknameRunes := []rune(nickname)
	if len(nicknameRunes) > 64 {
		nickname = string(nicknameRunes[:64])
	}
	avatar := event.AvatarURL
	parsed, err := url.Parse(avatar)
	if len(avatar) > 2048 || err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil {
		avatar = "" // The existing card renderer supplies the local avatar fallback.
	}
	return printing.Task{
		TaskID:    "douyin-" + hex.EncodeToString(digest[:]),
		UserID:    event.UserID,
		Nickname:  nickname,
		AvatarURL: avatar,
		Score:     float64(int(digest[0]) % 101),
		Source:    "live",
		CreatedAt: now.UnixMilli(),
		Tier:      1,
	}
}

func writeError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
