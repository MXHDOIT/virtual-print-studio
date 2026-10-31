package printing

import (
	"strings"
	"unicode/utf8"
)

// InteractionEvent changes decoration only. It must never become a print task,
// alter a score, or affect queue priority or printer speed.
type InteractionEvent struct {
	EventID    string `json:"eventId"`
	UserID     string `json:"userId"`
	Nickname   string `json:"nickname"`
	Kind       string `json:"kind"`
	GiftEffect string `json:"giftEffect,omitempty"`
	Count      int    `json:"count"`
	Source     string `json:"source"`
}

type EffectChannel struct {
	Sequence uint64 `json:"sequence"`
	Total    uint64 `json:"total"`
	Nickname string `json:"nickname"`
	Source   string `json:"source"`
	Count    int    `json:"count"`
}

type EffectChannels struct {
	Like        EffectChannel `json:"like"`
	Sparkle     EffectChannel `json:"sparkle"`
	Halo        EffectChannel `json:"halo"`
	Celebration EffectChannel `json:"celebration"`
}

// Cumulative totals let clients merge bursts when state notifications are
// coalesced. Only the latest event's attribution is retained per channel.
// Every field is a value, so copying State also detaches this entire object.
type InteractionState struct {
	Revision uint64         `json:"revision"`
	Likes    uint64         `json:"likes"`
	Gifts    uint64         `json:"gifts"`
	Channels EffectChannels `json:"channels"`
}

func initialInteractions() InteractionState {
	return InteractionState{Channels: EffectChannels{
		Like: EffectChannel{Source: "mock"}, Sparkle: EffectChannel{Source: "mock"},
		Halo: EffectChannel{Source: "mock"}, Celebration: EffectChannel{Source: "mock"},
	}}
}

func validInteraction(event InteractionEvent) bool {
	if strings.TrimSpace(event.EventID) == "" || len(event.EventID) > 256 ||
		strings.TrimSpace(event.UserID) == "" || len(event.UserID) > 256 ||
		strings.TrimSpace(event.Nickname) == "" || utf8.RuneCountInString(event.Nickname) > 128 ||
		event.Count < 1 || event.Count > 1000 || (event.Source != "mock" && event.Source != "live") {
		return false
	}
	if event.Kind == "like" {
		return event.GiftEffect == ""
	}
	if event.Kind != "gift" {
		return false
	}
	return event.GiftEffect == "sparkle" || event.GiftEffect == "halo" || event.GiftEffect == "celebration"
}

func (e *Engine) Interact(event InteractionEvent) Result {
	e.mu.Lock()
	defer e.mu.Unlock()
	if !validInteraction(event) {
		return Result{Reason: "互动事件无效：数量须为 1～1000，点赞不携带礼物装饰，礼物须指定有效装饰类型。"}
	}
	now := e.now()
	if e.interactionSeen.contains(event.EventID, event.EventID, now) {
		return Result{Reason: "该互动事件已处理。", Duplicate: true}
	}
	e.interactionSeen.add(event.EventID, event.EventID, now)
	interaction := &e.state.Interactions
	var channel *EffectChannel
	if event.Kind == "like" {
		channel = &interaction.Channels.Like
		interaction.Likes += uint64(event.Count)
	} else {
		interaction.Gifts += uint64(event.Count)
		switch event.GiftEffect {
		case "sparkle":
			channel = &interaction.Channels.Sparkle
		case "halo":
			channel = &interaction.Channels.Halo
		case "celebration":
			channel = &interaction.Channels.Celebration
		}
	}
	channel.Sequence++
	channel.Total += uint64(event.Count)
	channel.Nickname, channel.Source, channel.Count = event.Nickname, event.Source, event.Count
	interaction.Revision++
	e.changed()
	return Result{Accepted: true}
}
