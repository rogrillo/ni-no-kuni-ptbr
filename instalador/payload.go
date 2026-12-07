package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"regexp"
	"strings"
)

const (
	version = "0.1.0-beta.2"
	appID   = "798460"
	buildID = "4428219"
	exeName = "NinoKuni_WotWW_Remastered.exe"
	exeSHA  = "2b4f713b341189ac0da19860e1941a3559ae10f27fa66f81578b7aab0944cacc"
	format  = "nnk-ptbr-xor-gzip-v1"
)

// Preenchido por -ldflags no empacotamento. A validação vem antes do JSON.
var manifestPin string

type resource struct {
	Path, OriginalSha256, ModifiedSha256, Patch, PatchSha256 string
	OriginalBytes, ModifiedBytes, PatchBytes                 int64
}

type manifest struct {
	Format, AppID, BuildID, Language, Locale string
	Files                                    []resource
}

type payload struct {
	fs.FS
	manifest
	pin                                         string
	backupBytes, largestOutput, largestOriginal int64
}

var resourcePath = regexp.MustCompile(
	"^data/(book/en/BigData/gvd[.]dat|(event|font|menu|rc)/([A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+[.](bin|p3img|p3igg|imgpak|mnupak))$")

func safeResource(name string) bool {
	if !fs.ValidPath(name) || !resourcePath.MatchString(name) || len(name) > 240 {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		stem := strings.ToUpper(strings.SplitN(part, ".", 2)[0])
		if stem == "CON" || stem == "AUX" || stem == "PRN" || stem == "NUL" ||
			(len(stem) == 4 && (strings.HasPrefix(stem, "COM") || strings.HasPrefix(stem, "LPT")) && stem[3] >= '0' && stem[3] <= '9') ||
			strings.HasSuffix(part, ".") {
			return false
		}
	}
	return true
}

func validSHA(s string) bool {
	_, err := hex.DecodeString(s)
	return err == nil && len(s) == 64 && strings.ToLower(s) == s
}

func digest(b []byte) string { return fmt.Sprintf("%x", sha256.Sum256(b)) }

func decodeJSON(raw []byte, value any) error {
	reader := json.NewDecoder(bytes.NewReader(raw))
	reader.DisallowUnknownFields()
	if err := reader.Decode(value); err != nil {
		return err
	}
	var extra any
	if reader.Decode(&extra) != io.EOF {
		return errors.New("dados extras no JSON")
	}
	return nil
}

func readCapped(fsys fs.FS, name string, limit int64) ([]byte, error) {
	file, err := fsys.Open(name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	b, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err == nil && int64(len(b)) > limit {
		err = fmt.Errorf("%s excede o tamanho permitido", name)
	}
	return b, err
}

func loadPayload(fsys fs.FS, pin string) (*payload, error) {
	if fsys == nil || !validSHA(pin) {
		return nil, errors.New("este executável não contém um pacote beta")
	}
	raw, err := readCapped(fsys, "manifest.json", 1<<20)
	if err != nil {
		return nil, err
	}
	if digest(raw) != pin {
		return nil, errors.New("SHA-256 do manifesto incorporado diverge")
	}
	p := &payload{FS: fsys, pin: pin}
	if err := decodeJSON(raw, &p.manifest); err != nil {
		return nil, err
	}
	if p.Format != format || p.AppID != appID || p.BuildID != buildID ||
		p.Language != "english" || p.Locale != "pt-BR" || len(p.Files) == 0 || len(p.Files) > 2000 {
		return nil, errors.New("manifesto de formato, jogo ou idioma incompatível")
	}
	names := make(map[string]bool)
	var modifiedTotal, patchTotal int64
	for i, row := range p.Files {
		key := strings.ToLower(row.Path)
		if !safeResource(row.Path) || names[key] || row.Patch != fmt.Sprintf("delta/%04d.gz", i) ||
			!validSHA(row.OriginalSha256) || !validSHA(row.ModifiedSha256) || !validSHA(row.PatchSha256) ||
			row.OriginalSha256 == row.ModifiedSha256 || row.OriginalBytes <= 0 || row.OriginalBytes > 3<<30 ||
			row.ModifiedBytes < 0 || row.ModifiedBytes > 3<<30 || row.PatchBytes <= 0 || row.PatchBytes > 4<<30 {
			return nil, fmt.Errorf("entrada inválida no manifesto (%d)", i)
		}
		names[key] = true
		p.backupBytes += row.OriginalBytes
		modifiedTotal += row.ModifiedBytes
		patchTotal += row.PatchBytes
		p.largestOutput = max(p.largestOutput, row.ModifiedBytes)
		p.largestOriginal = max(p.largestOriginal, row.OriginalBytes)
	}
	if p.backupBytes > 8<<30 || modifiedTotal > 8<<30 || patchTotal > 8<<30 {
		return nil, errors.New("somas do manifesto excedem os limites")
	}
	return p, nil
}

func hashReader(src io.Reader, size int64) (string, error) {
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(src, size+1))
	if err != nil {
		return "", err
	}
	if n != size {
		return "", fmt.Errorf("tamanho divergente (%d em vez de %d bytes)", n, size)
	}
	return hex.EncodeToString(h.Sum(nil)), nil
}

func (p *payload) checkPatches() error {
	for _, row := range p.Files {
		file, err := p.Open(row.Patch)
		if err != nil {
			return err
		}
		sha, err := hashReader(file, row.PatchBytes)
		file.Close()
		if err != nil || sha != row.PatchSha256 {
			return fmt.Errorf("diferença incorporada inválida para %s", row.Path)
		}
	}
	return nil
}

func applyDelta(dst io.Writer, base io.ReaderAt, compressed io.Reader, row resource) error {
	if row.OriginalBytes <= 0 {
		return errors.New("base vazia")
	}
	raw := bufio.NewReader(compressed)
	in, err := gzip.NewReader(raw)
	if err != nil {
		return err
	}
	defer in.Close()
	in.Multistream(false)
	mask, original := make([]byte, 256<<10), make([]byte, 256<<10)
	h := sha256.New()
	out := io.MultiWriter(dst, h)
	for at := int64(0); at < row.ModifiedBytes; {
		chunk := mask[:min(int64(len(mask)), row.ModifiedBytes-at)]
		if _, err := io.ReadFull(in, chunk); err != nil {
			return fmt.Errorf("diferença truncada ou corrompida: %w", err)
		}
		for j := 0; j < len(chunk); {
			offset := (at + int64(j)) % row.OriginalBytes
			n := int(min(int64(len(chunk)-j), row.OriginalBytes-offset))
			if _, err := base.ReadAt(original[:n], offset); err != nil {
				return err
			}
			for k := 0; k < n; k++ {
				chunk[j+k] ^= original[k]
			}
			j += n
		}
		if _, err := out.Write(chunk); err != nil {
			return err
		}
		at += int64(len(chunk))
	}
	if n, err := in.Read(mask[:1]); n != 0 || err != io.EOF {
		return errors.New("gzip inválido ou saída acima do limite")
	}
	if _, err := raw.ReadByte(); err != io.EOF {
		return errors.New("dados após o único membro gzip")
	}
	if hex.EncodeToString(h.Sum(nil)) != row.ModifiedSha256 {
		return errors.New("SHA-256 do arquivo reconstruído diverge")
	}
	return nil
}
