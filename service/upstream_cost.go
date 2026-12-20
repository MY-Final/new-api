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
	"github.com/QuantumNous/new-api/constant"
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
	if tokenBilling && info.ChannelMeta != nil && info.ChannelType == constant.ChannelTypeSub2API &&
		info.ChannelSetting.UpstreamCostRatio == nil {
		// Sub2API declares its multiplier against the original list price.
		// Prefer it over the subscription plan estimate, which is based on the
		// already discounted subscription charge.
		if rate := info.ResolveSub2APIRate(150 * time.Millisecond); rate != nil {
			resolved, ratio, source = &rate.Base, &rate.Effective, "sub2api"
		}
	}
	setCostDetail(other, original, charged, ratio, source, resolved)
}

// requestBillingCostRatio converts the log's cost into a multiplier applied to
// the subscription quota so subscription cost analytics use the same upstream
// cost as the consume log.
func requestBillingCostRatio(info *relaycommon.RelayInfo, allowSub2API bool) float64 {
	if info == nil {
		return 0
	}
	ratio, source := UpstreamCostRatio(info)
	if ratio == nil && info.SubscriptionCostRatio > 0 {
		ratio, source = &info.SubscriptionCostRatio, "subscription"
	}
	if allowSub2API && info.ChannelMeta != nil && info.ChannelType == constant.ChannelTypeSub2API &&
		info.ChannelSetting.UpstreamCostRatio == nil && !info.PriceData.UsePrice && !isFixedPriceSettlement(info, nil) {
		if rate := info.ResolveSub2APIRate(150 * time.Millisecond); rate != nil {
			ratio, source = &rate.Effective, "sub2api"
		}
	}
	if ratio == nil {
		return 0
	}
	value := *ratio
	if source != "subscription" {
		groupRatio := info.PriceData.GroupRatioInfo.GroupRatio
		if groupRatio <= 0 || math.IsNaN(groupRatio) || math.IsInf(groupRatio, 0) {
			return 0
		}
		value /= groupRatio
	}
	if value < 0 || math.IsNaN(value) || math.IsInf(value, 0) {
		return 0
	}
	return value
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
