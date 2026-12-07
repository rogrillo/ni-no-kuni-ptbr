package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"regexp"
)

const (
	storeDir    = ".nnk-ptbr-beta"
	activeDir   = storeDir + "/ativa"
	backupDir   = activeDir + "/originais"
	journalFile = activeDir + "/estado.json"
	journalNext = activeDir + "/estado.next"
	stagedFile  = activeDir + "/estagio"
	margin      = 256 << 20

	preparing = "preparando"
	applying  = "aplicando"
	installed = "instalada"
	restoring = "restaurando"
	restored  = "original"
)

var runIDPattern = regexp.MustCompile("^[0-9a-f]{32}$")
var errInterrupted = errors.New("interrupção injetada")

type journal struct {
	Format, Version, Pin, GameID, RunID, Phase string
}

type engine struct {
	*game
	*payload
	running    func() (bool, error)
	space      func(string) (uint64, error)
	progress   func(string, int, int)
	checkpoint func(string, int) error
	// Versão gravada no registro. A beta anterior anexada (upgrade.go) usa a versão dela e só restaura.
	version     string
	restoreOnly bool
	previous    *engine
}

func newEngine(g *game, p *payload) *engine {
	return &engine{game: g, payload: p, running: gameRunning, space: freeSpace, version: version}
}

func (e *engine) gameClosed() error {
	open, err := e.running()
	if err != nil {
		return fmt.Errorf("não foi possível verificar se o jogo está fechado: %w", err)
	}
	if open {
		return errors.New("feche o jogo antes de continuar")
	}
	return nil
}

func (e *engine) checkSpace(bytes int64) error {
	available, err := e.space(e.root.Name())
	if err != nil {
		return err
	}
	if available < uint64(bytes) {
		return fmt.Errorf("espaço insuficiente no volume do jogo: %.2f GiB livres, %.2f GiB necessários",
			float64(available)/(1<<30), float64(bytes)/(1<<30))
	}
	return nil
}

func (e *engine) installSpace() int64 {
	return e.backupBytes + max(e.largestOutput, e.largestOriginal) + margin
}
func (e *engine) restoreSpace() int64 { return e.largestOriginal + margin }

func backupName(i int) string { return fmt.Sprintf("%s/%04d", backupDir, i) }

func (e *engine) ensureDir(dir string) error {
	err := e.root.Mkdir(dir, 0700)
	if err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	if err := e.checkDirectory(dir); err != nil {
		return err
	}
	return syncDir(e.root, path.Dir(dir))
}

func (e *engine) acquire(write bool) (*os.File, error) {
	if write {
		if err := e.ensureDir(storeDir); err != nil {
			return nil, err
		}
	}
	if err := e.checkDirectory(storeDir); err != nil {
		return nil, err
	}
	name := storeDir + "/lock"
	_, err := e.plain(name, false)
	create := errors.Is(err, os.ErrNotExist) && write
	if err != nil && !create {
		return nil, err
	}
	flags := os.O_RDWR
	if create {
		flags |= os.O_CREATE | os.O_EXCL
	}
	f, err := e.root.OpenFile(name, flags, 0600)
	if errors.Is(err, os.ErrExist) && create {
		return e.acquire(false)
	}
	if err != nil {
		return nil, err
	}
	_, volume, links, idErr := objectID(f)
	if idErr != nil || volume != e.volume || links != 1 {
		f.Close()
		return nil, errors.New("arquivo de trava redirecionado")
	}
	if err := tryLock(f); err != nil {
		f.Close()
		return nil, fmt.Errorf("outra operação está em andamento ou a trava está inacessível: %w", err)
	}
	return f, nil
}

