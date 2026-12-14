package service

import (
	"context"
	"crypto/sha256"
	"io"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/samber/hot"
	"golang.org/x/sync/singleflight"
)

var sub2APIRates = hot.NewHotCache[string, *relaycommon.Sub2APIBillingRate](hot.LRU, 4096).WithTTL(time.Minute).Build()
var sub2APILookups singleflight.Group

func Sub2APIBillingRate(baseURL, key string, settings dto.ChannelSettings, refresh bool) *relaycommon.Sub2APIBillingRate {
	baseURL = strings.TrimRight(baseURL, "/")
	if baseURL == "" || key == "" {
		return nil
	}
	digest := sha256.Sum256([]byte(baseURL + "\x00" + key + "\x00" + settings.Proxy))
	id := string(digest[:])
	if !refresh {
		if rate, found := sub2APIRates.MustGet(id); found {
			return rate
		}
	}
	value, _, _ := sub2APILookups.Do(id, func() (any, error) {
		rate := fetchSub2APIBillingRate(baseURL, key, settings)
		if rate == nil {
			sub2APIRates.SetWithTTL(id, nil, 15*time.Second)
		} else {
			sub2APIRates.Set(id, rate)
		}
		return rate, nil
	})
	return value.(*relaycommon.Sub2APIBillingRate)
}

func fetchSub2APIBillingRate(baseURL, key string, settings dto.ChannelSettings) *relaycommon.Sub2APIBillingRate {
	client, err := GetHttpClientWithProxySettings(settings.Proxy, settings)
	if err != nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/v1/sub2api/billing", nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Authorization", "Bearer "+key)
	probe := *client
	probe.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := probe.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil
	}
	var payload struct {
		Object    string   `json:"object"`
		Version   int      `json:"schema_version"`
		Scope     string   `json:"billing_scope"`
		Base      *float64 `json:"resolved_rate_multiplier"`
		Effective *float64 `json:"effective_rate_multiplier"`
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 16385))
	if err != nil || len(body) > 16384 || common.Unmarshal(body, &payload) != nil ||
		payload.Object != "sub2api.key_billing" || payload.Version != 1 || payload.Scope != "token" ||
		payload.Base == nil || payload.Effective == nil || *payload.Base < 0 || *payload.Effective < 0 {
		return nil
	}
	return &relaycommon.Sub2APIBillingRate{Base: *payload.Base, Effective: *payload.Effective}
}

func UpstreamCostRatio(info *relaycommon.RelayInfo) (*float64, string) {
	if info.BillingSource == BillingSourceSubscription && info.SubscriptionCostRatio > 0 {
		return &info.SubscriptionCostRatio, "subscription"
	}
	if info.ChannelMeta != nil && info.ChannelSetting.UpstreamCostRatio != nil {
		return info.ChannelSetting.UpstreamCostRatio, "channel"
	}
	return nil, ""
}

func appendCostDetail(other *model.LogOther, info *relaycommon.RelayInfo, original float64, charged int, tokenBilling bool) {
	ratio, source := UpstreamCostRatio(info)
	var resolved *float64
	if ratio == nil && tokenBilling && info.ChannelMeta != nil && info.Sub2APIRate != nil {
		select {
		case rate := <-info.Sub2APIRate:
			if rate != nil {
				resolved, ratio, source = &rate.Base, &rate.Effective, "sub2api"
			}
		case <-time.After(150 * time.Millisecond):
		}
	}
	setCostDetail(other, original, charged, ratio, source, resolved)
}

func setCostDetail(other *model.LogOther, original float64, charged int, ratio *float64, source string, resolved *float64) {
	if original < 0 || math.IsNaN(original) || math.IsInf(original, 0) {
		return
	}
	detail := map[string]any{"original_quota": original}
	other.SetAdmin("billing_detail", detail)
	if ratio == nil {
		return
	}
	base := original
	if source == "subscription" {
		base = float64(charged)
	}
	cost := base * *ratio
	if *ratio < 0 || math.IsNaN(cost) || math.IsInf(cost, 0) {
		return
	}
	if resolved != nil {
		detail["resolved_rate_multiplier"] = *resolved
	}
	detail["upstream_cost_quota"] = cost
	detail["upstream_cost_ratio"] = *ratio
	detail["cost_source"] = source
}
