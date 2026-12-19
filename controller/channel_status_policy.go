package controller

import (
	"context"
	"errors"
	"io"
	"net/http"
	"slices"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm/clause"
)

type statusPolicy struct {
	Healthy         int      `json:"healthy"`
	Warning         int      `json:"warning"`
	Critical        int      `json:"critical"`
	MinSamples      int      `json:"min_samples"`
	SlowMS          int      `json:"slow_ms"`
	CriticalMS      int      `json:"critical_ms"`
	IgnoredErrors   []string `json:"ignored_errors"`
	SmartMinSamples int      `json:"smart_min_samples"`
	ProbeIdle       bool     `json:"probe_idle"`
}

func parseStatusPolicy(data []byte) (statusPolicy, error) {
	invalid := errors.New("invalid channel status policy")
	var p statusPolicy
	var fields map[string]common.RawMessage
	if common.Unmarshal(data, &fields) != nil {
		return statusPolicy{}, invalid
	}
	// Require a full replacement, including explicit false and empty arrays.
	keys := []string{"healthy", "warning", "critical", "min_samples", "slow_ms", "critical_ms", "ignored_errors", "smart_min_samples", "probe_idle"}
	if len(fields) != len(keys) {
		return statusPolicy{}, invalid
	}
	for _, key := range keys {
		if value := fields[key]; value == nil || string(value) == "null" {
			return statusPolicy{}, invalid
		}
	}
	if common.Unmarshal(data, &p) != nil || p.Healthy > 100 || p.Healthy <= p.Warning || p.Warning <= p.Critical || p.Critical < 1 ||
		p.MinSamples < 1 || p.MinSamples > 10000 || p.SlowMS < 1 || p.SlowMS >= p.CriticalMS || p.CriticalMS > 600000 ||
		p.SmartMinSamples < 1 || p.SmartMinSamples > 5000 {
		return statusPolicy{}, invalid
	}
	for i, key := range p.IgnoredErrors {
		if (key != "client" && key != "cancelled" && key != "policy") || slices.Contains(p.IgnoredErrors[:i], key) {
			return statusPolicy{}, invalid
		}
	}
	return p, nil
}

func readStatusPolicy(ctx context.Context) (statusPolicy, error) {
	row := model.Option{Key: model.ChannelStatusPolicyOption}
	result := model.DB.WithContext(ctx).Limit(1).Find(&row)
	if result.Error != nil {
		return statusPolicy{}, result.Error
	}
	if result.RowsAffected == 0 {
		return statusPolicy{
			Healthy: 98, Warning: 90, Critical: 70, MinSamples: 1,
			SlowMS: 3000, CriticalMS: 10000, SmartMinSamples: 5, ProbeIdle: true,
			IgnoredErrors: []string{"client", "cancelled", "policy"},
		}, nil
	}
	return parseStatusPolicy([]byte(row.Value))
}

func GetStatusPolicy(c *gin.Context) {
	policy, err := readStatusPolicy(c.Request.Context())
	if err != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	common.ApiSuccess(c, policy)
}

func UpdateStatusPolicy(c *gin.Context) {
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 16<<10))
	if err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	policy, err := parseStatusPolicy(body)
	if err != nil {
		common.ApiErrorT(c, "Invalid parameters")
		return
	}
	data, err := common.Marshal(policy)
	row := model.Option{Key: model.ChannelStatusPolicyOption, Value: string(data)}
	if err != nil || model.DB.WithContext(c.Request.Context()).Clauses(clause.OnConflict{UpdateAll: true}).Create(&row).Error != nil {
		common.ApiErrorT(c, "Operation failed")
		return
	}
	common.ApiSuccess(c, policy)
}
