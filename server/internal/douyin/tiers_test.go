package douyin

import (
	"encoding/json"
	"strings"
	"testing"

	"virtualprinter/server/internal/printing"
)

func tierHandler() (*callback, *printing.Engine) {
	engine := printing.New()
	_ = engine.SetRules(printing.Rules{CommentKeyword: "打印", Tier3Gift: printing.GiftRule{ID: "gift-A", Name: "礼物甲"}, Tier4Gift: printing.GiftRule{ID: "gift-B", Name: "礼物乙"}})
	h := configuredHandler(engine.Submit)
	h.config.RulesProvider = engine.Rules
	h.interact = engine.Interact
	return h, engine
}

func TestTierGiftCreatesOneTaskWithAvatarAndNoLegacyEffect(t *testing.T) {
	h, engine := tierHandler()
	h.config.GiftSparkleID = "gift-B" // A tier rule takes precedence, exactly once.
	for _, tc := range []struct {
		gift string
		tier int
	}{{"gift-A", 3}, {"gift-B", 4}} {
		body := `[{"msg_id":"event-` + tc.gift + `","sec_openid":"viewer","nickname":"小鱼","avatar_url":"https://example.com/avatar.jpg","sec_gift_id":"` + tc.gift + `","gift_num":50}]`
		first := readReport(t, perform(h, signedInteraction(h, "live_gift", body)))
		retry := readReport(t, perform(h, signedInteraction(h, "live_gift", body)))
		if first != (report{Accepted: 1}) || retry != (report{Duplicate: 1}) {
			t.Fatalf("one gift event must create one task: %+v %+v", first, retry)
		}
		job := engine.Snapshot().Waiting[len(engine.Snapshot().Waiting)-1]
		if job.Task.Tier != tc.tier || job.Priority != 0 || job.Task.AvatarURL != "https://example.com/avatar.jpg" || job.Task.Nickname != "小鱼" || job.Task.Source != "live" {
			t.Fatalf("gift metadata missing: %+v", job)
		}
		if tc.tier == 4 && job.Task.GiftID != printing.GiftForTask(job.Task.TaskID) {
			t.Fatal("tier 4 did not receive a stable ornament")
		}
	}
	state := engine.Snapshot()
	if state.Stats.Accepted != 2 || len(state.Waiting) != 2 || state.Interactions.Gifts != 0 {
		t.Fatalf("gift count expanded tasks or triggered a second effect: %+v", state)
	}
}

func TestTierRulesAreDynamicAndDoNotReinterpretOldMessages(t *testing.T) {
	h, engine := tierHandler()
	rules := engine.Rules()
	rules.CommentKeyword = "签到"
	if err := engine.SetRules(rules); err != nil {
		t.Fatal(err)
	}
	if result := readReport(t, perform(h, signedRequest(h, commentBody))); result.Ignored != 1 {
		t.Fatal("old keyword still creates a task")
	}
	updated := strings.ReplaceAll(commentBody, "打印", "签到")
	if result := readReport(t, perform(h, signedRequest(h, updated))); result.Accepted != 1 {
		t.Fatal("dynamic keyword did not apply")
	}
	if engine.Snapshot().Waiting[0].Task.Tier != 1 {
		t.Fatal("comment is not tier 1")
	}
	// Identical message IDs in different callback types have separate identity.
	body := `[{"msg_id":"event-1","sec_openid":"viewer","sec_gift_id":"gift-A","gift_num":1}]`
	if result := readReport(t, perform(h, signedInteraction(h, "live_gift", body))); result.Accepted != 1 {
		t.Fatal("comment and gift message IDs collided")
	}
	rules.Tier3Gift, rules.Tier4Gift = rules.Tier4Gift, rules.Tier3Gift
	_ = engine.SetRules(rules)
	if result := readReport(t, perform(h, signedInteraction(h, "live_gift", body))); result.Duplicate != 1 {
		t.Fatal("changing mapping reprinted an old event")
	}
	if engine.Snapshot().Waiting[1].Task.Tier != 3 {
		t.Fatal("queued task was reinterpreted by new rules")
	}
}

func TestTierGiftBoundsDisabledMappingsFollowAndTests(t *testing.T) {
	h, engine := tierHandler()
	for _, tc := range []struct {
		kind, body string
		want       report
	}{
		{"live_gift", `[{"msg_id":"1","sec_openid":"u","sec_gift_id":"gift-A","gift_num":0}]`, report{Rejected: 1}},
		{"live_gift", `[{"msg_id":"2","sec_openid":"u","sec_gift_id":"gift-B","gift_num":1001}]`, report{Rejected: 1}},
		{"live_gift", `[{"msg_id":"3","sec_openid":"u","sec_gift_id":"gift-B","gift_num":1.5}]`, report{Rejected: 1}},
		{"live_gift", `[{"msg_id":"4","sec_openid":"u","sec_gift_id":"gift-B","gift_num":1,"test":true}]`, report{Ignored: 1}},
		{"live_gift", `[{"msg_id":"5","sec_openid":"u","sec_gift_id":"gift-B","gift_num":1,"sec_magic_gift_id":"random"}]`, report{Ignored: 1}},
		{"live_gift", `[{"msg_id":"6","sec_openid":"u","sec_gift_id":"unknown","gift_num":1}]`, report{Ignored: 1}},
		{"live_follow", `[{"msg_id":"7","sec_openid":"u","user_follow_action":1}]`, report{Ignored: 1}},
	} {
		if result := readReport(t, perform(h, signedInteraction(h, tc.kind, tc.body))); result != tc.want {
			t.Fatalf("%s: %+v want %+v", tc.body, result, tc.want)
		}
	}
	if engine.Snapshot().Stats.Received != 0 {
		t.Fatal("unsupported or invalid event submitted a task")
	}
	_ = engine.SetRules(printing.DefaultRules("打印"))
	body := `[{"msg_id":"8","sec_openid":"u","sec_gift_id":"gift-A","gift_num":1}]`
	if result := readReport(t, perform(h, signedInteraction(h, "live_gift", body))); result.Ignored != 1 {
		t.Fatal("disabled tier mapping created a task")
	}
}

func TestTierGiftQueueFullIsTerminalAndNoUnqueuedDecoration(t *testing.T) {
	h, engine := tierHandler()
	_ = engine.Control("capacity", json.RawMessage(`1`))
	for i, want := range []report{{Accepted: 1}, {Rejected: 1}, {Duplicate: 1}} {
		id := "first"
		if i > 0 {
			id = "second"
		}
		body := `[{"msg_id":"` + id + `","sec_openid":"u","sec_gift_id":"gift-B","gift_num":1}]`
		if result := readReport(t, perform(h, signedInteraction(h, "live_gift", body))); result != want {
			t.Fatalf("got %+v want %+v", result, want)
		}
		if i == 1 {
			_ = engine.Control("clear", nil)
		}
	}
	if state := engine.Snapshot(); state.Interactions.Gifts != 0 || state.Stats.Accepted != 1 || len(state.Waiting) != 0 {
		t.Fatalf("rejected event later printed or emitted an effect: %+v", state)
	}
}
