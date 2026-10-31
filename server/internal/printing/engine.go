// Package printing owns the in-memory queue. Browser animation is a worker of
// this state machine, never the authority for queue or completion statistics.
package printing

import (
	"container/list"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"net/url"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	maxRemembered = 10000
	maxUsers      = 1000
	retention     = 24 * time.Hour
)

type Task struct {
	TaskID    string  `json:"taskId"`
	UserID    string  `json:"userId"`
	Nickname  string  `json:"nickname"`
	AvatarURL string  `json:"avatarUrl"`
	Score     float64 `json:"score"`
	Source    string  `json:"source"`
	CreatedAt int64   `json:"createdAt"`
	Tier      int     `json:"tier,omitempty"`
	GiftID    string  `json:"giftId,omitempty"`
}

type Job struct {
	Task       Task   `json:"task"`
	Priority   int    `json:"priority"`
	Sequence   uint64 `json:"sequence"`
	DispatchID string `json:"dispatchId"`
}

type Result struct {
	Accepted  bool   `json:"accepted"`
	Reason    string `json:"reason,omitempty"`
	Duplicate bool   `json:"duplicate,omitempty"`
}

type Config struct {
	Paused     bool    `json:"paused"`
	Speed      float64 `json:"speed"`
	MaxWaiting int     `json:"maxWaiting"`
	Auto       bool    `json:"auto"`
	Interval   float64 `json:"interval"`
}

// Duplicate is separate from Rejected: Received = Accepted + Rejected + Duplicate.
// Accepted = Completed + Cleared + len(Waiting) + (Active != nil ? 1 : 0).
type Stats struct {
	Received  uint64 `json:"received"`
	Accepted  uint64 `json:"accepted"`
	Completed uint64 `json:"completed"`
	Rejected  uint64 `json:"rejected"`
	Duplicate uint64 `json:"duplicate"`
	Cleared   uint64 `json:"cleared"`
}

type Progress struct {
	Phase    string  `json:"phase"`
	Progress float64 `json:"progress"`
}

type UserStats struct {
	UserID    string `json:"userId"`
	Nickname  string `json:"nickname"`
	Accepted  uint64 `json:"accepted"`
	Completed uint64 `json:"completed"`
}

type State struct {
	Epoch        string           `json:"epoch"`
	Revision     uint64           `json:"revision"`
	Config       Config           `json:"config"`
	Stats        Stats            `json:"stats"`
	Waiting      []Job            `json:"waiting"`
	Active       *Job             `json:"active"`
	WorkerOnline bool             `json:"workerOnline"`
	Progress     Progress         `json:"progress"`
	Users        []UserStats      `json:"users"`
	Interactions InteractionState `json:"interactions"`
	Rules        Rules            `json:"rules"`
}

type record struct {
	key, taskID string
	at          time.Time
}

// history remembers both event keys and task identifiers. It also stores
// terminal rejections, so a retry cannot unpredictably print a rejected event.
type history struct {
	order   *list.List
	keys    map[string]*list.Element
	taskIDs map[string]*list.Element
}

func newHistory() history {
	return history{list.New(), make(map[string]*list.Element), make(map[string]*list.Element)}
}

func (h *history) prune(now time.Time) {
	for el := h.order.Front(); el != nil; el = h.order.Front() {
		r := el.Value.(record)
		if h.order.Len() <= maxRemembered && now.Sub(r.at) < retention {
			break
		}
		if h.keys[r.key] == el {
			delete(h.keys, r.key)
		}
		if h.taskIDs[r.taskID] == el {
			delete(h.taskIDs, r.taskID)
		}
		h.order.Remove(el)
	}
}

func (h *history) contains(key, taskID string, now time.Time) bool {
	h.prune(now)
	return h.keys[key] != nil || h.taskIDs[taskID] != nil
}

func (h *history) add(key, taskID string, now time.Time) {
	el := h.order.PushBack(record{key: key, taskID: taskID, at: now})
	h.keys[key] = el
	h.taskIDs[taskID] = el
	h.prune(now)
}

type Engine struct {
	mu              sync.Mutex
	state           State
	workerID        string
	sequence        uint64
	seen            history
	completed       history
	interactionSeen history
	userOrder       *list.List
	users           map[string]*list.Element
	subscribers     map[chan struct{}]struct{}
	now             func() time.Time
}

func New() *Engine {
	return &Engine{
		state: State{
			Epoch: newID(), Revision: 1,
			Config:       Config{Speed: 1, MaxWaiting: 30, Interval: 15},
			Progress:     Progress{Phase: "idle"},
			Interactions: initialInteractions(),
			Rules:        DefaultRules("打印"),
		},
		seen: newHistory(), completed: newHistory(), interactionSeen: newHistory(), userOrder: list.New(),
		users: make(map[string]*list.Element), subscribers: make(map[chan struct{}]struct{}), now: time.Now,
	}
}

func newID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic("cannot create a secure print session identifier")
	}
	return hex.EncodeToString(b[:])
}

