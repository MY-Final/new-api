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
	"gorm.io/gorm"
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

// ChannelStatusCategory returns an empty string for success. Never use free-form
// messages, stream errors or provider codes as labels, even for administrators.
func ChannelStatusCategory(kind int, meta gjson.Result) string {
	if meta.Get("empty_failure").Bool() {
		return "empty"
	}
	stream := meta.Get("stream_status")
	response := stream.Get("response_status").String()
	end := stream.Get("end_reason").String()
	switch {
	case end == "timeout":
		return "timeout"
	case response == "failed":
		return "stream"
	case end == "client_gone" || response == "cancelled":
		return "cancelled"
	case stream.Get("status").String() == "error" || stream.Get("error_count").Int() > 0:
		return "stream"
	case kind == LogTypeConsume:
		return ""
	}
	// Earlier policy decisions can describe a different attempt.
	events := meta.Get("admin_info.request_policy").Array()
	if len(events) > 0 && events[len(events)-1].Get("decision.reason").String() == "request_cancelled" {
		return "cancelled"
	}
	code := meta.Get("error_code").String()
	switch code {
	case "request_cancelled":
		return "cancelled"
	case "empty_response":
		return "empty"
	case "channel:response_time_exceeded", "request_timeout", "timeout":
		return "timeout"
	case "channel:invalid_key", "channel:no_available_key", "invalid_api_key":
		return "auth"
	case "rate_limit_exceeded":
		return "rate_limit"
	case "request_rejected", "response_rejected", "sensitive_words_detected", "prompt_blocked", "content_policy_violation", "content_filter":
		return "policy"
	}
	status := meta.Get("status_code").Int()
	switch status {
	case 499:
		return "cancelled"
	case 408, 504, 524:
		return "timeout"
	case 401, 403:
		return "auth"
	case 429:
		return "rate_limit"
	}
	if status >= 500 && status <= 599 || strings.HasPrefix(code, "channel:") {
		return "upstream"
	}
	switch code {
	case "invalid_request", "bad_request_body", "read_request_body_failed", "context_length_exceeded", "invalid_request_error":
		return "client"
	case "do_request_failed", "bad_response", "bad_response_body", "read_response_body_failed", "aws_invoke_error", "model_not_found":
		return "upstream"
	}
	if code == "bad_response_status_code" || meta.Get("error_type").String() == "upstream_error" {
		return "upstream"
	}
	// A bare 400 can also be an incompatible upstream adapter or routing
	// configuration. Only exclude it when the structured code identifies input.
	if status == 413 || status == 422 {
		return "client"
	}
	return "other"
}

// ChannelStatusFirstOutputMS prefers the first output over legacy first response timing.
func ChannelStatusFirstOutputMS(meta gjson.Result) int64 {
	if first := meta.Get("admin_info.timing.first_output_received_ms").Int(); first > 0 {
		return first
	}
	return meta.Get("frt").Int()
}

func (attribution StatusAttribution) statusLogQuery(ctx context.Context, groups []string, since, now int64) *gorm.DB {
	order := "created_at DESC, id DESC"
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		order = clickHouseLogOrder("") + ", type ASC"
	}
	columns := []string{"group", "model_name", "channel_id", "created_at", "request_id", "type", "is_stream", "other"}
	if attribution {
		// Read only a bounded error excerpt for the public classifier. It never
		// reaches the callback, cached aggregates, or the status response.
		columns = append(columns, "CASE WHEN logs.type = "+strconv.Itoa(LogTypeError)+" THEN substr(logs.content, 1, 200) ELSE '' END AS content")
	}
	return LOG_DB.WithContext(ctx).Model(&Log{}).
		Select(columns).
		Where(map[string]any{"group": groups, "type": []int{LogTypeConsume, LogTypeError}}).
		Where("model_name IS NOT NULL AND channel_id IS NOT NULL").
		Where("created_at BETWEEN ? AND ?", since, now).
		Where("token_id <> 0 OR token_name IS NULL OR token_name NOT IN ?", []string{"Model test", "Model showcase"}).
		Order(order)
}

// RecentStatusRequests returns the latest 100 eligible final outcomes, newest
// first, with no date cutoff. Read extra pages only for retries and exclusions.
func RecentStatusRequests(ctx context.Context, group, name string, channels []int, ignored []string, now int64) ([]StatusOutcome, error) {
	return StatusAttribution(false).RecentStatusRequests(ctx, group, name, channels, ignored, now)
}

func (attribution StatusAttribution) RecentStatusRequests(ctx context.Context, group, name string, channels []int, ignored []string, now int64) ([]StatusOutcome, error) {
	const pageSize = 128
	query := attribution.statusLogQuery(ctx, []string{group}, 0, now).Where("model_name = ? AND channel_id IN ?", name, channels).Limit(pageSize)
	seen := make(map[string]bool, 100)
	result := make([]StatusOutcome, 0, 100)
	for offset := 0; ; offset += pageSize {
		var logs []Log
		if err := query.Session(&gorm.Session{}).Offset(offset).Find(&logs).Error; err != nil {
			return nil, err
		}
		for _, row := range logs {
			if row.Group != group || row.ModelName != name || seen[row.RequestId] {
				continue
			}
			if row.RequestId != "" {
				seen[row.RequestId] = true
			}
			meta := gjson.Parse(row.Other)
			category := attribution.Category(row.Type, meta, row.Content)
			if slices.Contains(ignored, category) {
				continue
			}
			outcome := StatusOutcome{At: row.CreatedAt, OK: category == ""}
			if row.IsStream {
				outcome.FirstMS = ChannelStatusFirstOutputMS(meta)
			}
			result = append(result, outcome)
			if len(result) == 100 {
				return result, nil
			}
		}
		if len(logs) < pageSize {
			return result, nil
		}
	}
}

type StatusOutcome struct {
	At      int64
	FirstMS int64
	OK      bool
}

// VisitChannelStatusRequests streams newest first so each request contributes
// its final outcome. Admins also see a failed channel when a fallback succeeded.
func VisitChannelStatusRequests(ctx context.Context, groups []string, since, now int64, byChannel bool, visit func(StatusRoute, int64, bool, int64, string, string, string)) error {
	return StatusAttribution(false).VisitChannelStatusRequests(ctx, groups, since, now, byChannel, visit)
}

func (attribution StatusAttribution) VisitChannelStatusRequests(ctx context.Context, groups []string, since, now int64, byChannel bool, visit func(StatusRoute, int64, bool, int64, string, string, string)) error {
	rows, err := attribution.statusLogQuery(ctx, groups, since, now).Rows()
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
		var content []byte
		fields := []any{&route.Group, &route.Model, &route.ChannelID, &at, &id, &kind, &stream, &other, &content}
		if !attribution {
			fields = fields[:len(fields)-1]
		}
		if err := rows.Scan(fields...); err != nil {
			return err
		}
		var requestID string
		if id != nil {
			requestID = *id
		}
		if requestID != "" {
			key := request{route, requestID}
			if !byChannel {
				key.route.ChannelID = 0
			}
			if seen[key] {
				continue
			}
			seen[key] = true
		}
		meta := gjson.ParseBytes(other)
		category := attribution.Category(kind, meta, string(content))
		ok := category == ""
		var first int64
		if stream != nil && *stream {
			first = ChannelStatusFirstOutputMS(meta)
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
		visit(route, at, ok, first, reason, category, requestID)
	}
	return rows.Err()
}
