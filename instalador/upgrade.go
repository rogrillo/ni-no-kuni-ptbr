package main

// Atualização a partir da beta anterior (Fase 4H).
//
// O executável traz só o MANIFESTO da beta anterior, sem as diferenças dela: ele basta para restaurar os originais pelo
// backup que a beta anterior deixou na pasta do jogo. Atualizar é restaurar a beta anterior, pelas regras e pelo registro
// dela (o mesmo motor, com a versão e o manifesto dela), e em seguida fazer a instalação limpa desta versão. Cada etapa é uma
// transação que já existia e é recuperável; não há estado intermediário novo. Uma interrupção na primeira etapa deixa o
// registro da beta anterior, que "Recuperar interrupção" conclui; na segunda, deixa o registro desta versão.
//
// O backup da beta anterior fica arquivado em .nnk-ptbr-beta/encerrada-<id>, como em toda restauração.

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"strings"
)

const (
	previousVersion = "0.1.0-beta.1"
	previousPin     = "272cf8aa0b36eb5744a1af2dc1cd025c07b6920159b905253cef39daa5908408"
)

// A beta anterior só restaura: nunca instala e nunca lê diferenças. Cada recurso dela tem de existir nesta versão com o
// mesmo original (as duas partem da mesma instalação original).
func newPreviousEngine(g *game, current *payload, fsys fs.FS, pin string) (*engine, error) {
	if fsys == nil {
		return nil, nil
	}
	prev, err := loadPayload(fsys, pin)
	if err != nil {
		return nil, fmt.Errorf("manifesto da beta anterior: %w", err)
	}
	now := make(map[string]resource, len(current.Files))
	for _, row := range current.Files {
		now[strings.ToLower(row.Path)] = row
	}
	for _, row := range prev.Files {
		cur, ok := now[strings.ToLower(row.Path)]
		if !ok || cur.Path != row.Path || cur.OriginalSha256 != row.OriginalSha256 || cur.OriginalBytes != row.OriginalBytes {
			return nil, fmt.Errorf("manifesto da beta anterior incompatível com esta versão: %s", row.Path)
		}
	}
	old := &game{root: g.root}
	if err := old.identify(g.executableSHA, prev.Files); err != nil {
		return nil, err
	}
	if old.id != g.id || old.volume != g.volume {
		return nil, errors.New("identidade da pasta do jogo mudou")
	}
	e := newEngine(old, prev)
	e.version, e.restoreOnly = previousVersion, true
	return e, nil
}

func (e *engine) attachPrevious(fsys fs.FS, pin string) error {
	prev, err := newPreviousEngine(e.game, e.payload, fsys, pin)
	if err != nil {
		return err
	}
	e.previous = prev
	e.syncPrevious()
	return nil
}

func (e *engine) syncPrevious() {
	if p := e.previous; p != nil {
		p.running, p.space, p.progress, p.checkpoint = e.running, e.space, e.progress, e.checkpoint
	}
}

// Registro ativo da beta anterior, se houver. Um registro desta versão, nenhum registro ou um registro ilegível para as duas
// devolve nil (o fluxo normal desta versão trata e recusa o último).
func (e *engine) previousJournal() *journal {
	if e.previous == nil {
		return nil
	}
	if _, err := e.loadJournal(); err == nil {
		return nil
	}
	j, err := e.previous.loadJournal()
	if err != nil {
		return nil
	}
	return j
}

// Atualização possível: beta anterior instalada, íntegra e com backup íntegro; arquivos novos desta versão no original;
// Steam compatível; espaço para o backup e o estágio desta versão; diferenças incorporadas íntegras.
func (e *engine) planUpgrade(j *journal) error {
	e.syncPrevious()
	if j.Phase != installed {
		return errors.New("há uma operação pendente da beta anterior; use Recuperar interrupção antes de instalar")
	}
	if err := e.previous.restoreReady(j, false); err != nil {
		return fmt.Errorf("beta anterior: %w", err)
	}
	old := make(map[string]bool, len(e.previous.Files))
	for _, row := range e.previous.Files {
		old[strings.ToLower(row.Path)] = true
	}
	for i, row := range e.Files {
		if old[strings.ToLower(row.Path)] {
			continue
		}
		state, err := e.state(i)
		if err != nil {
			return err
		}
		if state != baseFile {
			return fmt.Errorf("já traduzido sem autorização para sobrepor ou adotar: %s", e.paths[i])
		}
	}
	if err := installCompatibility(e.root.Name()); err != nil {
		return err
	}
	if err := e.checkSpace(max(e.installSpace(), e.previous.restoreSpace())); err != nil {
		return err
	}
	return e.checkPatches()
}

