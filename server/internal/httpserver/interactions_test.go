package httpserver

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"virtualprinter/server/internal/printing"
)

func TestMockInteractionsDoNotAffectQueueOrScores(t *testing.T) {
	h := startServer(t, "")
	h.app.Engine.RegisterWorker("test-printer")
	h.app.Engine.Submit(testPrintTask("active"), 0, "")
	h.app.Engine.Submit(testPrintTask("waiting"), 8, "")
	h.app.Engine.Control("speed", json.RawMessage(`2`))
	h.app.Engine.Control("pause", json.RawMessage(`true`))
	before := h.app.Engine.Snapshot()
	for _, body := range []string{
		`{"kind":"like","count":8}`,
		`{"kind":"gift","giftEffect":"sparkle","count":2,"nickname":"小鹿"}`,
		`{"kind":"gift","giftEffect":"halo","count":1}`,
		`{"kind":"gift","giftEffect":"celebration","count":3}`,
	} {
		w := h.request("POST", "/api/interactions/mock", body, h.origin, nil)
		requireStatus(t, w, 200)
		var result printing.Result
		if json.Unmarshal(w.Body.Bytes(), &result) != nil || !result.Accepted {
			t.Fatalf("interaction rejected: %s", w.Body.String())
		}
	}
	after := h.app.Engine.Snapshot()
	if after.Interactions.Likes != 8 || after.Interactions.Gifts != 6 || after.Interactions.Revision != 4 ||
		after.Interactions.Channels.Sparkle.Nickname != "小鹿" || after.Interactions.Channels.Halo.Nickname != "模拟观众" ||
		after.Interactions.Channels.Celebration.Source != "mock" {
		t.Fatalf("interaction state: %+v", after.Interactions)
	}
	before.Interactions, after.Interactions = printing.InteractionState{}, printing.InteractionState{}
	before.Revision, after.Revision = 0, 0
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("decoration changed printing: before=%+v after=%+v", before, after)
	}
}

func TestMockInteractionValidationAndAuthentication(t *testing.T) {
	h := startServer(t, testToken)
	path := "/api/interactions/mock"
	valid := `{"kind":"like","count":1}`
	auth := map[string]string{"Authorization": "Bearer " + testToken}
	requireStatus(t, h.request("POST", path, valid, h.origin, nil), 401)
	requireStatus(t, h.request("POST", path, valid, "", auth), 403)
	requireStatus(t, h.request("POST", path, valid, "https://attacker.invalid", auth), 403)
	before := h.app.Engine.Snapshot()
	for _, body := range []string{
		`{"kind":"like","count":0}`,
		`{"kind":"like","count":1001}`,
		`{"kind":"like","count":1.5}`,
		`{"kind":"like","count":1,"giftEffect":"halo"}`,
		`{"kind":"gift","count":1}`,
		`{"kind":"gift","count":1,"giftEffect":"priority"}`,
		`{"kind":"comment","count":1}`,
		`{"kind":"like","count":1,"source":"live"}`,
		`{"kind":"like","count":1,"eventId":"chosen"}`,
		`{"kind":"like","count":1,"score":100}`,
		`{"kind":"like","count":1,"nickname":"` + strings.Repeat("观", 129) + `"}`,
		`null`,
	} {
		requireStatus(t, h.request("POST", path, body, h.origin, auth), 400)
	}
	if !reflect.DeepEqual(before, h.app.Engine.Snapshot()) {
		t.Fatal("invalid or unauthorized interactions mutated state")
	}
	requireStatus(t, h.request("POST", path, valid, h.origin, auth), 200)
	if got := h.app.Engine.Snapshot(); got.Interactions.Likes != 1 || got.Stats != (printing.Stats{}) {
		t.Fatal("valid mock changed printing statistics")
	}
	// The new route shares the existing mutation rate limit.
	h.app.controlLimit = newLimiter(0, 0)
	requireStatus(t, h.request("POST", path, valid, h.origin, auth), 429)
}

func TestInteractionStateBroadcastAndReset(t *testing.T) {
	h := startServer(t, "")
	observer := h.connect(t, "observer")
	initial := readState(t, observer, func(s printing.State) bool { return s.Interactions.Revision == 0 })
	if initial.State.Interactions.Channels.Like.Source != "mock" {
		t.Fatal("initial channel metadata missing")
	}
	for i := 0; i < 3; i++ {
		requireStatus(t, h.request("POST", "/api/interactions/mock", `{"kind":"like","count":5}`, h.origin, nil), 200)
	}
	changed := readState(t, observer, func(s printing.State) bool { return s.Interactions.Likes == 15 })
	if changed.State.Interactions.Channels.Like.Total != 15 || changed.State.Interactions.Channels.Like.Sequence != 3 || changed.State.Stats != (printing.Stats{}) || changed.State.Active != nil {
		t.Fatalf("broadcast did not preserve merged totals: %+v", changed.State)
	}
	requireStatus(t, h.request("POST", "/api/control", `{"action":"reset"}`, h.origin, nil), 200)
	reset := readState(t, observer, func(s printing.State) bool { return s.Epoch != initial.State.Epoch })
	if reset.State.Interactions.Revision != 0 || reset.State.Interactions.Likes != 0 || reset.State.Interactions.Channels.Like.Count != 0 {
		t.Fatal("reset retained interaction effects")
	}
}

func TestGiftConfigurationUsesExplicitIdentifiers(t *testing.T) {
	t.Setenv("DOUYIN_GIFT_SPARKLE_ID", "")
	t.Setenv("DOUYIN_GIFT_HALO_ID", "")
	t.Setenv("DOUYIN_GIFT_CELEBRATION_ID", "")
	cfg := ConfigFromEnv()
	if cfg.Douyin.GiftSparkleID != "" || cfg.Douyin.GiftHaloID != "" || cfg.Douyin.GiftCelebrationID != "" {
		t.Fatal("gift identifiers must not be guessed")
	}
	t.Setenv("DOUYIN_GIFT_SPARKLE_ID", "verified-sparkle")
	t.Setenv("DOUYIN_GIFT_HALO_ID", "verified-halo")
	t.Setenv("DOUYIN_GIFT_CELEBRATION_ID", "verified-celebration")
	cfg = ConfigFromEnv()
	if cfg.Douyin.GiftSparkleID != "verified-sparkle" || cfg.Douyin.GiftHaloID != "verified-halo" || cfg.Douyin.GiftCelebrationID != "verified-celebration" {
		t.Fatal("configured gift identifiers missing")
	}
}
