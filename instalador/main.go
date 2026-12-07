package main

import (
	"bufio"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"runtime"
	"sort"
	"strconv"
	"strings"
)

func ask(in *bufio.Reader, out io.Writer, prompt string) string {
	fmt.Fprint(out, prompt)
	line, _ := in.ReadString('\n')
	return strings.TrimSpace(line)
}

func chooseGame(in *bufio.Reader, out io.Writer) (string, error) {
	games := discoverGames()
	sort.Strings(games)
	if len(games) == 1 {
		fmt.Fprintln(out, "Instalação detectada:", games[0])
		name := ask(in, out, "Enter para usar esta pasta ou digite outra: ")
		if name == "" {
			return games[0], nil
		}
		return strings.Trim(name, "\""), nil
	}
	for i, game := range games {
		fmt.Fprintf(out, "%d. %s\n", i+1, game)
	}
	name := ask(in, out, "Digite o número da instalação ou o caminho completo da pasta do jogo: ")
	if n, err := strconv.Atoi(name); err == nil && n > 0 && n <= len(games) {
		return games[n-1], nil
	}
	if name == "" {
		return "", errors.New("nenhuma pasta selecionada")
	}
	return strings.Trim(name, "\""), nil
}

func menu(in *bufio.Reader, out io.Writer) (string, error) {
	fmt.Fprintln(out, "1. Simular instalação")
	fmt.Fprintln(out, "2. Instalar")
	fmt.Fprintln(out, "3. Verificar")
	fmt.Fprintln(out, "4. Restaurar original")
	fmt.Fprintln(out, "5. Recuperar interrupção")
	fmt.Fprintln(out, "0. Sair")
	op := ask(in, out, "Opção: ")
	if op == "" || op == "0" {
		return "", nil
	}
	switch op {
	case "1":
		return "plan", nil
	case "2":
		return "install", nil
	case "3":
		return "verify", nil
	case "4":
		return "restore", nil
	case "5":
		return "recover", nil
	default:
		return "", errors.New("opção inválida")
	}
}

func confirm(in *bufio.Reader, out io.Writer, yes bool) bool {
	return yes || strings.EqualFold(ask(in, out, "Confirma a operação? [S/N] "), "s")
}

func (e *engine) observe(body func() error) error {
	lock, err := e.acquire(false)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if lock != nil {
		defer lock.Close()
	}
	return body()
}

func operate(e *engine, action string, yes bool, in *bufio.Reader, out io.Writer) (int, error) {
	return operateWithApproval(e, action, out, func() bool { return confirm(in, out, yes) })
}

func operateWithApproval(e *engine, action string, out io.Writer, approve func() bool) (int, error) {
	fmt.Fprintf(out, "Jogo: Ni no Kuni: Wrath of the White Witch Remastered (Steam %s)\nPasta: %s\n", appID, e.root.Name())
	fmt.Fprintf(out, "Versão da tradução: %s | Build de instalação: %s | %d recursos\n", version, buildID, len(e.Files))
	fmt.Fprintf(out, "Backup: %s/%s\n", e.root.Name(), backupDir)
	e.progress = func(label string, i, total int) {
		if i == 1 || i == total || i%50 == 0 {
			fmt.Fprintf(out, "%s: %d/%d\n", label, i, total)
		}
	}
	e.syncPrevious()
	var prior *journal
	_ = e.observe(func() error { prior = e.previousJournal(); return nil })
	if prior != nil {
		return e.operatePrevious(prior, action, out, approve)
	}
	switch action {
	case "verify":
		err := e.observe(func() error {
			applied, err := e.verify()
			if err == nil {
				if applied {
					fmt.Fprintf(out, "Beta e backup íntegros: %d/%d.\n", len(e.Files), len(e.Files))
				} else {
					fmt.Fprintf(out, "Base original íntegra nos recursos do manifesto: %d/%d.\n", len(e.Files), len(e.Files))
				}
			}
			return err
		})
		return 0, err
	case "install", "plan":
		var applied bool
		err := e.observe(func() error {
			var err error
			applied, err = e.planInstall()
			return err
		})
		if err != nil {
			return 1, err
		}
		if applied {
			fmt.Fprintln(out, "Esta beta já está instalada e íntegra. Nenhuma alteração necessária.")
			return 0, nil
		}
		fmt.Fprintf(out, "Operação: instalar a beta e guardar os originais. Espaço necessário no volume do jogo: %.2f GiB.\n",
			float64(e.installSpace())/(1<<30))
		if action == "plan" {
			fmt.Fprintln(out, "Simulação aprovada. Nenhum arquivo gravado.")
			return 0, nil
		}
		if !approve() {
			fmt.Fprintln(out, "Cancelado. Nenhum arquivo gravado.")
			return 2, nil
		}
		already, err := e.install()
		if err != nil {
			return 1, err
		}
		if already {
			fmt.Fprintln(out, "Esta beta já está instalada e íntegra.")
		} else {
			fmt.Fprintf(out, "Instalação concluída. SHA-256 verificado em %d/%d recursos.\n", len(e.Files), len(e.Files))
		}
		return 0, nil
	case "restore", "recover":
		recover := action == "recover"
		var j *journal
		err := e.observe(func() error {
			var err error
			j, err = e.loadJournal()
			if err != nil {
				return err
			}
			if recover && j == nil {
				_, err := e.verify()
				return err
			}
			return e.restoreReady(j, recover)
		})
		if err != nil {
			return 1, err
		}
		if j == nil {
			fmt.Fprintln(out, "Nenhuma interrupção pendente. Originais conferidos.")
			return 0, nil
		}
		if recover {
			fmt.Fprintln(out, "Operação: recuperar interrupção e confirmar a base original.")
		} else {
			fmt.Fprintln(out, "Operação: restaurar original a partir do backup desta beta.")
		}
		if j.Phase != preparing && j.Phase != restored {
			fmt.Fprintf(out, "Espaço necessário para o estágio: %.2f GiB.\n", float64(e.restoreSpace())/(1<<30))
		}
		if !approve() {
			fmt.Fprintln(out, "Cancelado. Nenhum arquivo gravado.")
			return 2, nil
		}
		if err := e.restore(recover); err != nil {
			return 1, err
		}
		fmt.Fprintf(out, "Original confirmado em %d/%d recursos. Histórico preservado em %s.\n", len(e.Files), len(e.Files), storeDir)
		return 0, nil
	default:
		return 1, errors.New("use plan, install, verify, restore ou recover")
	}
}