func (e *engine) loadJournal() (*journal, error) {
	if _, err := e.plain(activeDir, true); errors.Is(err, os.ErrNotExist) {
		return nil, nil
	} else if err != nil {
		return nil, err
	}
	f, _, err := e.open(journalFile)
	if errors.Is(err, os.ErrNotExist) {
		entries, listErr := fs.ReadDir(e.root.FS(), activeDir)
		if listErr != nil {
			return nil, listErr
		}
		if len(entries) == 0 || len(entries) == 1 && entries[0].Name() == path.Base(journalNext) {
			return &journal{Phase: preparing}, nil
		}
		return nil, errors.New("diretório da operação sem registro; preserve os arquivos e a pasta de backup")
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, 8193))
	if err != nil || len(raw) > 8192 {
		return nil, errors.New("registro da beta ilegível")
	}
	var j journal
	if err := decodeJSON(raw, &j); err != nil {
		return nil, fmt.Errorf("registro da beta inválido: %w", err)
	}
	if j.Format != "nnk-ptbr-beta-journal-v1" || j.Version != e.version || j.Pin != e.pin ||
		j.GameID != e.id || !runIDPattern.MatchString(j.RunID) {
		return nil, errors.New("registro de outro pacote ou instalação; use o instalador que criou o backup")
	}
	switch j.Phase {
	case preparing, applying, installed, restoring, restored:
		return &j, nil
	default:
		return nil, errors.New("estado desconhecido no registro da beta")
	}
}

func newRun() string {
	var id [16]byte
	rand.Read(id[:])
	return hex.EncodeToString(id[:])
}

func (e *engine) mark(j *journal, phase string) error {
	next := *j
	next.Phase = phase
	if err := e.removeScratch(journalNext); err != nil {
		return err
	}
	if err := e.writeNew(journalNext, 0600, func(w io.Writer) error {
		return json.NewEncoder(w).Encode(next)
	}); err != nil {
		return err
	}
	if _, err := e.plain(journalFile, false); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := replace(e.root, journalNext, journalFile); err != nil {
		return err
	}
	*j = next
	return nil
}

func (e *engine) archive(j *journal) error {
	if j.RunID == "" {
		j.RunID = newRun()
	}
	dest := storeDir + "/encerrada-" + j.RunID
	if _, err := e.root.Lstat(dest); !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("arquivo de histórico já existe ou está inacessível: %s", dest)
	}
	if err := e.checkDirectory(activeDir); err != nil {
		return err
	}
	return replace(e.root, activeDir, dest)
}

func (e *engine) note(label string, i int) {
	if e.progress != nil {
		e.progress(label, i, len(e.Files))
	}
}

func (e *engine) point(when string, i int) error {
	if e.checkpoint != nil {
		return e.checkpoint(when, i)
	}
	return nil
}

type fileState int

const (
	baseFile fileState = iota
	betaFile
)

func (e *engine) state(i int) (fileState, error) {
	row := e.Files[i]
	n, sha, err := e.hash(e.paths[i])
	if err != nil {
		return baseFile, err
	}
	switch {
	case n == row.OriginalBytes && sha == row.OriginalSha256:
		return baseFile, nil
	case n == row.ModifiedBytes && sha == row.ModifiedSha256:
		return betaFile, nil
	default:
		return baseFile, fmt.Errorf("conflito: %s não coincide com a base nem com a beta deste pacote", e.paths[i])
	}
}

func (e *engine) checkFiles(expected *fileState) ([]fileState, error) {
	out := make([]fileState, len(e.Files))
	for i := range e.Files {
		state, err := e.state(i)
		if err != nil {
			return nil, err
		}
		if expected != nil && state != *expected {
			if *expected == baseFile {
				return nil, fmt.Errorf("já traduzido sem autorização para sobrepor ou adotar: %s. Use uma instalação original separada da pilha de desenvolvimento", e.paths[i])
			}
			return nil, fmt.Errorf("arquivo da beta voltou ao original fora do instalador: %s", e.paths[i])
		}
		out[i] = state
	}
	return out, nil
}

