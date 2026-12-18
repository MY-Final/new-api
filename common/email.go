package common

import (
	"bytes"
	"crypto/tls"
	"encoding/base64"
	"fmt"
	"mime/quotedprintable"
	"net"
	"net/smtp"
	"strings"
	"time"
)

// Email purposes classify outgoing mail for the delivery statistics panel.
// SendTemplateEmail records the template key, which uses these same names.
const (
	EmailPurposeVerify       = "verify"
	EmailPurposeReset        = "reset"
	EmailPurposeBinding      = "binding"
	EmailPurposeSecurity     = "security"
	EmailPurposeQuota        = "quota"
	EmailPurposeUsage        = "usage"
	EmailPurposeTicket       = "ticket"
	EmailPurposeNotification = "notification"
	EmailPurposeOther        = "other"
)

// Email transport names as stored in options and delivery statistics.
const (
	EmailProviderSMTP   = "smtp"
	EmailProviderResend = "resend"
)

// EmailDeliveryRecorder receives one record per delivery attempt. main wires it
// to the statistics store once the database is ready, so a nil recorder (tests,
// tooling) records nothing.
var EmailDeliveryRecorder func(purpose string, provider string, delivered bool)

// EmailProviderResolver chooses the transport for one message, applying
// per-purpose overrides and the pre-flight quota check. It returns an error when
// no transport may send; main wires it to the delivery policy, so a nil resolver
// keeps the global selector.
var EmailProviderResolver func(purpose string) (string, error)

// EmailProviderName is the configured sending method. Installations that never
// saved a selector keep sending through SMTP.
func EmailProviderName() string {
	OptionMapRWMutex.RLock()
	provider := OptionMap["EmailProvider"]
	OptionMapRWMutex.RUnlock()
	if provider == "" {
		return EmailProviderSMTP
	}
	return provider
}

// A delivery must use the same server, TLS policy and credentials throughout,
// even if the administrator edits the mail settings during the handshake.
type smtpSettings struct {
	server             string
	port               int
	from               string
	username           string
	password           string
	implicitTLS        bool
	startTLS           bool
	insecureSkipVerify bool
	forceLogin         bool
}

func smtpSettingsSnapshot() smtpSettings {
	OptionMapRWMutex.RLock()
	defer OptionMapRWMutex.RUnlock()
	return smtpSettings{
		server:             SMTPServer,
		port:               SMTPPort,
		from:               SMTPFrom,
		username:           SMTPAccount,
		password:           SMTPToken,
		implicitTLS:        SMTPSSLEnabled || (SMTPPort == 465 && !SMTPStartTLSEnabled),
		startTLS:           SMTPStartTLSEnabled,
		insecureSkipVerify: SMTPInsecureSkipVerify,
		forceLogin:         SMTPForceAuthLogin,
	}
}

func generateMessageID(from string) (string, error) {
	_, domain, ok := strings.Cut(from, "@")
	if !ok {
		return "", fmt.Errorf("invalid SMTP account")
	}
	return fmt.Sprintf("<%d.%s@%s>", time.Now().UnixNano(), GetRandomString(12), domain), nil
}

func (s smtpSettings) newClient(addr string) (*smtp.Client, error) {
	// Bound the whole exchange, including the greeting, TLS handshake and DATA.
	deadline := time.Now().Add(20 * time.Second)
	dialer := net.Dialer{Deadline: deadline}
	conn, err := dialer.Dial("tcp", addr)
	if err != nil {
		return nil, err
	}
	if err := conn.SetDeadline(deadline); err != nil {
		_ = conn.Close()
		return nil, err
	}
	config := &tls.Config{
		ServerName:         s.server,
		InsecureSkipVerify: s.insecureSkipVerify, // #nosec G402 -- admin-controlled SMTP compatibility option.
	}
	if s.implicitTLS {
		conn = tls.Client(conn, config)
	}
	client, err := smtp.NewClient(conn, s.server)
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	if s.startTLS && !s.implicitTLS {
		if supported, _ := client.Extension("STARTTLS"); !supported {
			_ = client.Close()
			return nil, fmt.Errorf("SMTP server does not support STARTTLS")
		}
		if err := client.StartTLS(config); err != nil {
			_ = client.Close()
			return nil, err
		}
	}
	return client, nil
}

