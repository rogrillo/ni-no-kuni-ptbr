package main

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
)

type game struct {
	root                      *os.Root
	id                        string
	volume                    uint64
	paths                     []string
	executable, executableSHA string
}

func openGame(dir, executableSHA string, rows []resource) (*game, error) {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return nil, err
	}
	real, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, err
	}
	if filepath.Clean(real) != abs && !(runtime.GOOS == "windows" && strings.EqualFold(filepath.Clean(real), abs)) {
		return nil, errors.New("pasta do jogo redirecionada; selecione a pasta física")
	}
	root, err := os.OpenRoot(real)
	if err != nil {
		return nil, err
	}
	g := &game{root: root}
	if err := g.identify(executableSHA, rows); err != nil {
		root.Close()
		return nil, err
	}
	return g, nil
}

func (g *game) identify(executableSHA string, rows []resource) error {
	base, err := g.root.Open(".")
	if err != nil {
		return err
	}
	g.id, g.volume, _, err = objectID(base)
	base.Close()
	if err != nil || g.id == "" {
		return fmt.Errorf("identidade da pasta do jogo: %w", err)
	}
	g.executable, err = g.physical(exeName)
	if err != nil {
		return fmt.Errorf("executável do jogo ausente ou ambíguo: %w", err)
	}
	g.executableSHA = executableSHA
	if err := g.checkExecutable(); err != nil {
		return err
	}
	g.paths = make([]string, len(rows))
	for i, row := range rows {
		g.paths[i], err = g.physical(row.Path)
		if err != nil {
			return fmt.Errorf("instalação incompleta ou ambígua em %s: %w", row.Path, err)
		}
	}
	return nil
}

func (g *game) checkExecutable() error {
	exe, info, err := g.open(g.executable)
	if err != nil {
		return err
	}
	defer exe.Close()
	if info.Size() <= 0 || info.Size() > 512<<20 {
		return errors.New("tamanho inválido do executável do jogo")
	}
	sum, err := hashReader(exe, info.Size())
	if err != nil || sum != g.executableSHA {
		return errors.New("executável do jogo incompatível com a identidade da beta")
	}
	return nil
}

func (g *game) physical(rel string) (string, error) {
	dir := "."
	parts := strings.Split(rel, "/")
	for i, part := range parts {
		rows, err := fs.ReadDir(g.root.FS(), dir)
		if err != nil {
			return "", err
		}
		actual := ""
		for _, row := range rows {
			if strings.EqualFold(row.Name(), part) {
				if actual != "" {
					return "", fmt.Errorf("nomes ambíguos em %s: %s", dir, part)
				}
				actual = row.Name()
			}
		}
		if actual == "" {
			return "", fmt.Errorf("%w: %s", os.ErrNotExist, rel)
		}
		dir = path.Join(dir, actual)
		if _, err := g.plain(dir, i < len(parts)-1); err != nil {
			return "", err
		}
	}
	return dir, nil
}

// Lstat explícito em cada componente. Root também limita operações à pasta
// aberta. Volumes diferentes e arquivos com mais de um vínculo são recusados.
func (g *game) plain(rel string, dir bool) (os.FileInfo, error) {
	if !fs.ValidPath(rel) {
		return nil, fmt.Errorf("caminho inválido: %s", rel)
	}
	parts := strings.Split(rel, "/")
	var st os.FileInfo
	for i := range parts {
		name := strings.Join(parts[:i+1], "/")
		var err error
		st, err = g.root.Lstat(name)
		if err != nil {
			return nil, err
		}
		wantDir := i < len(parts)-1 || dir
		if redirected(st) || wantDir && !st.IsDir() || !wantDir && !st.Mode().IsRegular() {
			return nil, fmt.Errorf("link, redirecionamento ou tipo inválido: %s", name)
		}
	}
	return st, nil
}

func (g *game) open(rel string) (*os.File, os.FileInfo, error) {
	checked, err := g.plain(rel, false)
	if err != nil {
		return nil, nil, err
	}
	f, err := g.root.Open(rel)
	if err != nil {
		return nil, nil, err
	}
	_, volume, links, err := objectID(f)
	actual, statErr := f.Stat()
	if err != nil || statErr != nil || volume != g.volume || links != 1 ||
		!actual.Mode().IsRegular() || !os.SameFile(checked, actual) {
		f.Close()
		return nil, nil, fmt.Errorf("arquivo mudou, está em outro volume ou tem múltiplos vínculos: %s", rel)
	}
	return f, actual, nil
}

func (g *game) checkDirectory(rel string) error {
	if _, err := g.plain(rel, true); err != nil {
		return err
	}
	f, err := g.root.Open(rel)
	if err != nil {
		return err
	}
	defer f.Close()
	_, volume, _, err := objectID(f)
	if err != nil || g.volume != volume {
		return fmt.Errorf("diretório em outro volume: %s", rel)
	}
	return nil
}

func (g *game) hash(rel string) (int64, string, error) {
	f, info, err := g.open(rel)
	if err != nil {
		return 0, "", err
	}
	defer f.Close()
	if info.Size() < 0 || info.Size() > 3<<30 {
		return 0, "", fmt.Errorf("arquivo fora do limite: %s", rel)
	}
	sum, err := hashReader(f, info.Size())
	return info.Size(), sum, err
}

func (g *game) checkHash(rel string, bytes int64, sha string) error {
	n, found, err := g.hash(rel)
	if err != nil {
		return err
	}
	if n != bytes || found != sha {
		return fmt.Errorf("tamanho ou SHA-256 divergente: %s", rel)
	}
	return nil
}

func (g *game) writeNew(rel string, mode fs.FileMode, body func(io.Writer) error) error {
	if err := g.checkDirectory(path.Dir(rel)); err != nil {
		return err
	}
	f, err := g.root.OpenFile(rel, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	err = body(f)
	if err == nil {
		err = f.Chmod(mode.Perm())
	}
	if err == nil {
		err = f.Sync()
	}
	closeErr := f.Close()
	if err == nil && closeErr == nil {
		err = syncDir(g.root, path.Dir(rel))
	}
	return errors.Join(err, closeErr)
}

func (g *game) copyNew(from, to string, size int64) error {
	f, st, err := g.open(from)
	if err != nil {
		return err
	}
	defer f.Close()
	if st.Size() != size {
		return fmt.Errorf("tamanho divergente: %s", from)
	}
	return g.writeNew(to, st.Mode(), func(w io.Writer) error {
		n, err := io.Copy(w, io.LimitReader(f, size+1))
		if err == nil && n != size {
			return fmt.Errorf("tamanho mudou durante a cópia: %s", from)
		}
		return err
	})
}

func (g *game) removeScratch(rel string) error {
	if _, err := g.plain(rel, false); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	f, _, err := g.open(rel)
	if err != nil {
		return err
	}
	f.Close()
	return g.root.Remove(rel)
}