func (e *engine) checkBackups() error {
	for i, row := range e.Files {
		if err := e.checkHash(backupName(i), row.OriginalBytes, row.OriginalSha256); err != nil {
			return fmt.Errorf("backup original inválido para %s: %w", row.Path, err)
		}
	}
	return nil
}

func (e *engine) verify() (bool, error) {
	j, err := e.loadJournal()
	if err != nil {
		return false, err
	}
	expected := baseFile
	if j != nil {
		if j.Phase != installed {
			return false, errors.New("operação pendente; use Recuperar interrupção")
		}
		expected = betaFile
	}
	if _, err := e.checkFiles(&expected); err != nil {
		return false, err
	}
	if j != nil {
		return true, e.checkBackups()
	}
	return false, nil
}

func (e *engine) planInstall() (bool, error) {
	if err := e.gameClosed(); err != nil {
		return false, err
	}
	applied, err := e.verify()
	if err != nil || applied {
		return applied, err
	}
	if err := installCompatibility(e.root.Name()); err != nil {
		return false, err
	}
	if err := e.checkSpace(e.installSpace()); err != nil {
		return false, err
	}
	return false, e.checkPatches()
}

func (e *engine) install() (bool, error) {
	if e.restoreOnly {
		return false, errors.New("a beta anterior só pode ser restaurada por este instalador")
	}
	lock, err := e.acquire(true)
	if err != nil {
		return false, err
	}
	defer lock.Close()
	if err := e.checkExecutable(); err != nil {
		return false, err
	}
	applied, err := e.planInstall()
	if err != nil || applied {
		return applied, err
	}
	if err := e.root.Mkdir(activeDir, 0700); err != nil {
		return false, err
	}
	if err := syncDir(e.root, storeDir); err != nil {
		return false, err
	}
	j := journal{Format: "nnk-ptbr-beta-journal-v1", Version: e.version, Pin: e.pin, GameID: e.id, RunID: newRun()}
	if err := e.mark(&j, preparing); err != nil {
		return false, err
	}
	err = e.installFiles(&j)
	if err == nil {
		return false, nil
	}
	if errors.Is(err, errInterrupted) {
		return false, err
	}
	if recovery := e.undo(&j); recovery != nil {
		return false, fmt.Errorf("instalação interrompida: %w. Recuperação pendente: %v", err, recovery)
	}
	return false, fmt.Errorf("instalação interrompida e compensada; originais confirmados: %w", err)
}

func (e *engine) installFiles(j *journal) error {
	if err := e.ensureDir(backupDir); err != nil {
		return err
	}
	for i, row := range e.Files {
		if err := e.copyNew(e.paths[i], backupName(i), row.OriginalBytes); err != nil {
			return err
		}
		e.note("Backup", i+1)
	}
	if err := e.checkBackups(); err != nil {
		return err
	}
	if err := e.mark(j, applying); err != nil {
		return err
	}
	for i, row := range e.Files {
		if err := e.stageDelta(i); err != nil {
			return fmt.Errorf("%s: %w", row.Path, err)
		}
		if err := e.swap(i, baseFile); err != nil {
			return err
		}
		if err := e.point("install-replaced", i); err != nil {
			return err
		}
		e.note("Instalação", i+1)
	}
	want := betaFile
	if _, err := e.checkFiles(&want); err != nil {
		return err
	}
	return e.mark(j, installed)
}

func (e *engine) stageDelta(i int) error {
	row := e.Files[i]
	base, st, err := e.open(backupName(i))
	if err != nil {
		return err
	}
	defer base.Close()
	sum, err := hashReader(base, row.OriginalBytes)
	if err != nil || sum != row.OriginalSha256 {
		return errors.New("original do jogador diverge")
	}
	patch, err := e.Open(row.Patch)
	if err != nil {
		return err
	}
	defer patch.Close()
	return e.writeNew(stagedFile, st.Mode(), func(w io.Writer) error {
		return applyDelta(w, base, patch, row)
	})
}

