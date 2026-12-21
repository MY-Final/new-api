package billing_setting

import (
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"

	"github.com/QuantumNous/new-api/common"
)

const GroupContextOption = "billing_setting.group_context_prices"

type ContextPrice struct {
	Mode      string              `json:"mode"`
	Threshold int                 `json:"threshold,omitempty"`
	Prices    map[string]*float64 `json:"prices,omitempty"`
}

var contextTiers = regexp.MustCompile(`^len\s*<=\s*[0-9]+\s*\?\s*(tier\("[^"\\\r\n]+",\s*([^()]+)\))\s*:\s*tier\("[^"\\\r\n]+",\s*([^()]+)\)$`)
var tokenTerm = regexp.MustCompile(`^(p|c|cr|cc|cc12h|cc1h)\s*\*\s*[0-9]+(?:\.[0-9]+)?$`)

func (rule ContextPrice) expression(base string) (string, error) {
	invalid := errors.New("invalid long-context pricing rule")
	tiers, extra, hasExtra := strings.Cut(base, "|||")
	match := contextTiers.FindStringSubmatch(strings.TrimSpace(tiers))
	if match == nil {
		return "", invalid
	}
	var terms []string
	for index, tier := range match[2:] {
		seen := map[string]bool{}
		for term := range strings.SplitSeq(tier, "+") {
			parts := tokenTerm.FindStringSubmatch(strings.TrimSpace(term))
			if parts == nil || seen[parts[1]] {
				return "", invalid
			}
			key := parts[1]
			seen[key] = true
			if index == 1 && rule.Mode == "custom" {
				price := rule.Prices[key]
				if price == nil || math.IsNaN(*price) || *price < 0 || *price > 1e9 || (key == "p" || key == "c") && *price == 0 {
					return "", invalid
				}
				terms = append(terms, fmt.Sprintf("%s * %g", key, *price))
			}
		}
		if !seen["p"] || !seen["c"] {
			return "", invalid
		}
	}
	expr := match[1]
	switch rule.Mode {
	case "standard":
		if rule.Threshold != 0 || len(rule.Prices) != 0 {
			return "", invalid
		}
	case "custom":
		if rule.Threshold < 1 || rule.Threshold > 1_000_000_000 || len(terms) != len(rule.Prices) {
			return "", invalid
		}
		expr = fmt.Sprintf(`len <= %d ? %s : tier("long_context", %s)`, rule.Threshold, expr, strings.Join(terms, " + "))
	default:
		return "", invalid
	}
	if hasExtra {
		expr += " |||" + extra
	}
	return expr, nil
}

func ValidateGroupContextPrices(value string) error {
	var rules map[string]map[string]ContextPrice
	if err := common.UnmarshalJsonStr(value, &rules); err != nil || rules == nil {
		return errors.New("expected a model to group pricing map")
	}
	for name, groups := range rules {
		base, ok := GetBillingExpr(name)
		if !ok || GetBillingMode(name) != BillingModeTieredExpr || len(groups) == 0 {
			return fmt.Errorf("unsupported tiered model: %s", name)
		}
		for group, rule := range groups {
			if strings.TrimSpace(group) == "" || group == "auto" {
				return errors.New("expected a routing group")
			}
			expr, err := rule.expression(base)
			if err != nil {
				return err
			}
			if err = SmokeTestExpr(expr); err != nil {
				return err
			}
		}
	}
	return nil
}

func GroupContextExpressions(name, base string) map[string]string {
	common.OptionMapRWMutex.RLock()
	rules := billingSetting.GroupContextPrices[name]
	common.OptionMapRWMutex.RUnlock()
	if len(rules) == 0 {
		return nil
	}
	expressions := make(map[string]string, len(rules))
	for group, rule := range rules {
		if expr, err := rule.expression(base); err == nil {
			expressions[group] = expr
		}
	}
	return expressions
}
