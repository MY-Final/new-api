package model

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestOperationResponseTimingExcludesClientUpload(t *testing.T) {
	tests := []struct {
		name    string
		timing  operationResponseTiming
		seconds int
		want    float64
	}{
		{
			name:   "completed minus body read completion",
			timing: operationResponseTiming{Completed: 1200, BodyCompleted: 170},
			want:   1030,
		},
		{
			name:   "elapsed fallback also excludes upload",
			timing: operationResponseTiming{Elapsed: 1200, BodyCompleted: 170},
			want:   1030,
		},
		{
			name:   "legacy log without body milestone keeps completed",
			timing: operationResponseTiming{Completed: 1200},
			want:   1200,
		},
		{
			name:    "invalid milestone falls back to relay duration",
			timing:  operationResponseTiming{Completed: 1200, BodyCompleted: 1300},
			seconds: 1,
			want:    1000,
		},
		{
			name:   "older record only has upload duration",
			timing: operationResponseTiming{Completed: 1200, BodyRead: 1000},
			want:   200,
		},
		{
			name:    "use_time fallback",
			timing:  operationResponseTiming{},
			seconds: 3,
			want:    3000,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, tc.timing.durationMS(tc.seconds))
		})
	}
}

func TestOperationsOverviewExcludesFailedStreamsFromTTFT(t *testing.T) {
	db := setupLogAnalysisTestDB(t, "sqlite")
	now := time.Now().Unix()
	require.NoError(t, db.Create(&[]Log{
		{CreatedAt: now, Type: LogTypeConsume, Group: "pool", IsStream: true, CompletionTokens: 10, Other: `{"upstream_sse_ms":400}`},
		{CreatedAt: now, Type: LogTypeConsume, Group: "pool", IsStream: true, Other: `{"upstream_sse_ms":10,"stream_status":{"status":"error"}}`},
		{CreatedAt: now, Type: LogTypeConsume, Group: "pool", IsStream: true, Other: `{"upstream_sse_ms":10,"stream_status":{"response_status":"failed"}}`},
		{CreatedAt: now, Type: LogTypeConsume, Group: "pool", IsStream: true, Other: `{"upstream_sse_ms":10,"empty_failure":true}`},
	}).Error)

	ops, err := getOperationsOverview(LogAnalysisFilter{
		Start:           now - 60,
		End:             now,
		Group:           "pool",
		BucketSize:      60,
		RealtimeMinutes: 1,
	}, nil, now)
	require.NoError(t, err)
	require.NotNil(t, ops.TTFT)
	assert.Equal(t, 1, ops.TTFT.Count)
	assert.Equal(t, 400.0, ops.TTFT.Avg)
}
