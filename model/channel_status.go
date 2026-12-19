package model

import (
	"cmp"
	"context"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/tidwall/gjson"
	"gorm.io/gorm/clause"
)

type StatusRoute struct {
	Group, Model string
	ChannelID    int
}

type StatusAbility struct {
	StatusRoute `gorm:"embedded"`
	ChannelName string
	Categories  []CategoryLabel `gorm:"-"`
}

func ChannelStatusAbilities(ctx context.Context, groups []string, admin bool) ([]StatusAbility, error) {
	config, err := LoadModelCategories(ctx)
	if err != nil {
		return nil, err
	}
	columns := []clause.Column{{Table: "abilities", Name: "group"}, {Table: "abilities", Name: "model"}, {Table: "abilities", Name: "channel_id"}}
	if admin {
		columns = append(columns, clause.Column{Table: "channels", Name: "name", Alias: "channel_name"})
	}
	var routes []StatusAbility
	err = DB.WithContext(ctx).Table("abilities").Clauses(clause.Select{Columns: columns}).
		Joins("JOIN channels ON channels.id = abilities.channel_id").
		Where("channels.status = ? AND abilities.enabled = ?", common.ChannelStatusEnabled, true).
		Where(clause.Eq{Column: columns[0], Value: groups}).Find(&routes).Error
	if err != nil {
		return nil, err
	}
	// MySQL collations can also match a differently cased, unauthorized group.
	routes = slices.DeleteFunc(routes, func(r StatusAbility) bool { return !slices.Contains(groups, r.Group) })
	slices.SortFunc(routes, func(a, b StatusAbility) int {
		return cmp.Or(cmp.Compare(a.Group, b.Group), cmp.Compare(a.Model, b.Model), cmp.Compare(a.ChannelID, b.ChannelID))
	})
	// Mirror ModelCategoryConfig.ForGroups at model granularity, including
	// explicitly empty channel overrides. Only public labels leave this layer.
	slices.SortStableFunc(config.Categories, func(a, b ModelCategory) int { return cmp.Compare(a.Sort, b.Sort) })
	for _, category := range config.Categories {
		if !category.Enabled || !category.Visible {
			continue
		}
		var patterns []*regexp.Regexp
		for _, pattern := range category.Patterns {
			matcher, err := regexp.Compile(`(?is)^` + strings.ReplaceAll(regexp.QuoteMeta(pattern), `\*`, `.*`) + `$`)
			if err != nil {
				return nil, err
			}
			patterns = append(patterns, matcher)
		}
		matches := map[string]bool{}
		for i := range routes {
			r := &routes[i]
			ids, manual := config.Overrides[strconv.Itoa(r.ChannelID)]
			match := slices.Contains(ids, category.ID)
			if !manual {
				var known bool
				match, known = matches[r.Model]
				if !known {
					match = slices.Contains(category.Models, r.Model) || slices.ContainsFunc(patterns, func(p *regexp.Regexp) bool { return p.MatchString(r.Model) })
					matches[r.Model] = match
				}
			}
			if match {
				r.Categories = append(r.Categories, category.CategoryLabel)
			}
		}
	}
	return routes, nil
}

// VisitChannelStatusRequests streams newest first so each request contributes
// its final outcome. Admins also see a failed channel when a fallback succeeded.
func VisitChannelStatusRequests(ctx context.Context, groups []string, since, now int64, byChannel bool, visit func(StatusRoute, int64, bool, int64, string)) error {
	order := "created_at DESC, id DESC"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("") + ", type ASC"
	}
	rows, err := LOG_DB.WithContext(ctx).Model(&Log{}).
		Select("group", "model_name", "channel_id", "created_at", "request_id", "type", "is_stream", "other").
		Where(map[string]any{"group": groups, "type": []int{LogTypeConsume, LogTypeError}}).
		Where("model_name IS NOT NULL AND channel_id IS NOT NULL").
		Where("created_at BETWEEN ? AND ?", since, now).
		Where("token_id <> 0 OR token_name IS NULL OR token_name NOT IN ?", []string{"Model test", "Model showcase"}).
		Order(order).Rows()
	if err != nil {
		return err
	}
	defer rows.Close()
	type request struct {
		route StatusRoute
		id    string
	}
	seen := map[request]bool{}
	for rows.Next() {
		var route StatusRoute
		var at int64
		var id *string
		var kind int
		var stream *bool
		var other []byte
		if err := rows.Scan(&route.Group, &route.Model, &route.ChannelID, &at, &id, &kind, &stream, &other); err != nil {
			return err
		}
		if id != nil && *id != "" {
			key := request{route, *id}
			if !byChannel {
				key.route.ChannelID = 0
			}
			if seen[key] {
				continue
			}
			seen[key] = true
		}
		meta := gjson.ParseBytes(other)
		ok := kind == LogTypeConsume && !meta.Get("empty_failure").Bool() &&
			meta.Get("stream_status.status").String() != "error" && meta.Get("stream_status.response_status").String() != "failed"
		var first int64
		if stream != nil && *stream {
			first = meta.Get("admin_info.timing.first_output_received_ms").Int()
			if first <= 0 {
				first = meta.Get("frt").Int()
			}
		}
		var reason string
		if byChannel && !ok {
			// Upstream messages can contain credentials. Only expose a status
			// code or a fixed error classification to the management view.
			reason = "Request failed"
			if code := meta.Get("status_code").Int(); code >= 400 && code <= 599 {
				reason = "HTTP " + strconv.FormatInt(code, 10)
			} else if stream != nil && *stream {
				reason = "Stream error"
			}
		}
		visit(route, at, ok, first, reason)
	}
	return rows.Err()
}
