package model

import (
	"testing"

	"github.com/stretchr/testify/assert"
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
