//go:build linux

package guest

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/nashaad/vera/go/internal/airlock"
)

// fetch makes one HTTP request from inside the VM, through the guest's egress
// proxy. The host parses the body; the request itself never leaves from the
// host, so the allowlist applies to web fetch the same way it applies to curl.
func fetch(req *airlock.Request, env map[string]string) (*airlock.Answer, error) {
	target, err := url.Parse(req.URL)
	if err != nil || (target.Scheme != "http" && target.Scheme != "https") {
		return nil, &airlock.Failure{Code: "EINVAL", Message: "fetch needs an http or https URL"}
	}
	proxy := env["HTTPS_PROXY"]
	if target.Scheme == "http" {
		proxy = env["HTTP_PROXY"]
	}
	if proxy == "" {
		return nil, &airlock.Failure{Code: "ENETUNREACH", Message: "the VM has no egress proxy configured"}
	}
	proxyURL, err := url.Parse(proxy)
	if err != nil {
		return nil, &airlock.Failure{Code: "EINVAL", Message: "bad proxy URL"}
	}
	client := &http.Client{
		Transport: &http.Transport{Proxy: http.ProxyURL(proxyURL)},
		// Redirects come back to the host, which checks each hop itself.
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	ctx, cancel := context.WithTimeout(context.Background(), fetchTimeout)
	defer cancel()
	method := req.Method
	if method == "" {
		method = http.MethodGet
	}
	if method != http.MethodGet && method != http.MethodHead {
		return nil, &airlock.Failure{Code: "EINVAL", Message: "fetch allows GET and HEAD only"}
	}
	httpReq, err := http.NewRequestWithContext(ctx, method, target.String(), nil)
	if err != nil {
		return nil, err
	}
	for k, v := range req.Headers {
		httpReq.Header.Set(k, v)
	}
	resp, err := client.Do(httpReq)
	if err != nil {
		return nil, &airlock.Failure{Code: "ECONNREFUSED", Message: err.Error()}
	}
	defer resp.Body.Close()
	limit := req.MaxBytes
	if limit <= 0 || limit > defaultFetchLimit {
		limit = defaultFetchLimit
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	if err != nil {
		return nil, err
	}
	truncated := int64(len(body)) > limit
	if truncated {
		body = body[:limit]
	}
	headers := make(map[string]string, len(resp.Header))
	for k, v := range resp.Header {
		headers[strings.ToLower(k)] = strings.Join(v, ", ")
	}
	return &airlock.Answer{
		Status:    resp.StatusCode,
		Headers:   headers,
		Data:      body,
		Truncated: truncated,
		FinalURL:  resp.Request.URL.String(),
	}, nil
}
