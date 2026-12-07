package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"sort"
	"strconv"
	"strings"
)

const windowTitle = "Ni no Kuni • Português do Brasil"

var dismissed = errors.New("janela fechada")

type desktopUI struct {
	kde  bool
	call func(...string) (string, error)
}

func findDesktop() *desktopUI {
	if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		return nil
	}
	for _, tool := range []string{"kdialog", "zenity"} {
		path, err := exec.LookPath(tool)
		if err != nil {
			continue
		}
		return &desktopUI{tool == "kdialog", func(args ...string) (string, error) {
			cmd := exec.Command(path, args...)
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			b, err := cmd.Output()
			if err != nil {
				var status *exec.ExitError
				if errors.As(err, &status) && status.ExitCode() == 1 && stderr.Len() == 0 {
					return "", dismissed
				}
				return "", fmt.Errorf("%s %w %s", tool, err, strings.TrimSpace(stderr.String()))
			}
			return strings.TrimSuffix(string(b), "\n"), nil
		}}
	}
	return nil
}

func plain(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}

func (u *desktopUI) dialog(args ...string) (string, error) {
	return u.call(append([]string{"--title", windowTitle}, args...)...)
}

func (u *desktopUI) message(problem bool, text string) error {
	var err error
	if u.kde {
		kind := "--msgbox"
		if problem {
			kind = "--error"
		}
		_, err = u.dialog(kind, plain(text))
	} else {
		kind := "--info"
		if problem {
			kind = "--error"
		}
		_, err = u.dialog(kind, "--no-markup", "--width=520", "--text", text)
	}
	return err
}

func (u *desktopUI) pick(prompt string, labels []string) (int, error) {
	args := []string{"--menu", plain(prompt)}
	if !u.kde {
		args = []string{"--list", "--width=590", "--height=410", "--text", plain(prompt), "--column=ID", "--column=Escolha", "--hide-column=1", "--print-column=1", "--ok-label=Continuar", "--cancel-label=Sair"}
	}
	for i, label := range labels {
		args = append(args, strconv.Itoa(i+1), label)
	}
	choice, err := u.dialog(args...)
	if err != nil {
		return 0, err
	}
	n, err := strconv.Atoi(choice)
	if err != nil || n < 1 || n > len(labels) {
		return 0, errors.New("Seleção inválida na janela do instalador.")
	}
	return n - 1, nil
}

func (u *desktopUI) folder() (string, error) {
	dirs := discoverGames()
	sort.Strings(dirs)
	if len(dirs) > 0 {
		n, err := u.pick("Onde está o jogo?", append(dirs, "Escolher outra pasta…"))
		if err != nil {
			return "", err
		}
		if n < len(dirs) {
			return dirs[n], nil
		}
	}
	home, _ := os.UserHomeDir()
	if u.kde {
		return u.dialog("--getexistingdirectory", home)
	}
	return u.dialog("--file-selection", "--directory")
}

func (u *desktopUI) approve(text string) (bool, error) {
	var err error
	if u.kde {
		choice, problem := u.pick(text, []string{"Cancelar", "Confirmar"})
		if errors.Is(problem, dismissed) {
			return false, nil
		}
		return choice == 1 && problem == nil, problem
	} else {
		_, err = u.dialog("--question", "--default-cancel", "--no-markup", "--width=520", "--text", text, "--ok-label=Confirmar", "--cancel-label=Cancelar")
	}
	if errors.Is(err, dismissed) {
		return false, nil
	}
	return err == nil, err
}

func (u *desktopUI) perform(e *engine, action string) error {
	var log bytes.Buffer
	var confirmationError error
	code, err := operateWithApproval(e, action, &log, func() bool {
		lines := strings.Split(strings.TrimSpace(log.String()), "\n")
		ok, problem := u.approve(lines[len(lines)-1] + "\n\n" + e.root.Name() + "\n\nFeche o jogo antes de continuar. Aguarde a janela com o resultado.")
		confirmationError = problem
		if ok {
			u.busy("Aplicando a operação. Aguarde a confirmação antes de abrir o jogo.")
		}
		return ok
	})
	if confirmationError != nil {
		return confirmationError
	}
	if err != nil {
		return err
	}
	if code == 2 {
		return nil
	}
	if code != 0 {
		return fmt.Errorf("Operação interrompida (%d).", code)
	}
	lines := strings.Split(strings.TrimSpace(log.String()), "\n")
	return u.message(false, lines[len(lines)-1]+"\n\n"+e.root.Name())
}

func (u *desktopUI) start() error {
	actions := []string{"plan", "install", "verify", "restore", "recover"}
	labels := []string{"Simular instalação", "Instalar tradução", "Verificar arquivos", "Restaurar jogo original", "Recuperar instalação interrompida", "Trocar pasta do jogo", "Sair"}
	dir := ""
	for {
		if dir == "" {
			selected, err := u.folder()
			if errors.Is(err, dismissed) {
				return nil
			}
			if err != nil {
				return err
			}
			if selected == "" {
				return nil
			}
			dir = selected
		}
		n, err := u.pick("Beta "+version+"  ·  Sujeira Technologies\n"+dir+"\n\nEscolha uma operação e aguarde a janela de resultado.", labels)
		if errors.Is(err, dismissed) {
			return nil
		}
		if err != nil {
			return err
		}
		if n == 6 {
			return nil
		}
		if n == 5 {
			dir = ""
			continue
		}
		err = u.execute(dir, actions[n])
		if err != nil && !errors.Is(err, dismissed) {
			if show := u.message(true, err.Error()); show != nil {
				return errors.Join(err, show)
			}
		}
	}
}

func (u *desktopUI) execute(dir, action string) error {
	u.busy("Conferindo os arquivos. Aguarde a próxima janela.")
	p, err := loadPayload(packagedPayload(), manifestPin)
	if err != nil {
		return err
	}
	g, err := openGame(dir, exeSHA, p.Files)
	if err != nil {
		return err
	}
	defer g.root.Close()
	e, err := prepareEngine(g, p)
	if err != nil {
		return err
	}
	return u.perform(e, action)
}

func (u *desktopUI) busy(text string) {
	if u.kde {
		_, _ = u.dialog("--passivepopup", text, "6")
	} else if path, err := exec.LookPath("notify-send"); err == nil {
		_ = exec.Command(path, "-t", "6000", windowTitle, text).Run()
	}
}
