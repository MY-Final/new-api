package model

import (
	"crypto/subtle"
	"errors"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
)

const (
	OIDCRequestPurpose = "oidc_consent"
	oidcCodePurpose    = "oidc_code"
	oidcAccessPurpose  = "oidc_userinfo"
	OIDCAccessLifetime = 5 * time.Minute
)

type OIDCRequest struct {
	Issuer, ClientID, RedirectURI, Scope, Nonce, State, Challenge string
}

type OIDCGrant struct {
	Request  OIDCRequest
	Identity AuthSessionIdentity
}

func GetOIDCRequest(raw string) (OIDCRequest, error) {
	var request OIDCRequest
	flow, err := GetAuthFlow(raw, AuthFlowMatch{Purpose: OIDCRequestPurpose})
	if err != nil {
		return request, err
	}
	err = common.UnmarshalJsonStr(flow.Payload, &request)
	return request, err
}

func DecideOIDCRequest(raw string, r OIDCRequest, identity AuthSessionIdentity, approve bool) (string, error) {
	var code string
	_, err := ConsumeAuthFlowWithAction(raw, AuthFlowMatch{Purpose: OIDCRequestPurpose, Provider: r.ClientID}, func(tx *gorm.DB, flow *AuthFlow) error {
		var stored OIDCRequest
		if common.UnmarshalJsonStr(flow.Payload, &stored) != nil || stored != r {
			return ErrAuthFlowInvalid
		}
		if !approve {
			return nil
		}
		if err := ValidateAuthSessionWithTx(tx, identity); err != nil {
			return err
		}
		payload, err := common.Marshal(OIDCGrant{Request: r, Identity: identity})
		if err != nil {
			return err
		}
		code, _, err = createAuthFlowWithTx(tx, AuthFlowCreate{Purpose: oidcCodePurpose, Provider: r.ClientID, UserId: identity.UserID, SessionId: identity.SessionID, Payload: string(payload), ExpiresAt: time.Now().Add(time.Minute)})
		return err
	})
	return code, err
}

func ExchangeOIDCCode(code, issuer, clientID, redirect, challenge string) (string, OIDCGrant, error) {
	var access string
	var grant OIDCGrant
	match := AuthFlowMatch{Purpose: oidcCodePurpose, Provider: clientID}
	valid := func(flow *AuthFlow) bool {
		return common.UnmarshalJsonStr(flow.Payload, &grant) == nil && grant.Request.Issuer == issuer && grant.Request.ClientID == clientID && grant.Request.RedirectURI == redirect && subtle.ConstantTimeCompare([]byte(grant.Request.Challenge), []byte(challenge)) == 1
	}
	_, err := ConsumeAuthFlowWithAction(code, match, func(tx *gorm.DB, flow *AuthFlow) error {
		if !valid(flow) {
			return ErrAuthFlowInvalid
		}
		if err := ValidateAuthSessionWithTx(tx, grant.Identity); err != nil {
			return err
		}
		var err error
		access, _, err = createAuthFlowWithTx(tx, AuthFlowCreate{Purpose: oidcAccessPurpose, Provider: flow.TokenHash, UserId: flow.UserId, SessionId: flow.SessionId, Payload: flow.Payload, ExpiresAt: time.Now().Add(OIDCAccessLifetime)})
		return err
	})
	// A repeated, valid redemption revokes only the UserInfo grant issued for this code.
	if errors.Is(err, ErrAuthFlowConsumed) {
		var used AuthFlow
		if applyAuthFlowMatch(DB, code, match).First(&used).Error == nil && valid(&used) {
			if revokeErr := DB.Model(&AuthFlow{}).Where("purpose = ? AND provider = ? AND consumed_at IS NULL", oidcAccessPurpose, used.TokenHash).Update("consumed_at", time.Now()).Error; revokeErr != nil {
				return "", OIDCGrant{}, revokeErr
			}
		}
	}
	return access, grant, err
}

func GetOIDCGrant(access string) (OIDCGrant, error) {
	var grant OIDCGrant
	flow, err := GetAuthFlow(access, AuthFlowMatch{Purpose: oidcAccessPurpose})
	if err != nil {
		return grant, err
	}
	err = common.UnmarshalJsonStr(flow.Payload, &grant)
	return grant, err
}
