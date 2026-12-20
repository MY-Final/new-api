package sub2api

import (
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/relay/channel/newapi"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

type Adaptor struct {
	newapi.Adaptor
}

func (a *Adaptor) DoResponse(c *gin.Context, resp *http.Response, info *relaycommon.RelayInfo) (any, *types.NewAPIError) {
	if common.LogConsumeEnabled && info.ChannelMeta != nil && info.ChannelSetting.UpstreamCostRatio == nil && !info.PriceData.UsePrice &&
		info.RelayMode != relayconstant.RelayModeImagesGenerations && info.RelayMode != relayconstant.RelayModeImagesEdits {
		// Capture the selected key before a retry can replace the channel metadata.
		baseURL, key, settings := info.ChannelBaseUrl, info.ApiKey, info.ChannelSetting
		rates := make(chan *relaycommon.Sub2APIBillingRate, 1)
		info.Sub2APIRate = rates
		go func() {
			rates <- service.Sub2APIBillingRate(baseURL, key, settings, false)
			close(rates)
		}()
	}
	return a.Adaptor.DoResponse(c, resp, info)
}

func (a *Adaptor) GetModelList() []string {
	return ModelList
}

func (a *Adaptor) GetChannelName() string {
	return ChannelName
}
