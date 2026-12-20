package common

import "time"

type Sub2APIBillingRate struct {
	Base      float64 `json:"resolved_rate_multiplier"`
	Effective float64 `json:"effective_rate_multiplier"`
}

// ResolveSub2APIRate reads the in-flight upstream billing declaration once.
// Settlement and the usage log share the same result, and a slow lookup falls
// back to the configured estimate without delaying both stages separately.
func (info *RelayInfo) ResolveSub2APIRate(timeout time.Duration) *Sub2APIBillingRate {
	if info == nil || info.ChannelMeta == nil {
		return nil
	}
	meta := info.ChannelMeta
	if meta.sub2APIRateResolved {
		return meta.sub2APIRateValue
	}
	meta.sub2APIRateResolved = true
	if meta.Sub2APIRate == nil {
		return nil
	}
	select {
	case rate := <-meta.Sub2APIRate:
		meta.Sub2APIRate = nil
		meta.sub2APIRateValue = rate
		return rate
	case <-time.After(timeout):
		meta.Sub2APIRate = nil
		return nil
	}
}