func (e *Engine) Snapshot() State {
	e.mu.Lock()
	defer e.mu.Unlock()
	s := e.state
	s.Waiting = make([]Job, len(e.state.Waiting))
	copy(s.Waiting, e.state.Waiting)
	if e.state.Active != nil {
		active := *e.state.Active
		s.Active = &active
	}
	s.Users = make([]UserStats, 0, len(e.users))
	for el := e.userOrder.Back(); el != nil; el = el.Prev() {
		s.Users = append(s.Users, el.Value.(UserStats))
	}
	return s
}

func validate(task Task) bool {
	if strings.TrimSpace(task.TaskID) == "" || len(task.TaskID) > 256 ||
		strings.TrimSpace(task.UserID) == "" || len(task.UserID) > 256 ||
		strings.TrimSpace(task.Nickname) == "" || utf8.RuneCountInString(task.Nickname) > 128 ||
		len(task.AvatarURL) > 4096 || math.IsNaN(task.Score) || math.IsInf(task.Score, 0) ||
		task.Score < 0 || task.Score > 100 || task.CreatedAt < 0 ||
		(task.Source != "mock" && task.Source != "live") || !validTier(task) {
		return false
	}
	if task.AvatarURL == "" {
		return true // The renderer supplies a fallback avatar.
	}
	u, err := url.Parse(task.AvatarURL)
	return err == nil && u.User == nil && ((u.Scheme == "http" || u.Scheme == "https") && u.Host != "" ||
		u.Scheme == "" && u.Host == "" && strings.HasPrefix(u.Path, "/") && !strings.HasPrefix(task.AvatarURL, "//"))
}

func (e *Engine) Submit(task Task, priority int, dedupeKey string) Result {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.state.Stats.Received++
	defer e.changed()
	if !validate(task) || priority < 0 || priority > 10 || len(dedupeKey) > 1024 {
		e.state.Stats.Rejected++
		return Result{Reason: "任务格式无效，评分须为 0～100，优先级须为 0～10。"}
	}
	// The selected ornament belongs to the task, not to a delivery or browser.
	// A reconnect, retry, or client-supplied ornament never rerolls this choice.
	if task.Tier == 4 {
		task.GiftID = GiftForTask(task.TaskID)
	}
	if dedupeKey == "" {
		dedupeKey = task.TaskID
	}
	now := e.now()
	duplicate := e.seen.contains(dedupeKey, task.TaskID, now)
	// Active/queued tasks remain unique even after bounded history expires.
	if e.state.Active != nil && e.state.Active.Task.TaskID == task.TaskID {
		duplicate = true
	}
	for _, job := range e.state.Waiting {
		if job.Task.TaskID == task.TaskID {
			duplicate = true
			break
		}
	}
	if duplicate {
		e.state.Stats.Duplicate++
		return Result{Reason: "该事件或任务已处理。", Duplicate: true}
	}
	e.seen.add(dedupeKey, task.TaskID, now)
	if len(e.state.Waiting) >= e.state.Config.MaxWaiting {
		e.state.Stats.Rejected++
		return Result{Reason: "等待队列已满，任务已拒绝。"}
	}
	job := Job{Task: task, Priority: priority}
	index := len(e.state.Waiting)
	for i, waiting := range e.state.Waiting {
		if priority > waiting.Priority {
			index = i
			break
		}
	}
	e.state.Waiting = append(e.state.Waiting, Job{})
	copy(e.state.Waiting[index+1:], e.state.Waiting[index:])
	e.state.Waiting[index] = job
	e.state.Stats.Accepted++
	e.updateUser(task, false)
	e.dispatch()
	return Result{Accepted: true}
}

func (e *Engine) dispatch() {
	if e.workerID == "" || e.state.Config.Paused || e.state.Active != nil || len(e.state.Waiting) == 0 {
		return
	}
	job := e.state.Waiting[0]
	copy(e.state.Waiting, e.state.Waiting[1:])
	e.state.Waiting[len(e.state.Waiting)-1] = Job{} // Release avatar and nickname references.
	e.state.Waiting = e.state.Waiting[:len(e.state.Waiting)-1]
	e.sequence++
	job.Sequence, job.DispatchID = e.sequence, newID()
	e.state.Active = &job
	e.state.Progress = Progress{Phase: "loading"}
}

func (e *Engine) RegisterWorker(id string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if id == "" || e.workerID != "" {
		return false
	}
	e.workerID, e.state.WorkerOnline = id, true
	e.dispatch()
	e.changed()
	return true
}

func (e *Engine) UnregisterWorker(id string) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if id == "" || e.workerID != id {
		return
	}
	e.workerID, e.state.WorkerOnline = "", false
	// Keep active job and its dispatch ID until a worker explicitly completes it.
	e.changed()
}

