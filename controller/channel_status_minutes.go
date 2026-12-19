package controller

import (
	"context"
	"math"
	"slices"
	"sync"

	"github.com/QuantumNous/new-api/model"
	"gorm.io/gorm"
)

// Reuse completed minutes across refreshes and time ranges. No log payloads,
// credentials or user identifiers are retained. The two views deduplicate retries
// differently, so a channel failure never contaminates the public rollup.
type trafficKey struct {
	model.StatusRoute
	minute   int64
	category string
}

type trafficSample struct {
	at, first  int64
	id, reason string
}

type trafficMinute struct {
	key     trafficKey
	samples []trafficSample
	timings []int64
	sum     float64
}

func (m *trafficMinute) add(sample trafficSample) {
	m.samples = append(m.samples, sample)
	if sample.first > 0 {
		m.timings = append(m.timings, sample.first)
		m.sum += float64(sample.first)
	}
}

type trafficRequest struct {
	model.StatusRoute
	id string
}

type trafficHistory struct {
	sync.Mutex
	db                     *gorm.DB
	attribution            model.StatusAttribution
	from, until, refreshed int64
	groups                 []string
	minutes                []*trafficMinute
	index                  map[trafficRequest]*trafficMinute
}

var publicTraffic, channelTraffic trafficHistory

// Bound retained data per view. Larger queries still count every observation;
// they do not leave an unbounded request-ID index resident after the query.
const maxCachedTrafficSamples = 250_000

// The cache is rebuilt periodically to reconcile deletions and late imports.
// Re-read the entire 15-minute live window for delayed log writes. A retry
// completed after the overlap must also supersede the earlier minute's entry.
func (h *trafficHistory) load(ctx context.Context, groups []string, admin bool, since, now int64, attribution model.StatusAttribution) ([]*trafficMinute, error) {
	h.Lock()
	defer h.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	start := since - since%60
	refresh := start
	var history []*trafficMinute
	var index map[trafficRequest]*trafficMinute
	refreshed := now
	if h.db == model.LOG_DB && h.attribution == attribution && now >= h.until && now-h.refreshed < 1800 && start >= h.from && h.until >= start && slices.Equal(groups, h.groups) {
		refresh = max(h.from, h.until-h.until%60-900)
		start = max(h.from, now-now%60-7*86400)
		history, index, refreshed = h.minutes, h.index, h.refreshed
	}
	if index == nil {
		index = make(map[trafficRequest]*trafficMinute)
	}
	requestKey := func(route model.StatusRoute, id string) trafficRequest {
		if !admin {
			route.ChannelID = 0
		}
		return trafficRequest{route, id}
	}
	updated := make(map[trafficKey]*trafficMinute)
	replaced := make(map[*trafficMinute]map[string]bool)
	err := attribution.VisitChannelStatusRequests(ctx, groups, refresh, now, admin, func(route model.StatusRoute, at int64, ok bool, first int64, reason, category, id string) {
		if !ok && category == "" {
			category = "other"
		}
		key := trafficKey{route, at - at%60, category}
		m := updated[key]
		if m == nil {
			m = &trafficMinute{key: key}
			updated[key] = m
		}
		m.add(trafficSample{at, first, id, reason})
		if id != "" {
			if prior := index[requestKey(route, id)]; prior != nil && prior.key.minute < refresh {
				if replaced[prior] == nil {
					replaced[prior] = make(map[string]bool)
				}
				replaced[prior][id] = true
			}
		}
	})
	if err != nil {
		return nil, err
	}
	// Published minutes are immutable: readers can aggregate outside the lock.
	minutes := make([]*trafficMinute, 0, len(history)+len(updated))
	for _, m := range history {
		if m.key.minute >= start && m.key.minute < refresh && replaced[m] == nil {
			minutes = append(minutes, m)
			continue
		}
		for _, sample := range m.samples {
			if sample.id != "" {
				delete(index, requestKey(m.key.StatusRoute, sample.id))
			}
			if m.key.minute >= start && m.key.minute < refresh && !replaced[m][sample.id] {
				if updated[m.key] == nil {
					updated[m.key] = &trafficMinute{key: m.key}
				}
				updated[m.key].add(sample)
			}
		}
	}
	for _, m := range updated {
		minutes = append(minutes, m)
	}
	remaining := maxCachedTrafficSamples
	for _, m := range minutes {
		remaining -= len(m.samples)
		if remaining < 0 {
			h.db, h.minutes, h.index = nil, nil, nil
			return minutes, nil
		}
	}
	for _, m := range updated {
		for _, sample := range m.samples {
			if sample.id != "" {
				index[requestKey(m.key.StatusRoute, sample.id)] = m
			}
		}
	}
	h.db, h.from, h.until, h.refreshed = model.LOG_DB, start, now, refreshed
	h.attribution = attribution
	h.groups = slices.Clone(groups)
	h.minutes, h.index = minutes, index
	return minutes, nil
}

func (b *statusBucket) merge(total, failed, timed int, sum float64) {
	b.Total += total
	b.Failed += failed
	if timed > 0 {
		b.TtftMs = (b.TtftMs*float64(b.timings) + sum) / float64(b.timings+timed)
		b.timings += timed
	}
}

