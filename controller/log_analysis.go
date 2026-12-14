package controller

import (
	"runtime"
	"strconv"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

const maxLogAnalysisRangeSeconds int64 = 366 * 24 * 60 * 60

func GetLogAnalysis(c *gin.Context) {
	startTimestamp, _ := strconv.ParseInt(c.Query("start_timestamp"), 10, 64)
	endTimestamp, _ := strconv.ParseInt(c.Query("end_timestamp"), 10, 64)
	if startTimestamp == 0 && endTimestamp == 0 {
		now := time.Now()
		startTimestamp = time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, now.Location()).Unix()
		endTimestamp = now.Unix()
	}
	if startTimestamp <= 0 || endTimestamp < startTimestamp || endTimestamp-startTimestamp > maxLogAnalysisRangeSeconds {
		common.ApiErrorI18n(c, i18n.MsgInvalidParams)
		return
	}
	channel, _ := strconv.Atoi(c.Query("channel"))
	if channel < 0 {
		common.ApiErrorI18n(c, i18n.MsgInvalidParams)
		return
	}
	topLimit, _ := strconv.Atoi(c.Query("top_limit"))
	realtimeMinutes, _ := strconv.Atoi(c.Query("realtime_minutes"))
	operations := c.Query("operations") == "true"
	bucketSize := model.LogAnalysisBucketSizeForRange(startTimestamp, endTimestamp)
	if operations {
		if realtimeMinutes <= 0 || realtimeMinutes > 60 {
			common.ApiErrorI18n(c, i18n.MsgInvalidParams)
			return
		}
		bucketSize = max(1, (endTimestamp-startTimestamp)/60+1)
	}
	result, err := model.GetLogAnalysis(model.LogAnalysisFilter{
		Start:           startTimestamp,
		End:             endTimestamp,
		ModelName:       c.Query("model_name"),
		Username:        c.Query("username"),
		Group:           c.Query("group"),
		ChannelID:       channel,
		BucketSize:      bucketSize,
		Operations:      operations,
		TopLimit:        topLimit,
		RealtimeMinutes: realtimeMinutes,
	})
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, result)
}

func GetOperationsRuntime(c *gin.Context) {
	system := common.GetSystemStatus()
	stats := gin.H{
		"cpu": system.CPUUsage, "memory": system.MemoryUsage, "disk": system.DiskUsage,
		"goroutines": runtime.NumGoroutine(), "active": middleware.GetStats().ActiveConnections,
	}
	if db, err := model.DB.DB(); err == nil {
		pool := db.Stats()
		stats["database"] = gin.H{"total": pool.OpenConnections, "idle": pool.Idle, "limit": pool.MaxOpenConnections}
	}
	if common.RedisEnabled && common.RDB != nil {
		pool := common.RDB.PoolStats()
		stats["redis"] = gin.H{"total": pool.TotalConns, "idle": pool.IdleConns, "limit": common.RDB.Options().PoolSize}
	}
	if tasks, err := model.ActiveTaskCounts(); err == nil {
		stats["tasks"] = tasks
	}
	common.ApiSuccess(c, stats)
}
