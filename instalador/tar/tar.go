// Empacotamento local. A lista e os modos não dependem do filesystem Windows.
package main

import (
	"archive/tar"
	"compress/gzip"
	"io"
	"log"
	"os"
	"path/filepath"
)

func main() {
	if len(os.Args) != 3 {
		log.Fatal("uso: tar-4abc <pasta de estágio> <arquivo novo.tar.gz>")
	}
	if err := archive(os.Args[1], os.Args[2]); err != nil {
		log.Fatal(err)
	}
}

func archive(dir, output string) error {
	dst, err := os.OpenFile(output, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		return err
	}
	defer dst.Close()
	zip := gzip.NewWriter(dst)
	bundle := tar.NewWriter(zip)
	for _, row := range []struct {
		name string
		mode int64
	}{{"instalar.sh", 0755}, {"ninokuni-ptbr", 0755}, {"LEIA-ME.txt", 0644}} {
		if err := appendFile(bundle, filepath.Join(dir, row.name), row.name, row.mode); err != nil {
			return err
		}
	}
	if err := bundle.Close(); err != nil {
		return err
	}
	if err := zip.Close(); err != nil {
		return err
	}
	return dst.Sync()
}

func appendFile(bundle *tar.Writer, file, name string, mode int64) error {
	src, err := os.Open(file)
	if err != nil {
		return err
	}
	defer src.Close()
	st, err := src.Stat()
	if err != nil {
		return err
	}
	err = bundle.WriteHeader(&tar.Header{Name: name, Mode: mode, Size: st.Size(), Format: tar.FormatUSTAR})
	if err != nil {
		return err
	}
	_, err = io.Copy(bundle, src)
	return err
}