func (e *engine) swap(i int, expected fileState) error {
	if err := e.gameClosed(); err != nil {
		return err
	}
	row := e.Files[i]
	writtenBytes, writtenHash := row.ModifiedBytes, row.ModifiedSha256
	if expected == baseFile {
		if err := installCompatibility(e.root.Name()); err != nil {
			return err
		}
	} else {
		if err := e.restoreCompatibility(); err != nil {
			return err
		}
		writtenBytes, writtenHash = row.OriginalBytes, row.OriginalSha256
	}
	if err := e.checkHash(stagedFile, writtenBytes, writtenHash); err != nil {
		return err
	}
	got, err := e.state(i)
	if err != nil {
		return err
	}
	if got != expected {
		return fmt.Errorf("alvo mudou após a conferência: %s", e.paths[i])
	}
	if err := e.checkDirectory(path.Dir(e.paths[i])); err != nil {
		return err
	}
	if _, err := e.plain(stagedFile, false); err != nil {
		return err
	}
	return replace(e.root, stagedFile, e.paths[i])
}

func (e *engine) restoreCompatibility() error {
	if app, err := steamApp(e.root.Name()); err == nil && app.str("stateflags") != "4" {
		return errors.New("a Steam indica instalação, verificação ou atualização pendente; tente após concluir")
	} else if err != nil && !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("não foi possível conferir o estado da Steam: %w", err)
	}
	return nil
}

func (e *engine) restoreReady(j *journal, recover bool) error {
	if j == nil {
		return errors.New("nenhum registro ativo desta beta; restauração não disponível")
	}
	if err := e.gameClosed(); err != nil {
		return err
	}
	if err := e.restoreCompatibility(); err != nil {
		return err
	}
	if !recover && j.Phase != installed {
		return errors.New("a operação anterior está pendente; use Recuperar interrupção")
	}
	if j.Phase == preparing || j.Phase == restored {
		want := baseFile
		_, err := e.checkFiles(&want)
		return err
	}
	if recover && j.Phase == installed {
		return errors.New("a beta está instalada; use Verificar ou Restaurar original")
	}
	if err := e.checkBackups(); err != nil {
		return err
	}
	if j.Phase == installed {
		want := betaFile
		if _, err := e.checkFiles(&want); err != nil {
			return err
		}
	} else if _, err := e.checkFiles(nil); err != nil {
		return err
	}
	return e.checkSpace(e.restoreSpace())
}

func (e *engine) restore(recover bool) error {
	lock, err := e.acquire(false)
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := e.checkExecutable(); err != nil {
		return err
	}
	j, err := e.loadJournal()
	if err != nil {
		return err
	}
	if err := e.restoreReady(j, recover); err != nil {
		return err
	}
	return e.undo(j)
}

func (e *engine) undo(j *journal) error {
	want := baseFile
	if j.Phase == preparing || j.Phase == restored {
		if _, err := e.checkFiles(&want); err != nil {
			return err
		}
		return e.archive(j)
	}
	if err := e.gameClosed(); err != nil {
		return err
	}
	if err := e.checkBackups(); err != nil {
		return err
	}
	states, err := e.checkFiles(nil)
	if err != nil {
		return err
	}
	if err := e.mark(j, restoring); err != nil {
		return err
	}
	if err := e.removeScratch(stagedFile); err != nil {
		return err
	}
	for i, row := range e.Files {
		if states[i] == betaFile {
			if err := e.copyNew(backupName(i), stagedFile, row.OriginalBytes); err != nil {
				return err
			}
			if err := e.swap(i, betaFile); err != nil {
				return err
			}
			if err := e.point("restore-replaced", i); err != nil {
				return err
			}
		}
		e.note("Restauração", i+1)
	}
	if _, err := e.checkFiles(&want); err != nil {
		return err
	}
	if err := e.mark(j, restored); err != nil {
		return err
	}
	return e.archive(j)
}
