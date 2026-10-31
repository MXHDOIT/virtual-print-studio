package printing

import (
	"encoding/json"
	"fmt"
	"math"
	"sync"
	"testing"
	"time"
)

func testTask(id string) Task {
	return Task{TaskID: id, UserID: "viewer", Nickname: "测试观众", AvatarURL: "/avatars/photo-01.jpg", Score: 88, Source: "mock", CreatedAt: 1700000000000}
}

func control(t *testing.T, e *Engine, action string, value any) {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	if err := e.Control(action, raw); err != nil {
		t.Fatalf("%s: %v", action, err)
	}
}

func submit(t *testing.T, e *Engine, id string, priority int) {
	t.Helper()
	if result := e.Submit(testTask(id), priority, ""); !result.Accepted {
		t.Fatalf("submit %s: %+v", id, result)
	}
}

func assertAccounting(t *testing.T, s State) {
	t.Helper()
	if s.Stats.Received != s.Stats.Accepted+s.Stats.Rejected+s.Stats.Duplicate {
		t.Fatalf("received accounting: %+v", s.Stats)
	}
	inFlight := uint64(len(s.Waiting))
	if s.Active != nil {
		inFlight++
	}
	if s.Stats.Accepted != s.Stats.Completed+s.Stats.Cleared+inFlight {
		t.Fatalf("accepted accounting: %+v, in flight %d", s.Stats, inFlight)
	}
}

func completeActive(t *testing.T, e *Engine, worker string) Job {
	t.Helper()
	s := e.Snapshot()
	if s.Active == nil {
		t.Fatal("no active job")
	}
	job := *s.Active
	if !e.Complete(worker, s.Epoch, job.DispatchID, job.Task.TaskID) {
		t.Fatalf("complete %s failed", job.Task.TaskID)
	}
	assertAccounting(t, e.Snapshot())
	return job
}

func TestPriorityFIFOAndNonPreemption(t *testing.T) {
	e := New()
	submit(t, e, "low-1", 0)
	submit(t, e, "high-1", 10)
	submit(t, e, "high-2", 10)
	submit(t, e, "low-2", 0)
	if !e.RegisterWorker("first") {
		t.Fatal("first worker rejected")
	}
	submit(t, e, "later-high", 10)
	for index, want := range []string{"high-1", "high-2", "later-high", "low-1", "low-2"} {
		job := completeActive(t, e, "first")
		if job.Task.TaskID != want || job.Sequence != uint64(index+1) || job.DispatchID == "" {
			t.Fatalf("position %d: got %+v, want %s", index, job, want)
		}
	}
	if s := e.Snapshot(); s.Active != nil || s.Stats.Completed != 5 || len(s.Users) != 1 || s.Users[0].Completed != 5 {
		t.Fatalf("final state: %+v", s)
	}
}

func TestCapacityCountsOnlyWaitingAndRejectedEventsAreRemembered(t *testing.T) {
	e := New()
	control(t, e, "capacity", 1)
	e.RegisterWorker("worker")
	submit(t, e, "active", 0)
	submit(t, e, "waiting", 0)
	if r := e.Submit(testTask("full"), 0, "event-full"); r.Accepted || r.Duplicate {
		t.Fatalf("queue full: %+v", r)
	}
	completeActive(t, e, "worker")
	if r := e.Submit(testTask("full"), 0, "event-full"); !r.Duplicate || r.Accepted {
		t.Fatalf("retry rejected event: %+v", r)
	}
	s := e.Snapshot()
	if s.Stats.Received != 4 || s.Stats.Rejected != 1 || s.Stats.Duplicate != 1 {
		t.Fatalf("stats: %+v", s.Stats)
	}
	assertAccounting(t, s)
}

func TestEventAndTaskDedupeStillAllowRepeatedUsers(t *testing.T) {
	e := New()
	if r := e.Submit(testTask("task-1"), 0, "event-1"); !r.Accepted {
		t.Fatal(r)
	}
	if r := e.Submit(testTask("task-2"), 0, "event-1"); !r.Duplicate {
		t.Fatal("same event accepted")
	}
	if r := e.Submit(testTask("task-1"), 0, "event-2"); !r.Duplicate {
		t.Fatal("same task accepted")
	}
	submit(t, e, "task-3", 0)
	if s := e.Snapshot(); s.Stats.Accepted != 2 || len(s.Users) != 1 || s.Users[0].Accepted != 2 {
		t.Fatalf("repeat user should be allowed: %+v", s)
	}
}

