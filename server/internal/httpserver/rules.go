package httpserver

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"

	"virtualprinter/server/internal/printing"
)

// Pointers distinguish an omitted field from an explicitly disabled gift rule.
type rulesDocument struct {
	CommentKeyword *string            `json:"commentKeyword"`
	Tier3Gift      *printing.GiftRule `json:"tier3Gift"`
	Tier4Gift      *printing.GiftRule `json:"tier4Gift"`
}

func (d rulesDocument) rules() (printing.Rules, error) {
	if d.CommentKeyword == nil || d.Tier3Gift == nil || d.Tier4Gift == nil {
		return printing.Rules{}, errors.New("请同时提交评论文案、第三档和第四档礼物配置。")
	}
	return printing.NormalizeRules(printing.Rules{CommentKeyword: *d.CommentKeyword, Tier3Gift: *d.Tier3Gift, Tier4Gift: *d.Tier4Gift})
}

func loadRules(path string, defaults printing.Rules) (printing.Rules, error) {
	if path == "" {
		return printing.NormalizeRules(defaults)
	}
	file, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return printing.NormalizeRules(defaults)
	}
	if err != nil {
		return printing.Rules{}, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, (16<<10)+1))
	if err != nil {
		return printing.Rules{}, err
	}
	if len(data) > 16<<10 {
		return printing.Rules{}, errors.New("互动规则文件超过 16 KiB")
	}
	var document rulesDocument
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&document); err != nil {
		return printing.Rules{}, fmt.Errorf("规则文件格式无效: %w", err)
	}
	if decoder.Decode(new(any)) != io.EOF {
		return printing.Rules{}, errors.New("规则文件只能包含一个 JSON 对象")
	}
	return document.rules()
}

func saveRules(path string, rules printing.Rules) error {
	if path == "" {
		return nil
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(rules, "", "  ")
	if err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".interaction-rules-*.tmp")
	if err != nil {
		return err
	}
	temp := file.Name()
	defer os.Remove(temp)
	if _, err = file.Write(append(data, '\n')); err == nil {
		err = file.Sync()
	}
	closeErr := file.Close()
	if err != nil {
		return err
	}
	if closeErr != nil {
		return closeErr
	}
	// The temporary file is on the same filesystem and private (0600). A failed
	// write/rename leaves the previous file and the runtime rules untouched.
	return os.Rename(temp, path)
}

func (s *Server) tierRoutes() {
	s.mux.HandleFunc("POST /api/rules", s.protect(true, func(w http.ResponseWriter, r *http.Request) {
		var document rulesDocument
		if !decode(w, r, &document) {
			return
		}
		rules, err := document.rules()
		if err != nil {
			fail(w, 400, err.Error())
			return
		}
		s.controlMu.Lock()
		err = saveRules(s.cfg.RulesFile, rules)
		if err == nil {
			err = s.Engine.SetRules(rules)
		}
		s.controlMu.Unlock()
		if err != nil {
			fail(w, 500, "规则保存失败，运行中的规则保持不变；请检查规则文件目录权限。")
			return
		}
		writeJSON(w, 200, s.state())
	}))
	s.mux.HandleFunc("POST /api/tiers/mock", s.protect(true, func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Tier     int `json:"tier"`
			Count    int `json:"count"`
			Priority int `json:"priority"`
		}
		if !decode(w, r, &req) {
			return
		}
		if req.Tier < 1 || req.Tier > 4 || req.Count < 1 || req.Count > 10 || req.Priority < 0 || req.Priority > 10 {
			fail(w, 400, "tier 必须为 1～4，count 必须为 1～10，priority 必须为 0～10。")
			return
		}
		results := make([]printing.Result, 0, req.Count)
		for i := 0; i < req.Count; i++ {
			results = append(results, s.mockTier(req.Tier, req.Priority))
		}
		writeJSON(w, 200, map[string]any{"results": results})
	}))
}
