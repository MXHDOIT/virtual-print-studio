package printing

import (
	"fmt"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

func interactionEvent(id, kind, effect string, count int) InteractionEvent {
	return InteractionEvent{EventID: id, UserID: "viewer", Nickname: "互动观众", Kind: kind, GiftEffect: effect, Count: count, Source: "mock"}
}

func assertPrintStateUnchanged(t *testing.T, before, after State) {
	t.Helper()
	// Revisions notify observers of decorations, but all printing state is fixed.
	before.Revision, after.Revision = 0, 0
	before.Interactions, after.Interactions = InteractionState{}, InteractionState{}
	if !reflect.DeepEqual(before, after) {
		t.Fatalf("interaction changed print state:\nbefore: %+v\nafter: %+v", before, after)
	}
}

func TestInteractionsAccumulateAndLeavePrintingUntouched(t *testing.T) {
	e := New()
	e.RegisterWorker("printer")
	submit(t, e, "active", 0)
	submit(t, e, "waiting", 7)
	control(t, e, "speed", 2)
	control(t, e, "pause", true)
	before := e.Snapshot()
	for _, event := range []InteractionEvent{
		interactionEvent("likes-1", "like", "", 7),
		interactionEvent("likes-2", "like", "", 2),
		interactionEvent("sparkle-1", "gift", "sparkle", 3),
		interactionEvent("halo-1", "gift", "halo", 2),
		interactionEvent("celebration-1", "gift", "celebration", 1),
	} {
		if result := e.Interact(event); !result.Accepted {
			t.Fatalf("event rejected: %+v", result)
		}
	}
	after := e.Snapshot()
	assertPrintStateUnchanged(t, before, after)
	i := after.Interactions
	if i.Revision != 5 || i.Likes != 9 || i.Gifts != 6 || i.Channels.Like.Sequence != 2 || i.Channels.Like.Total != 9 || i.Channels.Like.Count != 2 ||
		i.Channels.Sparkle.Total != 3 || i.Channels.Halo.Total != 2 || i.Channels.Celebration.Total != 1 {
		t.Fatalf("interaction totals: %+v", i)
	}
	if after.Revision != before.Revision+5 || i.Channels.Like.Nickname != "互动观众" || i.Channels.Like.Source != "mock" {
		t.Fatal("revision or attribution missing")
	}
	assertAccounting(t, after)
}

func TestInteractionDedupeIsIndependentOfPrintDedupe(t *testing.T) {
	e := New()
	event := interactionEvent("shared-id", "like", "", 10)
	if !e.Interact(event).Accepted {
		t.Fatal("first interaction rejected")
	}
	before := e.Snapshot()
	if r := e.Interact(event); r.Accepted || !r.Duplicate {
		t.Fatalf("duplicate interaction: %+v", r)
	}
	if !reflect.DeepEqual(before, e.Snapshot()) {
		t.Fatal("duplicate interaction changed state")
	}
	// The separate event stream may use the same identifier without preventing a print.
	submit(t, e, "shared-id", 0)
	submit(t, e, "print-first", 0)
	if !e.Interact(interactionEvent("print-first", "gift", "halo", 1)).Accepted {
		t.Fatal("print history interfered with interaction")
	}
	if got := e.Snapshot(); got.Stats.Received != 2 || got.Stats.Accepted != 2 || got.Stats.Duplicate != 0 || got.Interactions.Revision != 2 {
		t.Fatalf("independent accounting: %+v", got)
	}
}

func TestInteractionValidationRejectsWithoutChangingAnyState(t *testing.T) {
	e := New()
	mutations := []func(*InteractionEvent){
		func(v *InteractionEvent) { v.EventID = " " },
		func(v *InteractionEvent) { v.EventID = strings.Repeat("x", 257) },
		func(v *InteractionEvent) { v.UserID = "" },
		func(v *InteractionEvent) { v.UserID = strings.Repeat("x", 257) },
		func(v *InteractionEvent) { v.Nickname = " " },
		func(v *InteractionEvent) { v.Nickname = strings.Repeat("观", 129) },
		func(v *InteractionEvent) { v.Count = 0 },
		func(v *InteractionEvent) { v.Count = 1001 },
		func(v *InteractionEvent) { v.Kind = "comment" },
		func(v *InteractionEvent) { v.GiftEffect = "halo" },
		func(v *InteractionEvent) { v.Source = "unknown" },
		func(v *InteractionEvent) { v.Kind = "gift" },
		func(v *InteractionEvent) { v.Kind = "gift"; v.GiftEffect = "priority" },
	}
	before := e.Snapshot()
	for _, mutate := range mutations {
		event := interactionEvent("retry-valid", "like", "", 1)
		mutate(&event)
		if r := e.Interact(event); r.Accepted || r.Duplicate || r.Reason == "" {
			t.Fatalf("invalid interaction accepted: %+v", event)
		}
	}
	if !reflect.DeepEqual(before, e.Snapshot()) {
		t.Fatal("invalid event changed state")
	}
	// Invalid input must not consume an otherwise valid event identifier.
	if !e.Interact(interactionEvent("retry-valid", "like", "", 1000)).Accepted {
		t.Fatal("validation failure poisoned deduplication")
	}
}

func TestInteractionResetSnapshotIsolationAndNotifications(t *testing.T) {
	e := New()
	updates, cancel := e.Subscribe()
	defer cancel()
	<-updates
	event := interactionEvent("one", "gift", "celebration", 8)
	event.Source, event.Nickname = "live", "真实观众"
	e.Interact(event)
	select {
	case <-updates:
	default:
		t.Fatal("interaction did not notify observers")
	}
	snapshot := e.Snapshot()
	if snapshot.Interactions.Channels.Celebration.Source != "live" || snapshot.Interactions.Channels.Celebration.Nickname != "真实观众" {
		t.Fatal("live attribution missing")
	}
	snapshot.Interactions.Channels.Celebration.Nickname = "changed"
	snapshot.Interactions.Gifts = 999
	if current := e.Snapshot(); current.Interactions.Gifts != 8 || current.Interactions.Channels.Celebration.Nickname == "changed" {
		t.Fatal("snapshot mutation affected engine")
	}
	control(t, e, "reset", nil)
	if got := e.Snapshot().Interactions; got != initialInteractions() {
		t.Fatalf("reset retained effects: %+v", got)
	}
	if !e.Interact(event).Accepted {
		t.Fatal("reset retained deduplication")
	}
}

func TestInteractionHistoryBoundAndExpiry(t *testing.T) {
	e := New()
	now := time.Unix(10000, 0)
	e.now = func() time.Time { return now }
	event := interactionEvent("expires", "like", "", 1)
	e.Interact(event)
	now = now.Add(retention + time.Second)
	if !e.Interact(event).Accepted {
		t.Fatal("expired interaction record retained")
	}
	for i := 0; i < maxRemembered+50; i++ {
		if !e.Interact(interactionEvent(fmt.Sprint(i), "like", "", 1)).Accepted {
			t.Fatal("new event rejected")
		}
	}
	if e.interactionSeen.order.Len() != maxRemembered || len(e.interactionSeen.keys) != maxRemembered || len(e.interactionSeen.taskIDs) != maxRemembered {
		t.Fatal("interaction history grew without bound")
	}
	if e.Snapshot().Stats != (Stats{}) || len(e.Snapshot().Users) != 0 {
		t.Fatal("interactions updated printing counters")
	}
}

func TestConcurrentInteractionsAndPrintingKeepExactTotals(t *testing.T) {
	e := New()
	control(t, e, "capacity", 200)
	e.RegisterWorker("printer")
	var wg sync.WaitGroup
	for worker := 0; worker < 4; worker++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			for index := 0; index < 200; index++ {
				e.Interact(interactionEvent(fmt.Sprintf("event-%d-%d", worker, index), "like", "", 2))
				e.Snapshot()
			}
		}(worker)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for index := 0; index < 100; index++ {
			e.Submit(testTask(fmt.Sprintf("task-%d", index)), 0, "")
			s := e.Snapshot()
			if s.Active != nil {
				e.Complete("printer", s.Epoch, s.Active.DispatchID, s.Active.Task.TaskID)
			}
		}
	}()
	wg.Wait()
	s := e.Snapshot()
	if s.Interactions.Likes != 1600 || s.Interactions.Revision != 800 || s.Stats.Received != 100 || s.Stats.Completed != 100 {
		t.Fatalf("concurrent counts: interactions=%+v printing=%+v", s.Interactions, s.Stats)
	}
	assertAccounting(t, s)
}