func TestSingleWorkerDisconnectAndIdempotentAcknowledgement(t *testing.T) {
	e := New()
	submit(t, e, "one", 0)
	submit(t, e, "two", 0)
	if !e.RegisterWorker("old") || e.RegisterWorker("second") || e.RegisterWorker("") {
		t.Fatal("worker ownership failed")
	}
	s := e.Snapshot()
	first := *s.Active
	e.UnregisterWorker("second")
	if !e.Snapshot().WorkerOnline {
		t.Fatal("unrelated disconnect removed owner")
	}
	e.UnregisterWorker("old")
	if e.Complete("old", s.Epoch, first.DispatchID, first.Task.TaskID) {
		t.Fatal("disconnected worker completed")
	}
	if a := e.Snapshot(); a.WorkerOnline || a.Active.DispatchID != first.DispatchID || a.Stats.Completed != 0 {
		t.Fatalf("disconnect lost job: %+v", a)
	}
	if !e.RegisterWorker("new") || e.Snapshot().Active.DispatchID != first.DispatchID {
		t.Fatal("reconnect did not preserve job")
	}
	if e.Complete("old", s.Epoch, first.DispatchID, first.Task.TaskID) ||
		e.Complete("new", s.Epoch, first.DispatchID, "wrong") ||
		e.Complete("new", "old-epoch", first.DispatchID, first.Task.TaskID) {
		t.Fatal("invalid completion accepted")
	}
	completeActive(t, e, "new")
	if !e.Complete("new", s.Epoch, first.DispatchID, first.Task.TaskID) {
		t.Fatal("duplicate completion should acknowledge success")
	}
	if a := e.Snapshot(); a.Stats.Completed != 1 || a.Active.Task.TaskID != "two" {
		t.Fatalf("duplicate ack mutated state: %+v", a)
	}
	e.UnregisterWorker("new")
	e.RegisterWorker("third")
	if !e.Complete("third", s.Epoch, first.DispatchID, first.Task.TaskID) || e.Snapshot().Stats.Completed != 1 {
		t.Fatal("lost acknowledgement could not be retried after reconnect")
	}
}

func TestPauseClearAndReset(t *testing.T) {
	e := New()
	e.RegisterWorker("worker")
	control(t, e, "pause", true)
	submit(t, e, "one", 0)
	submit(t, e, "two", 0)
	if e.Snapshot().Active != nil {
		t.Fatal("paused machine dispatched")
	}
	control(t, e, "pause", false)
	active := e.Snapshot()
	control(t, e, "pause", true)
	completeActive(t, e, "worker")
	if e.Snapshot().Active != nil || len(e.Snapshot().Waiting) != 1 {
		t.Fatal("completion while paused started another task")
	}
	control(t, e, "clear", nil)
	if e.Snapshot().Stats.Cleared != 1 {
		t.Fatal("clear count")
	}
	control(t, e, "auto", true)
	control(t, e, "speed", 2)
	control(t, e, "reset", nil)
	s := e.Snapshot()
	if s.Epoch == active.Epoch || s.Stats != (Stats{}) || !s.WorkerOnline || s.Config.Auto || s.Config.Paused || s.Config.Speed != 2 || len(s.Users) != 0 {
		t.Fatalf("reset: %+v", s)
	}
	if e.Complete("worker", active.Epoch, active.Active.DispatchID, active.Active.Task.TaskID) {
		t.Fatal("pre-reset ack accepted")
	}
	submit(t, e, "one", 0)
	if e.Snapshot().Active.Sequence != 1 {
		t.Fatal("reset sequence")
	}
}

func TestClearRetainsActiveAndDedupe(t *testing.T) {
	e := New()
	e.RegisterWorker("worker")
	submit(t, e, "active", 0)
	submit(t, e, "waiting", 0)
	control(t, e, "clear", nil)
	s := e.Snapshot()
	if s.Active == nil || s.Active.Task.TaskID != "active" || len(s.Waiting) != 0 || s.Stats.Cleared != 1 {
		t.Fatalf("clear: %+v", s)
	}
	if !e.Submit(testTask("waiting"), 0, "").Duplicate {
		t.Fatal("cleared event reaccepted")
	}
	assertAccounting(t, s)
}

