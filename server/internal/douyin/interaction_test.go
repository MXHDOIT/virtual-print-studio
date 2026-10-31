package douyin

import (
	"encoding/json"
	"net/http"
	"reflect"
	"testing"

	"virtualprinter/server/internal/printing"
)

func signedInteraction(h *callback, kind, body string) *http.Request {
	r := signedRequest(h, body)
	r.Header.Set("x-msg-type", kind)
	r.Header.Set("x-signature", signature(r.Header, []byte(body), h.config.Secret))
	return r
}

func TestLikeAndGiftCallbacksUseIndependentEffects(t *testing.T) {
	engine := printing.New()
	readReport(t, perform(configuredHandler(engine.Submit), signedRequest(configuredHandler(engine.Submit), commentBody)))
	before := engine.Snapshot()
	h := configuredHandler(engine.Submit)
	h.interact = engine.Interact
	h.config.GiftSparkleID, h.config.GiftHaloID, h.config.GiftCelebrationID = "verified-sparkle", "verified-halo", "verified-celebration"
	for _, tc := range []struct{ kind, body string }{
		{"live_like", `[{"msg_id":"same-message","sec_openid":"u","nickname":"小鱼","like_num":20}]`},
		{"live_gift", `[{"msg_id":"same-message","sec_openid":"u","nickname":"小鱼","sec_gift_id":"verified-sparkle","gift_num":2}]`},
		{"live_gift", `[{"msg_id":"second","sec_openid":"u","sec_gift_id":"verified-halo","gift_num":1}]`},
		{"live_gift", `[{"msg_id":"third","sec_openid":"u","sec_gift_id":"verified-celebration","gift_num":1}]`},
	} {
		first := readReport(t, perform(h, signedInteraction(h, tc.kind, tc.body)))
		replay := readReport(t, perform(h, signedInteraction(h, tc.kind, tc.body)))
		if first.Accepted != 1 || replay.Duplicate != 1 {
			t.Fatalf("effect/replay: %+v %+v", first, replay)
		}
	}
	after := engine.Snapshot()
	if !reflect.DeepEqual(before.Waiting, after.Waiting) || before.Stats != after.Stats || before.Config != after.Config || after.Active != nil {
		t.Fatal("effects changed print queue, score or settings")
	}
	// Verify via the public wire shape rather than relying on Go field layout.
	b, _ := json.Marshal(after)
	var wire struct {
		Interactions struct {
			Likes, Gifts int
			Channels     map[string]struct {
				Total            int
				Source, Nickname string
			}
		}
	}
	_ = json.Unmarshal(b, &wire)
	if wire.Interactions.Likes != 20 || wire.Interactions.Gifts != 4 || wire.Interactions.Channels["sparkle"].Total != 2 || wire.Interactions.Channels["halo"].Nickname != "观众" || wire.Interactions.Channels["like"].Source != "live" {
		t.Fatalf("wrong effects: %s", b)
	}
}

func TestInteractionCallbackDoesNotGuessGiftIDsOrAcceptInvalidCounts(t *testing.T) {
	engine := printing.New()
	h := configuredHandler(engine.Submit)
	h.interact = engine.Interact
	h.config.GiftSparkleID = "verified-only"
	for _, tc := range []struct {
		kind, body string
		want       report
	}{
		{"live_gift", `[{"msg_id":"1","sec_openid":"u","sec_gift_id":"unknown","gift_num":1,"gift_value":1}]`, report{Ignored: 1}},
		{"live_gift", `[{"msg_id":"2","sec_openid":"u","sec_gift_id":"verified-only","gift_num":1,"sec_magic_gift_id":"lucky"}]`, report{Ignored: 1}},
		{"live_gift", `[{"msg_id":"3","sec_openid":"u","sec_gift_id":"verified-only","gift_num":1,"test":true}]`, report{Ignored: 1}},
		{"live_like", `[{"msg_id":"4","sec_openid":"u","like_num":0},{"msg_id":"5","sec_openid":"u","like_num":1001},{"msg_id":"6","sec_openid":"u","like_num":1.5}]`, report{Rejected: 3}},
		{"live_like", `[null,{"msg_id":"7","sec_openid":"","like_num":1}]`, report{Rejected: 2}},
	} {
		if got := readReport(t, perform(h, signedInteraction(h, tc.kind, tc.body))); got != tc.want {
			t.Fatalf("got %+v want %+v", got, tc.want)
		}
	}
	h.config.GiftHaloID = "verified-only"
	if got := readReport(t, perform(h, signedInteraction(h, "live_gift", `[{"msg_id":"8","sec_openid":"u","sec_gift_id":"verified-only","gift_num":1}]`))); got.Ignored != 1 {
		t.Fatalf("ambiguous mapping must be ignored: %+v", got)
	}
	if state := engine.Snapshot(); state.Stats.Received != 0 || state.Interactions.Likes != 0 || state.Interactions.Gifts != 0 {
		t.Fatal("ignored events changed counters")
	}
}

func TestForgedInteractionCallbackCannotReachEffects(t *testing.T) {
	h := configuredHandler(acceptTask)
	h.interact = func(printing.InteractionEvent) printing.Result {
		t.Fatal("forged effect reached engine")
		return printing.Result{}
	}
	body := `[{"msg_id":"1","sec_openid":"u","like_num":1}]`
	r := signedInteraction(h, "live_like", body)
	r.Header.Set("x-signature", "forged")
	if got := perform(h, r); got.Code != 403 {
		t.Fatalf("want 403, got %d", got.Code)
	}
}
