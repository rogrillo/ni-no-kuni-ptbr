//go:build beta_release

package main

import (
	"embed"
	"io/fs"
)

//go:embed payload/manifest.json payload/delta/*.gz
var releaseFiles embed.FS

func packagedPayload() fs.FS {
	payload, err := fs.Sub(releaseFiles, "payload")
	if err != nil {
		panic(err)
	}
	return payload
}