func TestInvalidTasksAndControlDoNotPoisonQueue(t *testing.T) {
	e := New()
	mutations := []func(*Task){
		func(t *Task) { t.TaskID = " " }, func(t *Task) { t.UserID = "" },
		func(t *Task) { t.Nickname = "\t" }, func(t *Task) { t.Score = math.NaN() },
		func(t *Task) { t.Score = math.Inf(1) }, func(t *Task) { t.Score = 101 },
		func(t *Task) { t.Score = -1 }, func(t *Task) { t.Source = "unknown" },
		func(t *Task) { t.AvatarURL = "javascript:alert(1)" },
		func(t *Task) { t.AvatarURL = "https://name:password@example.com/a.png" },
		func(t *Task) { t.CreatedAt = -1 },
	}
	for index, mutate := range mutations {
		task := testTask(fmt.Sprint(index))
		mutate(&task)
		if r := e.Submit(task, 0, ""); r.Accepted || r.Duplicate {
			t.Fatalf("invalid %d accepted: %+v", index, r)
		}
	}
	for _, test := range []struct{ action, value string }{
		{"pause", `"true"`}, {"pause", `null`}, {"pause", ` null `}, {"auto", `1`},
		{"speed", `0`}, {"speed", `3.1`}, {"speed", `null`},
		{"capacity", `0`}, {"capacity", `201`}, {"capacity", `1.5`},
		{"interval", `0`}, {"interval", `61`}, {"unknown", `true`},
	} {
		if e.Control(test.action, json.RawMessage(test.value)) == nil {
			t.Errorf("invalid control %s %s accepted", test.action, test.value)
		}
	}
	if e.Submit(testTask("bad-priority"), 11, "").Accepted {
		t.Fatal("invalid priority accepted")
	}
	submit(t, e, "valid", 0)
	s := e.Snapshot()
	if len(s.Waiting) != 1 || s.Config.Speed != 1 || s.Config.MaxWaiting != 30 {
		t.Fatalf("invalid input altered state: %+v", s)
	}
	assertAccounting(t, s)
}

func TestCapacityCannotShrinkPastWaiting(t *testing.T) {
	e := New()
	submit(t, e, "one", 0)
	submit(t, e, "two", 0)
	if e.Control("capacity", json.RawMessage(`1`)) == nil || e.Snapshot().Config.MaxWaiting != 30 {
		t.Fatal("shrunk below waiting count")
	}
}

func TestProgressRequiresActiveLeaseAndDoesNotComplete(t *testing.T) {
	e := New()
	e.RegisterWorker("worker")
	submit(t, e, "one", 0)
	s := e.Snapshot()
	for _, test := range []struct {
		worker, epoch, dispatch, phase string
		progress                       float64
	}{
		{"other", s.Epoch, s.Active.DispatchID, "printing", .5},
		{"worker", "old", s.Active.DispatchID, "printing", .5},
		{"worker", s.Epoch, "wrong", "printing", .5},
		{"worker", s.Epoch, s.Active.DispatchID, "unknown", .5},
		{"worker", s.Epoch, s.Active.DispatchID, "printing", 2},
		{"worker", s.Epoch, s.Active.DispatchID, "printing", math.NaN()},
	} {
		if e.SetProgress(test.worker, test.epoch, test.dispatch, test.phase, test.progress) {
			t.Fatal("invalid progress accepted")
		}
	}
	if !e.SetProgress("worker", s.Epoch, s.Active.DispatchID, "printing", 1) {
		t.Fatal("progress rejected")
	}
	if got := e.Snapshot(); got.Progress.Progress != 1 || got.Stats.Completed != 0 || got.Active == nil {
		t.Fatalf("progress must not imply completion: %+v", got)
	}
}

