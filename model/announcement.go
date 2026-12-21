package model

import (
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/console_setting"
	"gorm.io/gorm"
)

func announcementAudience(item map[string]any) *gorm.DB {
	query := DB.Model(&User{}).Where("status = ?", common.UserStatusEnabled)
	target, _ := item["target"].(string)
	switch item["audience"] {
	case "users":
		ids := []int{}
		for part := range strings.SplitSeq(target, ",") {
			id, _ := strconv.Atoi(strings.TrimSpace(part))
			ids = append(ids, id)
		}
		return query.Where("id IN ?", ids)
	case "group":
		return query.Where(map[string]any{"group": target})
	case "balance":
		amount, _ := strconv.Atoi(target)
		return query.Where("quota < ?", amount)
	case "plan":
		planID, _ := strconv.Atoi(target)
		now := common.GetTimestamp()
		subscribers := DB.Model(&UserSubscription{}).Select("user_id").Where("plan_id = ? AND status = ? AND start_time <= ? AND end_time > ?", planID, "active", now, now)
		return query.Where("id IN (?)", subscribers)
	}
	return query
}

func UserAnnouncements(userID int) ([]map[string]any, error) {
	items := make([]map[string]any, 0)
	settings, err := GetUserSetting(userID, false)
	if err != nil {
		return nil, err
	}
	for _, item := range console_setting.PublishedAnnouncements(false) {
		if item["audience"] != nil && item["audience"] != "all" {
			var count int64
			if err := announcementAudience(item).Where("id = ?", userID).Count(&count).Error; err != nil {
				return nil, err
			}
			if count == 0 {
				continue
			}
		}
		rounds, latest, _ := console_setting.AnnouncementRounds(item, common.GetTimestamp())
		key := rounds[0].Key
		item["reminder_at"] = latest
		delete(item, "reminders")
		item["read_key"] = key
		item["read_at"] = settings.AnnouncementReads[key]
		delete(item, "audience")
		delete(item, "target")
		items = append(items, item)
	}
	return items, nil
}

func MarkAnnouncementsRead(userID int, keys []string) error {
	visible, err := UserAnnouncements(userID)
	if err != nil {
		return err
	}
	allowed := make(map[string]bool)
	for _, item := range visible {
		allowed[item["read_key"].(string)] = true
	}
	for _, key := range keys {
		if !allowed[key] {
			return common.NewMessage("Invalid parameters")
		}
	}
	current := make(map[string]bool)
	for _, item := range console_setting.GetAnnouncements() {
		rounds, _, _ := console_setting.AnnouncementRounds(item, common.GetTimestamp())
		for _, round := range rounds {
			current[round.Key] = true
		}
	}
	err = DB.Transaction(func(tx *gorm.DB) error {
		settings, err := userSettingForUpdate(tx, userID)
		if err != nil {
			return err
		}
		if settings.AnnouncementReads == nil {
			settings.AnnouncementReads = make(map[string]int64)
		}
		for key := range settings.AnnouncementReads {
			if !current[key] {
				delete(settings.AnnouncementReads, key)
			}
		}
		for _, key := range keys {
			if settings.AnnouncementReads[key] == 0 {
				settings.AnnouncementReads[key] = common.GetTimestamp()
			}
		}
		return saveUserSetting(tx, userID, settings)
	})
	if err != nil {
		return err
	}
	return PublishUserAuthCache(userID)
}

type AnnouncementReader struct {
	ID       int    `json:"id"`
	Username string `json:"username"`
	ReadAt   int64  `json:"read_at"`
}

func AnnouncementReaders(item map[string]any, offset, limit int, filter string) ([]AnnouncementReader, int, int, error) {
	rounds, _, _ := console_setting.AnnouncementRounds(item, common.GetTimestamp())
	return AnnouncementRoundReaders(item, rounds[0].Key, offset, limit, filter)
}

func AnnouncementRoundReaders(item map[string]any, key string, offset, limit int, filter string) ([]AnnouncementReader, int, int, error) {
	readers := make([]AnnouncementReader, 0)
	read, total := 0, 0
	var users []User
	err := announcementAudience(item).Select("id", "username", "setting").FindInBatches(&users, 500, func(tx *gorm.DB, batch int) error {
		for _, user := range users {
			at := user.GetSetting().AnnouncementReads[key]
			total++
			if at > 0 {
				read++
			}
			if filter == "read" && at == 0 || filter == "unread" && at > 0 {
				continue
			}
			if offset > 0 {
				offset--
				continue
			}
			if len(readers) < limit {
				readers = append(readers, AnnouncementReader{ID: user.Id, Username: user.Username, ReadAt: at})
			}
		}
		return nil
	}).Error
	return readers, read, total, err
}
