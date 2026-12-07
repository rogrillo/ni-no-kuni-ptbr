package main

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

type vdf map[string]any

func (v vdf) str(key string) string { s, _ := v[key].(string); return s }
func (v vdf) child(key string) vdf  { object, _ := v[key].(vdf); return object }

// Valve KeyValues, restrito a árvores e strings, sem diretivas nem includes.
func parseVDF(s string) (vdf, error) {
	s = strings.TrimPrefix(s, "\uFEFF")
	next := func() (string, byte, error) {
		for {
			s = strings.TrimLeftFunc(s, unicode.IsSpace)
			if !strings.HasPrefix(s, "//") {
				break
			}
			_, remaining, _ := strings.Cut(s, "\n")
			s = remaining
		}
		if s == "" {
			return "", 0, nil
		}
		kind := s[0]
		s = s[1:]
		if kind == '{' || kind == '}' {
			return "", kind, nil
		}
		if kind != '"' {
			return "", 0, errors.New("campo desconhecido no arquivo Steam")
		}
		var out strings.Builder
		for len(s) != 0 {
			b := s[0]
			s = s[1:]
			if b == '"' {
				return out.String(), kind, nil
			}
			if b == '\\' && len(s) != 0 && (s[0] == '\\' || s[0] == '"') {
				b, s = s[0], s[1:]
			}
			out.WriteByte(b)
		}
		return "", 0, errors.New("string Steam não terminada")
	}
	var object func(depth int) (vdf, error)
	object = func(depth int) (vdf, error) {
		if depth > 32 {
			return nil, errors.New("árvore Steam excede a profundidade limite")
		}
		result := vdf{}
		for {
			k, kind, err := next()
			if err != nil {
				return nil, err
			}
			if (kind == 0 && depth == 0) || (kind == '}' && depth != 0) {
				return result, nil
			}
			k = strings.ToLower(k)
			if kind != '"' || k == "" || result[k] != nil {
				return nil, errors.New("chave Steam ausente ou duplicada")
			}
			value, kind, err := next()
			if err != nil {
				return nil, err
			}
			switch kind {
			case '"':
				result[k] = value
			case '{':
				result[k], err = object(depth + 1)
				if err != nil {
					return nil, err
				}
			default:
				return nil, errors.New("valor Steam inválido")
			}
		}
	}
	return object(0)
}

func readVDF(name string) (vdf, error) {
	st, err := os.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !st.Mode().IsRegular() || redirected(st) {
		return nil, errors.New("arquivo Steam redirecionado")
	}
	f, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	const limit = 4 << 20
	b, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(b) > limit {
		return nil, errors.New("arquivo Steam ilegível ou acima do limite")
	}
	return parseVDF(string(b))
}

func installDir(app vdf) (string, error) {
	dir := app.str("installdir")
	if app.str("appid") != appID || dir == "" || dir == "." || dir == ".." ||
		strings.ContainsAny(dir, "/\\:\x00\r\n") || strings.TrimRight(dir, " .") != dir {
		return "", errors.New("identidade ou pasta do jogo divergente no manifesto Steam")
	}
	return dir, nil
}

func foldedChild(dir, wanted string) (string, error) {
	items, err := os.ReadDir(dir)
	if err != nil {
		return "", err
	}
	found := ""
	for _, item := range items {
		if strings.EqualFold(item.Name(), wanted) {
			if found != "" {
				return "", fmt.Errorf("nomes ambíguos em %s: %s", dir, wanted)
			}
			found = item.Name()
		}
	}
	if found == "" {
		return "", fmt.Errorf("%w: %s", os.ErrNotExist, filepath.Join(dir, wanted))
	}
	return filepath.Join(dir, found), nil
}

func steamApp(root string) (vdf, error) {
	common := filepath.Dir(root)
	if !strings.EqualFold(filepath.Base(common), "common") ||
		!strings.EqualFold(filepath.Base(filepath.Dir(common)), "steamapps") {
		return nil, errors.New("selecione o jogo em steamapps/common, fora do prefixo Proton")
	}
	file, err := foldedChild(filepath.Dir(common), "appmanifest_"+appID+".acf")
	if err != nil {
		return nil, err
	}
	v, err := readVDF(file)
	if err != nil {
		return nil, err
	}
	app := v.child("appstate")
	dir, err := installDir(app)
	if err != nil || !strings.EqualFold(filepath.Base(root), dir) {
		return nil, errors.New("o manifesto Steam aponta para outra instalação")
	}
	return app, nil
}

func installCompatibility(root string) error {
	app, err := steamApp(root)
	if err != nil {
		return fmt.Errorf("não foi possível confirmar a instalação Steam: %w", err)
	}
	if app.str("buildid") != buildID || app.str("stateflags") != "4" {
		return fmt.Errorf("Steam precisa estar no estado instalado (4) e na build %s; encontrados estado %q e build %q",
			buildID, app.str("stateflags"), app.str("buildid"))
	}
	for _, key := range []string{"userconfig", "mountedconfig"} {
		if lang := app.child(key).str("language"); lang != "" && !strings.EqualFold(lang, "english") {
			return fmt.Errorf("configure o idioma do jogo na Steam para inglês antes de instalar (%s)", lang)
		}
	}
	if target := app.str("targetbuildid"); target != "" && target != "0" && target != buildID {
		return errors.New("a Steam registrou outra build como destino de atualização")
	}
	return nil
}

func discoverGames() []string {
	libraries := make(map[string]bool)
	games := make(map[string]bool)
	for _, base := range steamRoots() {
		if !filepath.IsAbs(base) {
			continue
		}
		dir, err := filepath.EvalSymlinks(base)
		if err != nil {
			continue
		}
		libraries[dir] = true
		apps, err := foldedChild(dir, "steamapps")
		if err != nil {
			continue
		}
		vdfFile, err := foldedChild(apps, "libraryfolders.vdf")
		if err != nil {
			continue
		}
		v, err := readVDF(vdfFile)
		if err != nil {
			continue
		}
		for key, field := range v.child("libraryfolders") {
			if key == "" || strings.Trim(key, "0123456789") != "" {
				continue
			}
			lib, ok := field.(vdf)
			path := lib.str("path")
			if !ok {
				path, _ = field.(string)
			}
			if !filepath.IsAbs(path) {
				continue
			}
			if real, err := filepath.EvalSymlinks(path); err == nil {
				libraries[real] = true
			}
		}
	}
	for lib := range libraries {
		apps, err := foldedChild(lib, "steamapps")
		if err != nil {
			continue
		}
		name, err := foldedChild(apps, "appmanifest_"+appID+".acf")
		if err != nil {
			continue
		}
		m, err := readVDF(name)
		if err != nil {
			continue
		}
		name, err = installDir(m.child("appstate"))
		if err != nil {
			continue
		}
		common, err := foldedChild(apps, "common")
		if err != nil {
			continue
		}
		if dir, err := foldedChild(common, name); err == nil {
			games[dir] = true
		}
	}
	var result []string
	for game := range games {
		result = append(result, game)
	}
	return result
}
