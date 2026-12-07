//go:build !beta_release

package main

import "io/fs"

func packagedPayload() fs.FS { return nil }