func (data *channelStatus) aggregateTraffic(ctx context.Context, groups []string, byRoute map[model.StatusRoute]int, admin, usage bool, since, step int64, attribution model.StatusAttribution) error {
	history := &publicTraffic
	if admin {
		history = &channelTraffic
	}
	minutes, err := history.load(ctx, groups, admin, since, data.Now, attribution)
	if err != nil {
		return err
	}
	times := make([][]int64, len(data.Targets))
	for _, minute := range minutes {
		key := minute.key
		i, ok := byRoute[key.StatusRoute]
		if !ok || key.minute+60 <= since {
			continue
		}
		t := &data.Targets[i]
		ignored := slices.Contains(data.Policy.IgnoredErrors, key.category)
		failed := key.category != ""
		// Sliding windows can bisect a minute. Only those boundary minutes
		// need per-second inspection; all interior buckets merge directly.
		m := minute
		if key.minute < since || key.minute < t.Recent.At && key.minute+60 > t.Recent.At || (key.minute-since)%step+60 > step {
			m = &trafficMinute{key: key}
			for _, s := range minute.samples {
				if s.at < since {
					continue
				}
				if !ignored {
					t.Requests[min(int((s.at-since)/step), len(t.Requests)-1)].add(!failed, s.first)
					if s.at >= t.Recent.At {
						t.Recent.add(!failed, s.first)
					}
				}
				m.add(s)
			}
		} else if !ignored {
			failures := 0
			if failed {
				failures = len(m.samples)
			}
			t.Requests[min(int((key.minute-since)/step), len(t.Requests)-1)].merge(len(m.samples), failures, len(m.timings), m.sum)
			if key.minute >= t.Recent.At {
				t.Recent.merge(len(m.samples), failures, len(m.timings), m.sum)
			}
		}
		if len(m.samples) == 0 {
			continue
		}
		if t.TrafficTotal != nil {
			*t.TrafficTotal += len(m.samples)
		}
		if ignored {
			if admin || usage {
				if t.IgnoredCounts == nil {
					t.IgnoredCounts = make(map[string]int)
				}
				t.IgnoredCounts[key.category] += len(m.samples)
			}
			continue
		}
		if failed && (admin || usage) {
			if t.ErrorCounts == nil {
				t.ErrorCounts = make(map[string]int)
			}
			t.ErrorCounts[key.category] += len(m.samples)
			if admin && m.samples[0].at > t.lastErrorAt {
				t.LastError, t.lastErrorAt = m.samples[0].reason, m.samples[0].at
			}
		}
		t.LastRequestAt = max(t.LastRequestAt, m.samples[0].at)
		times[i] = append(times[i], m.timings...)
		t.WindowTtftMs += m.sum
	}
	for i, values := range times {
		if len(values) == 0 {
			continue
		}
		t := &data.Targets[i]
		slices.Sort(values)
		t.TimingSamples = len(values)
		t.WindowTtftMs /= float64(len(values))
		t.P50TtftMs = statusPercentile(values, 0.50)
		t.P95TtftMs = statusPercentile(values, 0.95)
		if admin || usage {
			slow, _ := slices.BinarySearch(values, int64(data.Policy.SlowMS))
			critical, _ := slices.BinarySearch(values, int64(data.Policy.CriticalMS))
			t.SlowSamples = len(values) - slow
			t.CriticalSamples = len(values) - critical
		}
	}
	return ctx.Err()
}

// Newest request goes at the right edge; an incomplete oldest bucket stays
// adjacent to the full buckets. The 15-minute badge remains time-based.
func (t *statusTarget) setRequestHistory(outcomes []model.StatusOutcome) {
	t.Requests = make([]statusBucket, 20)
	t.Probes = []statusBucket{}
	t.WindowTtftMs, t.P50TtftMs, t.P95TtftMs, t.TimingSamples, t.LastRequestAt = 0, 0, 0, 0, 0
	times := make([]int64, 0, len(outcomes))
	for i, s := range outcomes {
		b := &t.Requests[19-i/5]
		if b.Total == 0 {
			b.EndAt = s.At
		}
		b.At = s.At
		b.add(s.OK, s.FirstMS)
		t.LastRequestAt = max(t.LastRequestAt, s.At)
		if s.FirstMS > 0 {
			times = append(times, s.FirstMS)
			t.WindowTtftMs += float64(s.FirstMS)
		}
	}
	if len(times) > 0 {
		slices.Sort(times)
		t.TimingSamples = len(times)
		t.WindowTtftMs /= float64(len(times))
		t.P50TtftMs = statusPercentile(times, 0.5)
		t.P95TtftMs = statusPercentile(times, 0.95)
	}
}

// Linear interpolation on sorted observations, including the even-sample median.
func statusPercentile(sorted []int64, p float64) float64 {
	rank := p * float64(len(sorted)-1)
	left, right := int(rank), int(math.Ceil(rank))
	return float64(sorted[left]) + (rank-float64(left))*float64(sorted[right]-sorted[left])
}
