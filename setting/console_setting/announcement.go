package console_setting

import (
	"cmp"
	"crypto/sha256"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"
)

func ValidAudience(item map[string]any) bool {
	kind, ok := item["audience"].(string)
	if !ok {
		_, exists := item["audience"]
		return !exists
	}
	if kind == "all" {
		return true
	}
	target, _ := item["target"].(string)
	if strings.TrimSpace(target) == "" || len(target) > 1024 {
		return false
	}
	switch kind {
	case "group":
		return len(target) <= 64
	case "users":
		for part := range strings.SplitSeq(target, ",") {
			if id, err := strconv.Atoi(strings.TrimSpace(part)); err != nil || id <= 0 {
				return false
			}
		}
		return true
	case "plan", "balance":
		value, err := strconv.Atoi(target)
		return err == nil && value > 0
	}
	return false
}

func AnnouncementKey(item map[string]any) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%v\x00%v\x00%v\x00%v\x00%v", item["id"], item["publishDate"], item["content"], item["extra"], item["images"]))))[:32]
}

type AnnouncementRound struct {
	At  int64  `json:"at"`
	Key string `json:"-"`
}

func AnnouncementRounds(item map[string]any, now int64) ([]AnnouncementRound, int64, bool) {
	base := AnnouncementKey(item)
	published := getPublishTime(item).Unix()
	rounds := []AnnouncementRound{{At: published, Key: base}}
	plans, ok := item["reminders"].([]any)
	if (!ok && item["reminders"] != nil) || len(plans) > 17 {
		return rounds, 0, false
	}
	var latest int64
	for _, raw := range plans {
		plan, _ := raw.(map[string]any)
		start, hasStart := plan["start"].(float64)
		hours, hasHours := plan["hours"].(float64)
		end, hasEnd := plan["end"].(float64)
		unread, hasScope := plan["unread"].(bool)
		if !hasStart || !hasHours || !hasEnd || !hasScope ||
			start <= 0 || start > 253402300799 || int64(start) <= published ||
			hours < 0 || hours > 8760 || end < 0 || end > 253402300799 || (end != 0 && end < start) ||
			float64(int64(start)) != start || float64(int64(end)) != end || float64(int64(hours)) != hours {
			return rounds, 0, false
		}
		until := now
		if end > 0 {
			until = min(until, int64(end))
		}
		first := int64(start)
		if first > until {
			continue
		}
		step := int64(hours) * 3600
		at := first
		if step > 0 {
			at += (until - first) / step * step
		}
		latest = max(latest, at)
		if unread {
			continue
		}
		for range 6 {
			rounds = append(rounds, AnnouncementRound{At: at, Key: base + ":" + strconv.FormatInt(at, 36)})
			if step == 0 || at-step < first {
				break
			}
			at -= step
		}
	}
	history := rounds[1:]
	slices.SortFunc(history, func(left, right AnnouncementRound) int { return cmp.Compare(right.At, left.At) })
	history = slices.Compact(history)
	return append(history[:min(6, len(history))], rounds[0]), latest, true
}

func PublishedAnnouncements(public bool) []map[string]any {
	items := make([]map[string]any, 0)
	if !GetConsoleSetting().AnnouncementsEnabled {
		return items
	}
	for _, item := range GetAnnouncements() {
		if !ValidAudience(item) || getPublishTime(item).After(time.Now()) {
			continue
		}
		if public && item["audience"] != nil && item["audience"] != "all" {
			continue
		}
		if public {
			delete(item, "reminders")
		}
		items = append(items, item)
	}
	return items
}
