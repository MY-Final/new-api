package model

import (
	"math"
	"slices"

	"github.com/QuantumNous/new-api/common"
)

const operationSampleLimit = 5000

func ActiveTaskCounts() (map[TaskStatus]int64, error) {
	var rows []struct {
		Status TaskStatus
		Total  int64
	}
	err := DB.Model(&Task{}).Select("status, COUNT(*) AS total").
		Where("status IN ?", []TaskStatus{TaskStatusNotStart, TaskStatusSubmitted, TaskStatusQueued, TaskStatusInProgress}).
		Group("status").Find(&rows).Error
	counts := make(map[TaskStatus]int64, len(rows))
	for _, row := range rows {
		counts[row.Status] = row.Total
	}
	return counts, err
}

type OperationsOverview struct {
	Duration        *OperationDistribution  `json:"duration"`
	TTFT            *OperationDistribution  `json:"ttft"`
	OutputTPS       *OperationDistribution  `json:"output_tps"`
	ClientErrors    int                     `json:"client_errors"`
	UpstreamErrors  int                     `json:"upstream_errors"`
	UpstreamLimited int                     `json:"upstream_limited"`
	SampleCount     int                     `json:"sample_count"`
	RealtimeEnd     int64                   `json:"realtime_end"`
	RealtimeBucket  int64                   `json:"realtime_bucket"`
	RealtimeTrend   []LogAnalysisTrendPoint `json:"realtime_trend"`
}

type OperationDistribution struct {
	Count int     `json:"count"`
	Avg   float64 `json:"avg"`
	Max   float64 `json:"max"`
	P5    float64 `json:"p5"`
	P10   float64 `json:"p10"`
	P50   float64 `json:"p50"`
	P90   float64 `json:"p90"`
	P95   float64 `json:"p95"`
	P99   float64 `json:"p99"`
}

func operationDistribution(values []float64) *OperationDistribution {
	if len(values) == 0 {
		return nil
	}
	slices.Sort(values)
	var sum float64
	for _, value := range values {
		sum += value
	}
	n := float64(len(values))
	percentile := func(p float64) float64 { return values[int(math.Ceil(n*p))-1] }
	return &OperationDistribution{
		Count: len(values), Avg: sum / n, Max: values[len(values)-1],
		P5: percentile(.05), P10: percentile(.10), P50: percentile(.50),
		P90: percentile(.90), P95: percentile(.95), P99: percentile(.99),
	}
}

type operationTiming struct {
	LogFirstToken
	FirstResponse float64 `json:"frt"`
	Admin         struct {
		Channels []string                `json:"use_channel"`
		Timing   operationResponseTiming `json:"timing"`
	} `json:"admin_info"`
}

type operationResponseTiming struct {
	Elapsed       float64 `json:"elapsed_at_log_ms"`
	Completed     float64 `json:"response_completed_ms"`
	BodyCompleted float64 `json:"request_body_completed_ms"`
	FirstOutput   float64 `json:"first_output_received_ms"`
}

// durationMS returns the gateway handling time: from the complete request
// body being read to the response completing. Client upload time is excluded.
func (timing operationResponseTiming) durationMS(seconds int) float64 {
	var total float64
	if timing.Completed > 0 {
		total = timing.Completed
	} else if timing.Elapsed > 0 {
		total = timing.Elapsed
	} else {
		return float64(seconds) * 1000
	}
	if timing.BodyCompleted > 0 && timing.BodyCompleted <= total {
		total -= timing.BodyCompleted
	}
	return total
}

func getOperationsOverview(filter LogAnalysisFilter, trend []LogAnalysisTrendPoint, now int64) (*OperationsOverview, error) {
	realtime := filter
	realtime.Start = now - int64(filter.RealtimeMinutes)*60 + 1
	realtime.End = now
	realtime.BucketSize = int64(filter.RealtimeMinutes)
	points, err := getLogAnalysisTrend(realtime)
	if err != nil {
		return nil, err
	}
	result := &OperationsOverview{RealtimeEnd: now, RealtimeBucket: realtime.BucketSize, RealtimeTrend: points}
	buckets := make(map[int64]*LogAnalysisTrendPoint, len(trend))
	for i := range trend {
		buckets[trend[i].Ts] = &trend[i]
	}
	query := LOG_DB.Table("logs").Select("created_at, COALESCE(use_time, 0), COALESCE(completion_tokens, 0), COALESCE(is_stream, FALSE), other").
		Where("type = ? AND created_at >= ? AND created_at <= ?", LogTypeConsume, filter.Start, filter.End)
	query, err = applyLogAnalysisFilters(query, filter)
	if err != nil {
		return nil, err
	}
	rows, err := query.Order("created_at DESC, id DESC").Limit(operationSampleLimit).Rows()
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var durations, firstTokens, speeds []float64
	for rows.Next() {
		var ts int64
		var seconds, tokens int
		var stream bool
		var other []byte
		if err := rows.Scan(&ts, &seconds, &tokens, &stream, &other); err != nil {
			return nil, err
		}
		result.SampleCount++
		var meta operationTiming
		if common.Unmarshal(other, &meta) != nil {
			meta = operationTiming{}
		}
		point := buckets[ts/filter.BucketSize*filter.BucketSize]
		channels := meta.Admin.Channels
		if point != nil && len(channels) > 0 {
			point.SwitchSamples++
			for i := 1; i < len(channels); i++ {
				if channels[i] != channels[i-1] {
					point.Switches++
				}
			}
		}
		ms := meta.Admin.Timing.durationMS(seconds)
		if ms > 0 {
			durations = append(durations, ms)
		}
		if stream {
			if ttft, ok := meta.TimeToFirstTokenMS(); ok {
				firstTokens = append(firstTokens, ttft)
			}
			// Output speed runs from the first output to the response end on the
			// entry-relative clock, never on the upload-excluding duration.
			endMS := meta.Admin.Timing.Completed
			if endMS <= 0 {
				endMS = meta.Admin.Timing.Elapsed
			}
			if endMS <= 0 {
				endMS = float64(seconds) * 1000
			}
			first := meta.Admin.Timing.FirstOutput
			if first <= 0 {
				first = meta.FirstResponse
			}
			if first > 0 {
				endMS -= first
			}
			if tokens > 0 && endMS > 0 {
				speeds = append(speeds, float64(tokens)*1000/endMS)
			}
			continue
		}
		if tokens > 0 && ms > 0 {
			speeds = append(speeds, float64(tokens)*1000/ms)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	result.Duration = operationDistribution(durations)
	result.TTFT = operationDistribution(firstTokens)
	result.OutputTPS = operationDistribution(speeds)
	return result, nil
}
