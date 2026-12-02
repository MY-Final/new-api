package model

import "gorm.io/gorm"

type PublicRelayStatsSummary struct {
	RequestCount     int64 `json:"request_count"`
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	TotalTokens      int64 `json:"total_tokens"`
	Quota            int64 `json:"quota"`
}

type PublicRelayModelStat struct {
	ModelName        string `json:"model_name"`
	RequestCount     int64  `json:"request_count"`
	PromptTokens     int64  `json:"prompt_tokens"`
	CompletionTokens int64  `json:"completion_tokens"`
	TotalTokens      int64  `json:"total_tokens"`
}

type PublicRelayTokenStat struct {
	TokenName        string `json:"token_name"`
	RequestCount     int64  `json:"request_count"`
	PromptTokens     int64  `json:"prompt_tokens"`
	CompletionTokens int64  `json:"completion_tokens"`
	TotalTokens      int64  `json:"total_tokens"`
}

type PublicRelayStats struct {
	Summary PublicRelayStatsSummary `json:"summary"`
	ByModel []PublicRelayModelStat  `json:"by_model"`
	ByToken []PublicRelayTokenStat  `json:"by_token"`
}

// GetPublicRelayStats aggregates consume logs emitted by public credentials
// (token_name == "public" or "public:*") within the optional unix timestamp range.
func GetPublicRelayStats(startTimestamp, endTimestamp int64) (*PublicRelayStats, error) {
	baseQuery := LOG_DB.Table("logs").
		Where("type = ?", LogTypeConsume).
		Where("token_name = ? OR token_name LIKE ?", "public", "public:%")

	if startTimestamp > 0 {
		baseQuery = baseQuery.Where("created_at >= ?", startTimestamp)
	}
	if endTimestamp > 0 {
		baseQuery = baseQuery.Where("created_at <= ?", endTimestamp)
	}

	var summary PublicRelayStatsSummary
	if err := baseQuery.Session(&gorm.Session{}).
		Select("COUNT(*) as request_count, COALESCE(SUM(prompt_tokens), 0) as prompt_tokens, COALESCE(SUM(completion_tokens), 0) as completion_tokens, COALESCE(SUM(prompt_tokens), 0) + COALESCE(SUM(completion_tokens), 0) as total_tokens, COALESCE(SUM(quota), 0) as quota").
		Scan(&summary).Error; err != nil {
		return nil, err
	}

	var byModel []PublicRelayModelStat
	if err := baseQuery.Session(&gorm.Session{}).
		Select("model_name, COUNT(*) as request_count, COALESCE(SUM(prompt_tokens), 0) as prompt_tokens, COALESCE(SUM(completion_tokens), 0) as completion_tokens, COALESCE(SUM(prompt_tokens), 0) + COALESCE(SUM(completion_tokens), 0) as total_tokens").
		Group("model_name").
		Order("total_tokens DESC").
		Limit(50).
		Scan(&byModel).Error; err != nil {
		return nil, err
	}

	var byToken []PublicRelayTokenStat
	if err := baseQuery.Session(&gorm.Session{}).
		Select("token_name, COUNT(*) as request_count, COALESCE(SUM(prompt_tokens), 0) as prompt_tokens, COALESCE(SUM(completion_tokens), 0) as completion_tokens, COALESCE(SUM(prompt_tokens), 0) + COALESCE(SUM(completion_tokens), 0) as total_tokens").
		Group("token_name").
		Order("total_tokens DESC").
		Limit(50).
		Scan(&byToken).Error; err != nil {
		return nil, err
	}

	if byModel == nil {
		byModel = []PublicRelayModelStat{}
	}
	if byToken == nil {
		byToken = []PublicRelayTokenStat{}
	}

	return &PublicRelayStats{
		Summary: summary,
		ByModel: byModel,
		ByToken: byToken,
	}, nil
}