func (e *Engine) Complete(workerID, epoch, dispatchID, taskID string) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if workerID == "" || workerID != e.workerID || epoch != e.state.Epoch || dispatchID == "" || taskID == "" {
		return false
	}
	now := e.now()
	e.completed.prune(now)
	if el := e.completed.keys[dispatchID]; el != nil && el.Value.(record).taskID == taskID {
		return true
	}
	job := e.state.Active
	if job == nil || job.DispatchID != dispatchID || job.Task.TaskID != taskID {
		return false
	}
	e.state.Stats.Completed++
	e.updateUser(job.Task, true)
	e.completed.add(dispatchID, taskID, now)
	e.state.Active = nil
	e.state.Progress = Progress{Phase: "idle"}
	e.dispatch()
	e.changed()
	return true
}

func (e *Engine) SetProgress(workerID, epoch, dispatchID, phase string, progress float64) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if workerID == "" || workerID != e.workerID || epoch != e.state.Epoch || e.state.Active == nil ||
		e.state.Active.DispatchID != dispatchID || math.IsNaN(progress) || math.IsInf(progress, 0) || progress < 0 || progress > 1 {
		return false
	}
	switch phase {
	case "loading", "feeding", "printing", "ejecting", "returning":
	default:
		return false
	}
	next := Progress{Phase: phase, Progress: progress}
	if next != e.state.Progress {
		e.state.Progress = next
		e.changed()
	}
	return true
}

func decode(value json.RawMessage, target any) error {
	if len(value) == 0 || strings.TrimSpace(string(value)) == "null" {
		return errors.New("缺少有效的控制参数。")
	}
	if err := json.Unmarshal(value, target); err != nil {
		return errors.New("控制参数类型不正确。")
	}
	return nil
}

func (e *Engine) Control(action string, value json.RawMessage) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	switch action {
	case "pause", "auto":
		var enabled bool
		if err := decode(value, &enabled); err != nil {
			return err
		}
		if action == "pause" {
			e.state.Config.Paused = enabled
			e.dispatch()
		} else {
			e.state.Config.Auto = enabled
		}
	case "speed":
		var speed float64
		if err := decode(value, &speed); err != nil {
			return err
		}
		if speed < 0.25 || speed > 3 {
			return errors.New("打印速度须为 0.25～3。")
		}
		e.state.Config.Speed = speed
	case "capacity":
		var capacity int
		if err := decode(value, &capacity); err != nil {
			return err
		}
		if capacity < 1 || capacity > 200 || capacity < len(e.state.Waiting) {
			return errors.New("队列容量须为 1～200，且不能小于当前等待数量。")
		}
		e.state.Config.MaxWaiting = capacity
	case "interval":
		var interval float64
		if err := decode(value, &interval); err != nil {
			return err
		}
		if interval < 1 || interval > 60 {
			return errors.New("自动事件间隔须为 1～60 秒。")
		}
		e.state.Config.Interval = interval
	case "clear":
		e.state.Stats.Cleared += uint64(len(e.state.Waiting))
		e.state.Waiting = nil
	case "reset":
		e.state.Epoch = newID()
		e.state.Active, e.state.Waiting = nil, nil
		e.state.Stats, e.sequence = Stats{}, 0
		e.state.Config.Auto, e.state.Config.Paused = false, false
		e.state.Progress = Progress{Phase: "idle"}
		e.seen, e.completed = newHistory(), newHistory()
		e.interactionSeen = newHistory()
		e.state.Interactions = initialInteractions()
		e.userOrder.Init()
		e.users = make(map[string]*list.Element)
	default:
		return errors.New("未知控制操作。")
	}
	e.changed()
	return nil
}

func (e *Engine) updateUser(task Task, complete bool) {
	el := e.users[task.UserID]
	if el == nil {
		el = e.userOrder.PushBack(UserStats{UserID: task.UserID})
		e.users[task.UserID] = el
	}
	user := el.Value.(UserStats)
	user.Nickname = task.Nickname
	if complete {
		user.Completed++
	} else {
		user.Accepted++
	}
	el.Value = user
	e.userOrder.MoveToBack(el)
	if e.userOrder.Len() > maxUsers {
		oldest := e.userOrder.Front()
		delete(e.users, oldest.Value.(UserStats).UserID)
		e.userOrder.Remove(oldest)
	}
}

// Subscribe coalesces updates for slow observers. The consumer reads the latest
// Snapshot after a notification instead of building an unbounded event backlog.
func (e *Engine) Subscribe() (<-chan struct{}, func()) {
	e.mu.Lock()
	defer e.mu.Unlock()
	ch := make(chan struct{}, 1)
	e.subscribers[ch] = struct{}{}
	ch <- struct{}{}
	var once sync.Once
	return ch, func() {
		once.Do(func() {
			e.mu.Lock()
			defer e.mu.Unlock()
			delete(e.subscribers, ch)
			close(ch)
		})
	}
}

func (e *Engine) changed() {
	e.state.Revision++
	for ch := range e.subscribers {
		select {
		case ch <- struct{}{}:
		default:
		}
	}
}
