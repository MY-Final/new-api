package common

type Sub2APIBillingRate struct {
	Base      float64 `json:"resolved_rate_multiplier"`
	Effective float64 `json:"effective_rate_multiplier"`
}