func run(args []string, in *bufio.Reader, out io.Writer) (int, error) {
	flags := flag.NewFlagSet("instalador", flag.ContinueOnError)
	flags.SetOutput(out)
	dir := flags.String("game", "", "caminho da pasta física do jogo em steamapps/common")
	action := flags.String("action", "", "plan, install, verify, restore ou recover")
	yes := flags.Bool("yes", false, "confirma a escrita da operação explicitamente selecionada")
	info := flags.Bool("version", false, "mostra a versão e o manifesto")
	flags.Bool("pause", false, "espera Enter antes de fechar")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0, nil
		}
		return 1, err
	}
	if flags.NArg() != 0 || *yes && (*dir == "" || *action == "") {
		return 1, errors.New("para --yes, informe --game e --action explicitamente")
	}
	if *info {
		fmt.Fprintf(out, "Ni no Kuni PT-BR %s — manifesto %s\n", version, manifestPin)
		if packagedPrevious() != nil {
			fmt.Fprintf(out, "Atualiza a partir da %s — manifesto %s\n", previousVersion, previousPin)
		}
		return 0, nil
	}
	fmt.Fprintln(out, "Ni no Kuni PT-BR | Sujeira Technologies | Tradução de fãs")
	selected := *action
	if selected == "" {
		var err error
		selected, err = menu(in, out)
		if selected == "" || err != nil {
			return 0, err
		}
	}
	switch selected {
	case "plan", "install", "verify", "restore", "recover":
	default:
		return 1, errors.New("use plan, install, verify, restore ou recover")
	}
	p, err := loadPayload(packagedPayload(), manifestPin)
	if err != nil {
		return 1, err
	}
	name := *dir
	if name == "" {
		name, err = chooseGame(in, out)
		if err != nil {
			return 1, err
		}
	}
	g, err := openGame(name, exeSHA, p.Files)
	if err != nil {
		return 1, err
	}
	defer g.root.Close()
	e, err := prepareEngine(g, p)
	if err != nil {
		return 1, err
	}
	return operate(e, selected, *yes, in, out)
}

func main() {
	if runtime.GOOS == "linux" {
		if len(os.Args) == 2 && os.Args[1] == "--terminal" {
			os.Args = os.Args[:1]
		} else if len(os.Args) == 1 {
			if ui := findDesktop(); ui != nil {
				if err := ui.start(); err != nil {
					fmt.Fprintln(os.Stderr, err)
					ui.message(true, err.Error())
					os.Exit(1)
				}
				return
			}
		}
	}
	in := bufio.NewReader(os.Stdin)
	code, err := run(os.Args[1:], in, os.Stdout)
	if err != nil {
		fmt.Fprintln(os.Stderr, "Erro:", err)
		code = 1
	}
	pause := runtime.GOOS == "windows" && len(os.Args) == 1
	for _, arg := range os.Args[1:] {
		pause = pause || arg == "--pause" || arg == "-pause"
	}
	if pause {
		ask(in, os.Stdout, "Pressione Enter para fechar. ")
	}
	os.Exit(code)
}
