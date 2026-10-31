package printing

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestTierTasksKeepFIFOAndStableGiftAcrossRecovery(t *testing.T) {
	e := New()
	for tier := 1; tier <= 4; tier++ {
		task := testTask(fmt.Sprint("tier-", tier))
		task.Tier = tier
		if tier == 4 {
			// Even a valid caller-supplied choice is replaced by the server choice.
			task.GiftID = "cake"
		}
		if result := e.Submit(task, 0, ""); !result.Accepted {
			t.Fatal(result)
		}
	}
	e.RegisterWorker("first")
	for tier := 1; tier <= 3; tier++ {
		job := completeActive(t, e, "first")
		if job.Task.Tier != tier || job.Task.GiftID != "" || job.Priority != 0 {
			t.Fatalf("tier introduced an implicit priority or ornament: %+v", job)
		}
	}
	before := *e.Snapshot().Active
	if before.Task.GiftID != GiftForTask(before.Task.TaskID) || before.Task.Tier != 4 {
		t.Fatalf("missing stable tier 4 ornament: %+v", before)
	}
	e.UnregisterWorker("first")
	e.RegisterWorker("second")
	if after := e.Snapshot().Active; after == nil || *after != before {
		t.Fatalf("reconnect changed the assigned task: %+v", after)
	}
	if result := e.Submit(before.Task, 0, ""); !result.Duplicate {
		t.Fatal("retry accepted a second print")
	}
	completeActive(t, e, "second")
	if e.Snapshot().Stats.Completed != 4 {
		t.Fatal("incorrect completion count")
	}
}

func TestLegacyTasksAndInvalidTierMetadata(t *testing.T) {
	e := New()
	legacy := testTask("legacy")
	if result := e.Submit(legacy, 0, ""); !result.Accepted {
		t.Fatal("legacy task rejected")
	}
	encoded, _ := json.Marshal(e.Snapshot().Waiting[0].Task)
	if strings.Contains(string(encoded), `"tier"`) || strings.Contains(string(encoded), `"giftId"`) {
		t.Fatalf("legacy optional fields were changed: %s", encoded)
	}
	for i, test := range []struct {
		tier int
		gift string
	}{{-1, ""}, {5, ""}, {0, "flower"}, {1, "cake"}, {2, "gold-ingot"}, {3, "fortune-cat"}, {4, "unknown"}} {
		task := testTask(fmt.Sprint("bad-", i))
		task.Tier, task.GiftID = test.tier, test.gift
		if result := e.Submit(task, 0, ""); result.Accepted {
			t.Fatalf("invalid metadata accepted: %+v", task)
		}
	}
	if e.Snapshot().Stats.Accepted != 1 {
		t.Fatal("invalid metadata reached queue")
	}
}

func TestRulesValidationAndFutureOnlyChanges(t *testing.T) {
	e := New()
	task := testTask("queued")
	task.Tier = 4
	e.Submit(task, 0, "")
	before := e.Snapshot()
	rules := Rules{CommentKeyword: " 签到 ", Tier3Gift: GiftRule{ID: " gift-A ", Name: " 礼物甲 "}, Tier4Gift: GiftRule{ID: "gift-B", Name: "礼物乙"}}
	if err := e.SetRules(rules); err != nil {
		t.Fatal(err)
	}
	after := e.Snapshot()
	if after.Rules.CommentKeyword != "签到" || after.Rules.Tier3Gift.ID != "gift-A" || after.Rules.Tier3Gift.Name != "礼物甲" || !reflect.DeepEqual(before.Waiting, after.Waiting) || before.Stats != after.Stats {
		t.Fatalf("rule update changed queue or was not normalized: %+v", after)
	}
	for _, invalid := range []Rules{
		{}, {CommentKeyword: " \n "}, {CommentKeyword: "打\n印"}, {CommentKeyword: strings.Repeat("字", 101)},
		{CommentKeyword: "打印", Tier3Gift: GiftRule{ID: "gift"}},
		{CommentKeyword: "打印", Tier4Gift: GiftRule{Name: "only name"}},
		{CommentKeyword: "打印", Tier3Gift: GiftRule{ID: "same", Name: "甲"}, Tier4Gift: GiftRule{ID: " same ", Name: "乙"}},
		{CommentKeyword: "打印", Tier3Gift: GiftRule{ID: "a", Name: strings.Repeat("名", 65)}},
	} {
		if err := e.SetRules(invalid); err == nil {
			t.Fatalf("invalid rules accepted: %+v", invalid)
		}
		if current := e.Snapshot(); !reflect.DeepEqual(after, current) {
			t.Fatal("invalid rules changed runtime state")
		}
	}
	control(t, e, "reset", nil)
	if e.Rules() != after.Rules {
		t.Fatal("scene reset unexpectedly erased saved rules")
	}
}