func TestSnapshotIsDetachedAndSerializesEmptyArrays(t *testing.T) {
	e := New()
	submit(t, e, "one", 0)
	submit(t, e, "two", 0)
	e.RegisterWorker("worker")
	s := e.Snapshot()
	s.Active.Task.Nickname = "mutated"
	s.Waiting[0].Task.Nickname = "mutated"
	s.Users[0].Nickname = "mutated"
	actual := e.Snapshot()
	if actual.Active.Task.Nickname == "mutated" || actual.Waiting[0].Task.Nickname == "mutated" || actual.Users[0].Nickname == "mutated" {
		t.Fatal("snapshot mutation leaked")
	}
	control(t, e, "reset", nil)
	encoded, err := json.Marshal(e.Snapshot())
	if err != nil {
		t.Fatal(err)
	}
	var state map[string]any
	json.Unmarshal(encoded, &state)
	if state["waiting"] == nil || state["users"] == nil {
		t.Fatalf("empty arrays became null: %s", encoded)
	}
}

func TestHistoryExpiresAndRemainsBounded(t *testing.T) {
	e := New()
	now := time.Unix(10000, 0)
	e.now = func() time.Time { return now }
	control(t, e, "capacity", 1)
	submit(t, e, "active-queue", 0)
	e.Submit(testTask("retry"), 0, "event")
	if !e.Submit(testTask("retry"), 0, "event").Duplicate {
		t.Fatal("missing history")
	}
	now = now.Add(retention + time.Second)
	if !e.Submit(testTask("active-queue"), 0, "new-event").Duplicate {
		t.Fatal("queued task became duplicate after history expiry")
	}
	control(t, e, "clear", nil)
	if !e.Submit(testTask("retry"), 0, "event").Accepted {
		t.Fatal("expired history not released")
	}
	for i := 0; i < maxRemembered+50; i++ {
		e.Submit(testTask(fmt.Sprintf("bounded-%d", i)), 0, "")
	}
	if e.seen.order.Len() != maxRemembered || len(e.seen.keys) != maxRemembered || len(e.seen.taskIDs) != maxRemembered {
		t.Fatalf("unbounded history: %d/%d/%d", e.seen.order.Len(), len(e.seen.keys), len(e.seen.taskIDs))
	}
	assertAccounting(t, e.Snapshot())
}

func TestUserAndCompletedHistoryBounds(t *testing.T) {
	e := New()
	e.RegisterWorker("worker")
	for i := 0; i < maxRemembered+10; i++ {
		task := testTask(fmt.Sprintf("task-%d", i))
		task.UserID = fmt.Sprintf("user-%d", i)
		if !e.Submit(task, 0, "").Accepted {
			t.Fatal("submit failed")
		}
		// Avoid copying the bounded user list thousands of times in the test.
		job, epoch := *e.state.Active, e.state.Epoch
		if !e.Complete("worker", epoch, job.DispatchID, job.Task.TaskID) {
			t.Fatal("completion failed")
		}
	}
	if len(e.users) != maxUsers || e.userOrder.Len() != maxUsers || e.completed.order.Len() != maxRemembered {
		t.Fatal("user or completion history unbounded")
	}
	assertAccounting(t, e.Snapshot())
}

func TestSubscriberCoalescingAndCancellation(t *testing.T) {
	e := New()
	updates, cancel := e.Subscribe()
	<-updates // Initial state.
	submit(t, e, "one", 0)
	submit(t, e, "two", 0)
	if len(updates) != 1 {
		t.Fatalf("notifications not coalesced: %d", len(updates))
	}
	<-updates
	cancel()
	cancel()
	if _, open := <-updates; open {
		t.Fatal("subscriber channel not closed")
	}
	submit(t, e, "three", 0)
}

func TestConcurrentSubmissionSnapshotsControlsAndCompletion(t *testing.T) {
	e := New()
	control(t, e, "capacity", 200)
	e.RegisterWorker("worker")
	var wg sync.WaitGroup
	for writer := 0; writer < 8; writer++ {
		wg.Add(1)
		go func(writer int) {
			defer wg.Done()
			for i := 0; i < 300; i++ {
				e.Submit(testTask(fmt.Sprintf("%d-%d", writer, i)), i%11, "")
				e.Snapshot()
				updates, cancel := e.Subscribe()
				<-updates
				cancel()
			}
		}(writer)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < 1000; i++ {
			s := e.Snapshot()
			if s.Active != nil {
				e.Complete("worker", s.Epoch, s.Active.DispatchID, s.Active.Task.TaskID)
			}
			e.Control("speed", json.RawMessage(`2`))
		}
	}()
	wg.Wait()
	assertAccounting(t, e.Snapshot())
}
