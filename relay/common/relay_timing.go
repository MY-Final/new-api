package common

import (
	"net/http/httptrace"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
)

// RelayInfo is occasionally copied by value. Keep timing's lock behind a
// pointer; the initialization lock also supports directly constructed infos.
var relayTimingInit sync.Mutex

type relayTiming struct {
	mu                  sync.Mutex
	ingress             common.RequestTiming
	tokenEstimate       *time.Duration
	tokenTextBytes      int
	tokenCachedBytes    int
	requestBuild        *time.Duration
	exchange            *exchangeTiming
	firstResponse       time.Time
	entry               time.Time
	entrySource         string
	relayStarted        time.Time
	attempt             int
	channelID           int
	upstreamRequested   time.Time
	upstreamHeaders     time.Time
	firstOutputReceived time.Time
	firstOutputWritten  time.Time
	responseCompleted   time.Time
}

type exchangeTiming struct {
	connected, written, firstByte, firstSSE time.Time
}

func (exchange *exchangeTiming) sseLatency() (time.Duration, bool) {
	if exchange == nil || exchange.written.IsZero() || exchange.firstSSE.Before(exchange.written) {
		return 0, false
	}
	return exchange.firstSSE.Sub(exchange.written), true
}

// HandlingDuration uses the same body and response boundaries as the logs.
// An unfinished response is measured only up to the caller's sample time.
func (info *RelayInfo) HandlingDuration(now time.Time) time.Duration {
	timing := info.relayTimingState()
	if timing == nil {
		return 0
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	start := timing.ingress.BodyReadCompletedAt
	if start.IsZero() {
		start = info.StartTime
	}
	if start.IsZero() {
		return 0
	}
	if !timing.responseCompleted.IsZero() {
		now = timing.responseCompleted
	}
	return max(0, now.Sub(start))
}

// GenerationDuration measures output generation time on the same upload-free
// clock as HandlingDuration, starting from the first meaningful output when
// available so real-time TPS matches log-based operations metrics.
func (info *RelayInfo) GenerationDuration(now time.Time) time.Duration {
	timing := info.relayTimingState()
	if timing == nil {
		return 0
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	start := timing.ingress.BodyReadCompletedAt
	if start.IsZero() {
		start = info.StartTime
	}
	if start.IsZero() {
		return 0
	}
	end := now
	if !timing.responseCompleted.IsZero() {
		end = timing.responseCompleted
	}
	handling := max(0, end.Sub(start))
	if !info.IsStream {
		return handling
	}
	if first := timing.firstOutputReceived; !first.IsZero() && !first.Before(start) && !end.Before(first) {
		if gen := end.Sub(first); gen > 0 {
			return gen
		}
	}
	if info.HasSendResponse() && !info.FirstResponseTime.Before(start) && !end.Before(info.FirstResponseTime) {
		if gen := min(handling, end.Sub(info.FirstResponseTime)); gen > 0 {
			return gen
		}
	}
	return handling
}

// FirstResponseLatencyMS returns the legacy frt value in milliseconds on the
// upload-free clock once the client body has been read, while preserving the
// negative sentinel when no response was sent.
func (info *RelayInfo) FirstResponseLatencyMS() float64 {
	if info == nil {
		return 0
	}
	if !info.HasSendResponse() {
		return float64(info.FirstResponseTime.UnixMilli() - info.StartTime.UnixMilli())
	}
	timing := info.relayTimingState()
	timing.mu.Lock()
	start := timing.ingress.BodyReadCompletedAt
	timing.mu.Unlock()
	if start.IsZero() || info.FirstResponseTime.Before(start) {
		start = info.StartTime
	}
	if start.IsZero() {
		return 0
	}
	return float64(info.FirstResponseTime.Sub(start)) / float64(time.Millisecond)
}

// StreamResponseLatency uses content TTFT for transports without SSE timing.
func (info *RelayInfo) StreamResponseLatency() (time.Duration, bool) {
	if info == nil || !info.IsStream {
		return 0, false
	}
	timing := info.relayTimingState()
	timing.mu.Lock()
	defer timing.mu.Unlock()
	if elapsed, ok := timing.exchange.sseLatency(); ok {
		return elapsed, true
	}
	return timing.timeToFirstToken()
}

// MarkFirstSSEReceivedAt records the first data line, including metadata events.
func (info *RelayInfo) MarkFirstSSEReceivedAt(at time.Time) {
	timing := info.relayTimingState()
	timing.mu.Lock()
	defer timing.mu.Unlock()
	if exchange := timing.exchange; exchange != nil && exchange.firstSSE.IsZero() {
		exchange.firstSSE = at
	}
}

func (info *RelayInfo) RecordTokenCache(textBytes, cachedBytes int) {
	timing := info.relayTimingState()
	timing.mu.Lock()
	defer timing.mu.Unlock()
	timing.tokenTextBytes = textBytes
	timing.tokenCachedBytes = cachedBytes
}

func (info *RelayInfo) RecordTokenEstimate(elapsed time.Duration) {
	timing := info.relayTimingState()
	timing.mu.Lock()
	defer timing.mu.Unlock()
	timing.tokenEstimate = &elapsed
}

func (info *RelayInfo) RecordRequestBuild(elapsed time.Duration) {
	timing := info.relayTimingState()
	timing.mu.Lock()
	defer timing.mu.Unlock()
	timing.requestBuild = &elapsed
}

func (info *RelayInfo) relayTimingState() *relayTiming {
	if info == nil {
		return nil
	}
	relayTimingInit.Lock()
	defer relayTimingInit.Unlock()
	if info.timing == nil {
		entry := info.StartTime
		entrySource := "request_start"
		if entry.IsZero() {
			entry = time.Now()
			entrySource = "timing_initialized"
		}
		info.timing = &relayTiming{entry: entry, entrySource: entrySource}
	}
	return info.timing
}

func (info *RelayInfo) beginTimingAttempt(attempt, channelID int) {
	timing := info.relayTimingState()
	if timing == nil {
		return
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	timing.attempt = attempt
	timing.channelID = channelID
	timing.requestBuild = nil
	timing.exchange = nil
	timing.firstResponse = time.Time{}
	timing.upstreamRequested = time.Time{}
	timing.upstreamHeaders = time.Time{}
	timing.firstOutputReceived = time.Time{}
	timing.firstOutputWritten = time.Time{}
	timing.responseCompleted = time.Time{}
}

// MarkUpstreamRequestStarted starts the current HTTP exchange. A new exchange
// cannot inherit response milestones from a failed attempt.
func (info *RelayInfo) MarkUpstreamRequestStarted() *httptrace.ClientTrace {
	timing := info.relayTimingState()
	if timing == nil {
		return nil
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	timing.upstreamRequested = time.Now()
	timing.firstResponse = time.Time{}
	timing.upstreamHeaders = time.Time{}
	timing.firstOutputReceived = time.Time{}
	timing.firstOutputWritten = time.Time{}
	timing.responseCompleted = time.Time{}
	exchange := &exchangeTiming{}
	timing.exchange = exchange
	return &httptrace.ClientTrace{
		GotConn: func(httptrace.GotConnInfo) {
			timing.mu.Lock()
			defer timing.mu.Unlock()
			*exchange = exchangeTiming{connected: time.Now()}
		},
		WroteRequest: func(result httptrace.WroteRequestInfo) {
			if result.Err == nil {
				timing.mu.Lock()
				defer timing.mu.Unlock()
				exchange.written = time.Now()
			}
		},
		GotFirstResponseByte: func() {
			timing.mu.Lock()
			defer timing.mu.Unlock()
			exchange.firstByte = time.Now()
		},
	}
}

func (info *RelayInfo) MarkUpstreamResponseHeaders() {
	timing := info.relayTimingState()
	if timing == nil {
		return
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	if !timing.upstreamRequested.IsZero() && timing.upstreamHeaders.IsZero() {
		timing.upstreamHeaders = time.Now()
	}
}

// MarkFirstOutputReceived excludes role-only, usage-only and keepalive events.
// The protocol handler calls it only after recognizing meaningful output.
func (info *RelayInfo) MarkFirstOutputReceived() {
	info.MarkFirstOutputReceivedAt(time.Now())
}

// MarkFirstOutputReceivedAt retains the scanner's receive time so waiting in
// the handler queue is not charged to upstream generation latency.
func (info *RelayInfo) MarkFirstOutputReceivedAt(receivedAt time.Time) {
	if receivedAt.IsZero() {
		return
	}
	timing := info.relayTimingState()
	if timing == nil {
		return
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	if timing.firstOutputReceived.IsZero() && !receivedAt.Before(timing.ingress.BodyReadCompletedAt) {
		timing.firstOutputReceived = receivedAt
	}
}

// TimeToFirstToken spans the completed client body and the current attempt's
// first meaningful upstream output. Retries keep the original body boundary.
func (info *RelayInfo) TimeToFirstToken() (time.Duration, bool) {
	if info == nil || !info.IsStream {
		return 0, false
	}
	timing := info.relayTimingState()
	timing.mu.Lock()
	defer timing.mu.Unlock()
	return timing.timeToFirstToken()
}

func (timing *relayTiming) timeToFirstToken() (time.Duration, bool) {
	start, end := timing.ingress.BodyReadCompletedAt, timing.firstOutputReceived
	if start.IsZero() || end.IsZero() || end.Before(start) {
		return 0, false
	}
	return end.Sub(start), true
}

// MarkFirstOutputWritten records a successful output write, not an upstream
// arrival or an attempted write that failed after the client disconnected.
func (info *RelayInfo) MarkFirstOutputWritten() {
	timing := info.relayTimingState()
	if timing == nil {
		return
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	if !timing.firstOutputReceived.IsZero() && timing.firstOutputWritten.IsZero() {
		timing.firstOutputWritten = time.Now()
	}
}

// MarkResponseCompleted is called only after the complete response was sent.
// Log sampling itself must not mark a cancelled or partial response complete.
func (info *RelayInfo) MarkResponseCompleted() {
	timing := info.relayTimingState()
	if timing == nil {
		return
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	if timing.responseCompleted.IsZero() {
		timing.responseCompleted = time.Now()
	}
}

// TimingSnapshot returns millisecond offsets from request entry. Response
// milestones describe only the current attempt; unavailable stages are omitted.
// elapsed_at_log_ms is a sample, never a claim that delivery completed.
func (info *RelayInfo) TimingSnapshot() map[string]any {
	timing := info.relayTimingState()
	if timing == nil {
		return nil
	}
	timing.mu.Lock()
	defer timing.mu.Unlock()
	snapshot := map[string]any{
		"offsets_from":      timing.entrySource,
		"elapsed_at_log_ms": float64(time.Since(timing.entry)) / float64(time.Millisecond),
	}
	ingress := timing.ingress
	if info.IsStream {
		if elapsed, ok := timing.timeToFirstToken(); ok {
			snapshot["ttft_ms"] = float64(elapsed) / float64(time.Millisecond)
		}
	}
	if ingress.BodyStored {
		snapshot["request_body_ms"] = float64(ingress.BodyRead) / float64(time.Millisecond)
		snapshot["request_body_bytes"] = ingress.BodyBytes
		snapshot["request_body_wire_bytes"] = ingress.WireBytes
		snapshot["request_body_disk"] = ingress.Disk
		if ingress.ContentEncoding != "" {
			snapshot["request_body_encoding"] = ingress.ContentEncoding
		}
	}
	if ingress.JSONScanned {
		snapshot["request_body_json_ms"] = float64(ingress.BodyJSON) / float64(time.Millisecond)
	}
	if ingress.ChannelSelected {
		snapshot["channel_select_ms"] = float64(ingress.ChannelSelect) / float64(time.Millisecond)
	}
	if timing.tokenEstimate != nil {
		snapshot["token_estimate_ms"] = float64(*timing.tokenEstimate) / float64(time.Millisecond)
	}
	if timing.tokenTextBytes > 0 {
		snapshot["token_estimate_text_bytes"] = timing.tokenTextBytes
		snapshot["token_estimate_cached_bytes"] = timing.tokenCachedBytes
	}
	if timing.requestBuild != nil {
		snapshot["request_build_ms"] = float64(*timing.requestBuild) / float64(time.Millisecond)
	}
	if exchange := timing.exchange; exchange != nil {
		if elapsed, ok := exchange.sseLatency(); info.IsStream && ok {
			snapshot["upstream_sse_ms"] = float64(elapsed) / float64(time.Millisecond)
		}
		if !exchange.connected.IsZero() && !exchange.connected.Before(timing.upstreamRequested) {
			snapshot["upstream_connect_ms"] = float64(exchange.connected.Sub(timing.upstreamRequested)) / float64(time.Millisecond)
			if !exchange.written.Before(exchange.connected) {
				snapshot["upstream_upload_ms"] = float64(exchange.written.Sub(exchange.connected)) / float64(time.Millisecond)
			}
		}
		if !exchange.written.IsZero() && !exchange.firstByte.Before(exchange.written) {
			snapshot["upstream_wait_ms"] = float64(exchange.firstByte.Sub(exchange.written)) / float64(time.Millisecond)
		}
	}
	if timing.attempt > 0 {
		snapshot["attempt"] = timing.attempt
		snapshot["channel_id"] = timing.channelID
	}
	for name, stamp := range map[string]time.Time{
		"request_body_completed_ms": ingress.BodyReadCompletedAt,
		"relay_start_ms":            timing.relayStarted,
		"first_response_ms":         timing.firstResponse,
		"upstream_request_ms":       timing.upstreamRequested,
		"upstream_headers_ms":       timing.upstreamHeaders,
		"first_output_received_ms":  timing.firstOutputReceived,
		"first_output_written_ms":   timing.firstOutputWritten,
		"response_completed_ms":     timing.responseCompleted,
	} {
		if !stamp.IsZero() && !stamp.Before(timing.entry) {
			snapshot[name] = float64(stamp.Sub(timing.entry)) / float64(time.Millisecond)
		}
	}
	return snapshot
}
