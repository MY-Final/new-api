package model

import (
	"cmp"
	"context"
	"errors"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const modelCategoriesOption = "ModelCategories"

var (
	ErrCategoryConflict = errors.New("stale model category revision")
	categoryColor       = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
)

type CategoryLabel struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Icon  string `json:"icon"`
	Color string `json:"color"`
	Sort  int    `json:"sort"`
}

type ModelCategory struct {
	CategoryLabel
	Patterns []string `json:"patterns"`
	Models   []string `json:"models"`
	Enabled  bool     `json:"enabled"`
	Visible  bool     `json:"visible"`
}

type ModelCategoryConfig struct {
	Revision   string              `json:"revision"`
	Categories []ModelCategory     `json:"categories"`
	Overrides  map[string][]string `json:"overrides"`
}

func defaultModelCategories() ModelCategoryConfig {
	config := ModelCategoryConfig{Revision: "initial", Overrides: map[string][]string{}}
	for _, label := range []CategoryLabel{
		{"claude", "Claude", "Claude", "#D97757", 10},
		{"gpt", "GPT", "OpenAI", "#10A37F", 20},
		{"gemini", "Gemini", "Gemini", "#4285F4", 30},
		{"deepseek", "DeepSeek", "DeepSeek", "#4D6BFE", 40},
		{"kimi", "Kimi", "Kimi", "#18181B", 50},
		{"glm", "GLM", "Zhipu", "#3859FF", 60},
		{"grok", "Grok", "Grok", "#27272A", 70},
	} {
		patterns := []string{"*" + label.ID + "*"}
		switch label.ID {
		case "gpt":
			patterns = []string{"gpt-*", "*/gpt-*", "chatgpt-*", "codex-*", "o1", "o1-*", "o3", "o3-*", "o4-*"}
		case "kimi":
			patterns = append(patterns, "moonshot-*")
		}
		config.Categories = append(config.Categories, ModelCategory{CategoryLabel: label, Patterns: patterns, Models: []string{}, Enabled: true, Visible: true})
	}
	return config
}

func (config ModelCategoryConfig) Valid() bool {
	if config.Revision == "" || config.Categories == nil || config.Overrides == nil || len(config.Categories) > 256 {
		return false
	}
	ids := make(map[string]bool)
	patterns := 0
	for _, category := range config.Categories {
		if strings.TrimSpace(category.ID) == "" || len(category.ID) > 128 || ids[category.ID] {
			return false
		}
		if strings.TrimSpace(category.Name) == "" || len(category.Name) > 256 || len(category.Icon) > 128 || !categoryColor.MatchString(category.Color) {
			return false
		}
		ids[category.ID] = true
		patterns += len(category.Patterns)
		if category.Patterns == nil || category.Models == nil || patterns > 1024 {
			return false
		}
		for _, list := range [][]string{category.Patterns, category.Models} {
			for _, value := range list {
				if strings.TrimSpace(value) == "" || len(value) > 1024 {
					return false
				}
			}
		}
	}
	for key, override := range config.Overrides {
		id, err := strconv.Atoi(key)
		if err != nil || id <= 0 || strconv.Itoa(id) != key || override == nil {
			return false
		}
		for _, category := range override {
			if !ids[category] {
				return false
			}
		}
	}
	return true
}

func LoadModelCategories(ctx context.Context) (ModelCategoryConfig, error) {
	var option Option
	result := DB.WithContext(ctx).Where(&Option{Key: modelCategoriesOption}).Limit(1).Find(&option)
	if result.Error != nil {
		return ModelCategoryConfig{}, result.Error
	}
	if result.RowsAffected == 0 {
		return defaultModelCategories(), nil
	}
	var config ModelCategoryConfig
	if err := common.UnmarshalJsonStr(option.Value, &config); err != nil {
		return config, err
	}
	if !config.Valid() {
		return config, errors.New("invalid stored model categories")
	}
	return config, nil
}

func SaveModelCategories(ctx context.Context, config ModelCategoryConfig) (ModelCategoryConfig, error) {
	previous := config.Revision
	config.Revision = common.GetUUID()
	encoded, err := common.Marshal(config)
	if err != nil {
		return config, err
	}
	err = DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Materialize the row before locking. Starting with a write also avoids
		// upgrading competing SQLite read transactions to writers.
		seed, err := common.Marshal(defaultModelCategories())
		if err != nil {
			return err
		}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&Option{Key: modelCategoriesOption, Value: string(seed)}).Error; err != nil {
			return err
		}
		var option Option
		if err := lockForUpdate(tx).Where(&Option{Key: modelCategoriesOption}).Take(&option).Error; err != nil {
			return err
		}
		var current struct {
			Revision string `json:"revision"`
		}
		if err := common.UnmarshalJsonStr(option.Value, &current); err != nil {
			return err
		}
		if current.Revision != previous {
			return ErrCategoryConflict
		}
		return tx.Model(&option).Update("value", string(encoded)).Error
	})
	return config, err
}

type GroupCategories struct {
	Categories []CategoryLabel     `json:"categories"`
	Groups     map[string][]string `json:"groups"`
}

func (config ModelCategoryConfig) ForGroups(ctx context.Context, groups []string) (GroupCategories, error) {
	result := GroupCategories{Categories: []CategoryLabel{}, Groups: map[string][]string{}}
	matches := make(map[string]map[string]bool)
	for _, group := range groups {
		matches[group] = map[string]bool{}
		result.Groups[group] = []string{}
	}
	if len(groups) == 0 {
		return result, nil
	}
	db := DB.WithContext(ctx)
	enabled := db.Model(&Channel{}).Select("id").Where("status = ?", common.ChannelStatusEnabled)
	var abilities []Ability
	err := db.Select("group", "model", "channel_id").Where(map[string]any{"group": groups, "enabled": true}).Where("channel_id IN (?)", enabled).Find(&abilities).Error
	if err != nil {
		return result, err
	}
	// Match a model once even when multiple channels or groups offer it.
	auto := map[string]map[string]bool{}
	for _, ability := range abilities {
		// SQL collations can include differently cased group names.
		group, ok := matches[ability.Group]
		if !ok {
			continue
		}
		if ids, manual := config.Overrides[strconv.Itoa(ability.ChannelId)]; manual {
			for _, id := range ids {
				group[id] = true
			}
			continue
		}
		if auto[ability.Model] == nil {
			auto[ability.Model] = map[string]bool{}
		}
		auto[ability.Model][ability.Group] = true
	}
	categories := slices.Clone(config.Categories)
	slices.SortStableFunc(categories, func(a, b ModelCategory) int { return cmp.Compare(a.Sort, b.Sort) })
	for _, category := range categories {
		if !category.Enabled || !category.Visible {
			continue
		}
		for _, name := range category.Models {
			for group := range auto[name] {
				matches[group][category.ID] = true
			}
		}
		for _, pattern := range category.Patterns {
			expr := `(?is)^` + strings.ReplaceAll(regexp.QuoteMeta(pattern), `\*`, `.*`) + `$`
			matcher, err := regexp.Compile(expr)
			if err != nil {
				return result, err
			}
			for name, groupNames := range auto {
				if matcher.MatchString(name) {
					for group := range groupNames {
						matches[group][category.ID] = true
					}
				}
			}
		}
		used := false
		for group, ids := range matches {
			if ids[category.ID] {
				result.Groups[group] = append(result.Groups[group], category.ID)
				used = true
			}
		}
		if used {
			result.Categories = append(result.Categories, category.CategoryLabel)
		}
	}
	return result, nil
}
