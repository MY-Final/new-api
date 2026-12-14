package console_setting

import (
	"crypto/sha256"
	"fmt"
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
		items = append(items, item)
	}
	return items
}
