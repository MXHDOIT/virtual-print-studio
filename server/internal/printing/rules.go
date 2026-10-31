package printing

import (
	"crypto/sha256"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

type GiftRule struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Rules are account-specific mappings. Names are labels, never gift identifiers.
type Rules struct {
	CommentKeyword string   `json:"commentKeyword"`
	Tier3Gift      GiftRule `json:"tier3Gift"`
	Tier4Gift      GiftRule `json:"tier4Gift"`
}

func DefaultRules(keyword string) Rules {
	keyword = strings.TrimSpace(keyword)
	if keyword == "" {
		keyword = "打印"
	}
	return Rules{CommentKeyword: keyword}
}

func cleanRuleText(value string, maxRunes int) bool {
	if !utf8.ValidString(value) || utf8.RuneCountInString(value) > maxRunes {
		return false
	}
	for _, r := range value {
		if unicode.IsControl(r) {
			return false
		}
	}
	return true
}

func NormalizeRules(rules Rules) (Rules, error) {
	rules.CommentKeyword = strings.TrimSpace(rules.CommentKeyword)
	rules.Tier3Gift.ID, rules.Tier3Gift.Name = strings.TrimSpace(rules.Tier3Gift.ID), strings.TrimSpace(rules.Tier3Gift.Name)
	rules.Tier4Gift.ID, rules.Tier4Gift.Name = strings.TrimSpace(rules.Tier4Gift.ID), strings.TrimSpace(rules.Tier4Gift.Name)
	if rules.CommentKeyword == "" || !cleanRuleText(rules.CommentKeyword, 100) {
		return Rules{}, errors.New("评论文案须为 1～100 个字符，不能包含控制字符。")
	}
	for _, gift := range []GiftRule{rules.Tier3Gift, rules.Tier4Gift} {
		if !cleanRuleText(gift.ID, 256) || !cleanRuleText(gift.Name, 64) || len(gift.ID) > 256 ||
			(gift.ID == "") != (gift.Name == "") {
			return Rules{}, errors.New("每档礼物需同时填写标识和名称，或同时留空禁用；标识最多 256 字符，名称最多 64 字符。")
		}
	}
	if rules.Tier3Gift.ID != "" && rules.Tier3Gift.ID == rules.Tier4Gift.ID {
		return Rules{}, errors.New("第三档和第四档不能使用相同的礼物标识。")
	}
	return rules, nil
}

func (e *Engine) Rules() Rules {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.state.Rules
}

// SetRules changes only future event mapping. Already queued tasks retain their
// tier and ornament. HTTP callers must persist successfully before calling it.
func (e *Engine) SetRules(rules Rules) error {
	normalized, err := NormalizeRules(rules)
	if err != nil {
		return err
	}
	e.mu.Lock()
	defer e.mu.Unlock()
	if normalized != e.state.Rules {
		e.state.Rules = normalized
		e.changed()
	}
	return nil
}

var taskGifts = [...]string{"fortune-cat", "gold-ingot", "flower", "cake"}

func GiftForTask(taskID string) string {
	digest := sha256.Sum256([]byte(taskID))
	return taskGifts[int(digest[0])%len(taskGifts)]
}

func validTier(task Task) bool {
	// Zero is the omitted legacy field and behaves as tier 1.
	if task.Tier < 0 || task.Tier > 4 {
		return false
	}
	if task.Tier != 4 {
		return task.GiftID == ""
	}
	if task.GiftID == "" {
		return true
	}
	for _, gift := range taskGifts {
		if task.GiftID == gift {
			return true
		}
	}
	return false
}