func SendEmail(purpose string, subject string, receiver string, content string) (err error) {
	provider := EmailProviderName()
	OptionMapRWMutex.RLock()
	resendKey := OptionMap["ResendApiKey"]
	resendFrom := OptionMap["ResendFrom"]
	systemName := SystemName
	OptionMapRWMutex.RUnlock()
	if EmailDeliveryRecorder != nil {
		defer func() { EmailDeliveryRecorder(purpose, provider, err == nil) }()
	}
	if EmailProviderResolver != nil {
		resolved, resolveErr := EmailProviderResolver(purpose)
		provider = resolved
		if resolveErr != nil {
			return resolveErr
		}
	}
	// One selector controls delivery. Never fall back to a second provider:
	// a failed response does not prove that the first provider did not send.
	switch provider {
	case EmailProviderResend:
		return sendResendEmail(resendKey, resendFrom, systemName, subject, receiver, content)
	case EmailProviderSMTP:
	default:
		return NewMessage("Email sending method must be SMTP or Resend")
	}
	settings := smtpSettingsSnapshot()
	if settings.from == "" { // for compatibility
		settings.from = settings.username
	}
	id, err := generateMessageID(settings.from)
	if err != nil {
		return err
	}
	if settings.server == "" && settings.username == "" {
		return NewMessage("SMTP server is not configured")
	}
	recipients := make([]string, 0, 2)
	for _, candidate := range strings.Split(receiver, ";") {
		if trimmed := strings.TrimSpace(candidate); trimmed != "" {
			recipients = append(recipients, trimmed)
		}
	}
	if len(recipients) == 0 {
		return fmt.Errorf("email receiver is empty")
	}
	encodedSubject := fmt.Sprintf("=?UTF-8?B?%s?=", base64.StdEncoding.EncodeToString([]byte(subject)))
	// SMTP DATA lines must stay below the RFC 5321 998-octet limit. Rendered
	// HTML is usually one long line, so encode the body with quoted-printable,
	// which also keeps non-ASCII text intact.
	var encodedBody bytes.Buffer
	writer := quotedprintable.NewWriter(&encodedBody)
	if _, err := writer.Write([]byte(content)); err != nil {
		return err
	}
	if err := writer.Close(); err != nil {
		return err
	}
	mail := []byte(fmt.Sprintf("To: %s\r\n"+
		"From: %s <%s>\r\n"+
		"Subject: %s\r\n"+
		"Date: %s\r\n"+
		"Message-ID: %s\r\n"+ // 添加 Message-ID 头
		"Content-Type: text/html; charset=UTF-8\r\n"+
		"Content-Transfer-Encoding: quoted-printable\r\n\r\n%s\r\n",
		strings.Join(recipients, ", "), systemName, settings.from, encodedSubject, time.Now().Format(time.RFC1123Z), id, encodedBody.String()))
	addr := fmt.Sprintf("%s:%d", settings.server, settings.port)
	client, err := settings.newClient(addr)
	if err != nil {
		return err
	}
	defer client.Close()
	if settings.username != "" && settings.password != "" {
		if err = client.Auth(&smtpAutoAuth{smtpSettings: settings}); err != nil {
			return err
		}
	}
	if err = client.Mail(settings.from); err != nil {
		return err
	}
	for _, recipient := range recipients {
		if err = client.Rcpt(recipient); err != nil {
			return err
		}
	}
	w, err := client.Data()
	if err != nil {
		return err
	}
	_, err = w.Write(mail)
	if err != nil {
		return err
	}
	err = w.Close()
	if err != nil {
		return err
	}
	err = client.Quit()
	if err != nil {
		SysError(LogText("failed to send email to %s: %v", receiver, err))
	}
	return err
}
