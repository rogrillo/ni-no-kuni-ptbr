//go:build beta_release

package main

import (
	"embed"
	"io/fs"
)

// payload/anterior traz só o manifesto da beta anterior (restauração pelo backup dela; ver upgrade.go).
//
//go:embed payload/manifest.json payload/delta/*.gz payload/anterior/manifest.json
var releaseFiles embed.FS

func sub(dir string) fs.FS {
	payload, err := fs.Sub(releaseFiles, dir)
	if err != nil {
		panic(err)
	}
	return payload
}

func packagedPayload() fs.FS  { return sub("payload") }
func packagedPrevious() fs.FS { return sub("payload/anterior") }