func (e *engine) upgrade(j *journal) error {
	if err := e.planUpgrade(j); err != nil {
		return err
	}
	if err := e.previous.restore(false); err != nil {
		return fmt.Errorf("restauração da beta anterior: %w", err)
	}
	if err := e.point("upgrade-restored", 0); err != nil {
		return err
	}
	if _, err := e.install(); err != nil {
		return fmt.Errorf("os originais foram restaurados, mas a instalação da %s falhou: %w", version, err)
	}
	return nil
}

// Operações quando a pasta ainda tem a beta anterior.
func (e *engine) operatePrevious(j *journal, action string, out io.Writer, approve func() bool) (int, error) {
	e.syncPrevious()
	p := e.previous
	fmt.Fprintf(out, "Encontrada a beta anterior (%s) nesta pasta.\n", previousVersion)
	switch action {
	case "verify":
		err := e.observe(func() error {
			if _, err := p.verify(); err != nil {
				return fmt.Errorf("beta anterior: %w", err)
			}
			fmt.Fprintf(out, "Beta anterior %s e backup íntegros: %d/%d. Use Instalar para atualizar para a %s.\n", previousVersion, len(p.Files), len(p.Files), version)
			return nil
		})
		return 0, err
	case "install", "plan":
		if err := e.observe(func() error { return e.planUpgrade(j) }); err != nil {
			return 1, err
		}
		fmt.Fprintf(out, "Operação: atualizar da %s para a %s (restaurar os originais pelo backup da %s e instalar a %s com backup novo). Espaço necessário no volume do jogo: %.2f GiB.\n",
			previousVersion, version, previousVersion, version, float64(max(e.installSpace(), p.restoreSpace()))/(1<<30))
		if action == "plan" {
			fmt.Fprintln(out, "Simulação aprovada. Nenhum arquivo gravado.")
			return 0, nil
		}
		if !approve() {
			fmt.Fprintln(out, "Cancelado. Nenhum arquivo gravado.")
			return 2, nil
		}
		if err := e.upgrade(j); err != nil {
			return 1, err
		}
		fmt.Fprintf(out, "Atualização concluída: %s instalada, SHA-256 verificado em %d/%d recursos. Backup da %s arquivado em %s/encerrada-%s.\n",
			version, len(e.Files), len(e.Files), previousVersion, storeDir, j.RunID)
		return 0, nil
	case "restore", "recover":
		recover := action == "recover"
		if err := e.observe(func() error { return p.restoreReady(j, recover) }); err != nil {
			return 1, err
		}
		if recover {
			fmt.Fprintf(out, "Operação: recuperar a interrupção da beta anterior (%s) e confirmar a base original.\n", previousVersion)
		} else {
			fmt.Fprintf(out, "Operação: restaurar original a partir do backup da beta anterior (%s).\n", previousVersion)
		}
		if j.Phase != preparing && j.Phase != restored {
			fmt.Fprintf(out, "Espaço necessário para o estágio: %.2f GiB.\n", float64(p.restoreSpace())/(1<<30))
		}
		if !approve() {
			fmt.Fprintln(out, "Cancelado. Nenhum arquivo gravado.")
			return 2, nil
		}
		if err := p.restore(recover); err != nil {
			return 1, err
		}
		fmt.Fprintf(out, "Original confirmado em %d/%d recursos da beta anterior. Histórico preservado em %s.\n", len(p.Files), len(p.Files), storeDir)
		return 0, nil
	default:
		return 1, errors.New("use plan, install, verify, restore ou recover")
	}
}

// Motor desta versão com a beta anterior anexada (quando o executável a traz).
func prepareEngine(g *game, p *payload) (*engine, error) {
	e := newEngine(g, p)
	if err := e.attachPrevious(packagedPrevious(), previousPin); err != nil {
		return nil, err
	}
	return e, nil
}
