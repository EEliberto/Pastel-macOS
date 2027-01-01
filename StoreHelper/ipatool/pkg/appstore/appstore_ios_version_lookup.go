package appstore

import (
	"errors"
	"fmt"
	gohttp "net/http"
	"slices"
	"strconv"
	"strings"

	"github.com/majd/ipatool/v2/pkg/http"
)

// Only a catalog 404 confirms absence; empty or malformed metadata is an error.
var errIOSCatalogAppNotFound = errors.New("iOS catalog lookup returned HTTP 404")

type catalogVersionLookupItem struct {
	ID         string `json:"id,omitempty"`
	Type       string `json:"type,omitempty"`
	Attributes struct {
		DeviceFamilies     []string                                    `json:"deviceFamilies,omitempty"`
		PlatformAttributes map[string]catalogVersionPlatformAttributes `json:"platformAttributes,omitempty"`
	} `json:"attributes,omitempty"`
}

type catalogVersionPlatformAttributes struct {
	BundleID          string                    `json:"bundleId,omitempty"`
	ExternalVersionID platformVersionExternalID `json:"externalVersionId,omitempty"`
}

func (t *appstore) lookupCatalogExternalVersionID(app App, countryCode string, platform Platform) (string, error) {
	device, key, system := string(platform), "ios", "iOS"
	if platform == PlatformVisionOS {
		device, key, system = "realityDevice", "xros", "visionOS"
	}

	// This is the JSON catalog API used by the public App Store client.
	res, err := t.platformClient.Send(http.Request{
		URL:            fmt.Sprintf("https://apps.apple.com/api/apps/v1/catalog/%s/apps/%d?platform=%s", strings.ToLower(countryCode), app.ID, device),
		Method:         http.MethodGET,
		ResponseFormat: http.ResponseFormatJSON,
	})
	if err != nil {
		return "", fmt.Errorf("%s catalog lookup request failed: %w", system, err)
	}

	if res.StatusCode == gohttp.StatusNotFound && platform != PlatformVisionOS {
		return "", errIOSCatalogAppNotFound
	}

	if res.StatusCode != gohttp.StatusOK {
		return "", fmt.Errorf("%s catalog lookup returned HTTP %d", system, res.StatusCode)
	}

	if len(res.Data.Data) != 1 {
		return "", fmt.Errorf("%s catalog lookup must return exactly one app", system)
	}

	item := res.Data.Data[0]
	if item.ID != strconv.FormatInt(app.ID, 10) || item.Type != "apps" {
		return "", fmt.Errorf("%s catalog lookup returned a different app", system)
	}

	attributes, ok := item.Attributes.PlatformAttributes[key]
	if !ok || !slices.Contains(item.Attributes.DeviceFamilies, device) {
		return "", fmt.Errorf("%s catalog lookup returned no metadata for the requested platform", system)
	}

	if app.BundleID != "" && attributes.BundleID != app.BundleID {
		return "", fmt.Errorf("%s catalog lookup returned a different bundle identifier", system)
	}

	version := string(attributes.ExternalVersionID)
	if id, err := strconv.ParseUint(version, 10, 64); err != nil || id == 0 {
		return "", fmt.Errorf("%s catalog lookup returned no valid external version id", system)
	}

	return version, nil
}
