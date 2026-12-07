package main

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"
)

// Pasta sintética com a beta anterior (A: 2 recursos) e esta versão (B: os mesmos 2 com outras saídas + 1 recurso novo).
type upgradeCase struct {
	old, cur     *engine
	dir          string
	base, oa, ob [][]byte
	oldTree      fstest.MapFS
	oldPin       string
	steam        func(build, state, lang string)
}

func upgradeFixture(t *testing.T) *upgradeCase {
	t.Helper()
	dir := filepath.Join(ownedDir(t), "steamapps", "common", "Jogo")
	exe := []byte("executável sintético que não será executado")
	base := [][]byte{[]byte("arquivo com conteúdo original"), []byte("x"), []byte("recurso que só a nova versão altera")}
	oa := [][]byte{[]byte("traduzido na anterior"), []byte("texto da anterior")}
	ob := [][]byte{[]byte("traduzido na nova"), []byte("texto revisado na nova versão"), []byte("recurso novo")}
	pa, ta := pack(t, [2][]byte{base[0], oa[0]}, [2][]byte{base[1], oa[1]})
	pb, _ := pack(t, [2][]byte{base[0], ob[0]}, [2][]byte{base[1], ob[1]}, [2][]byte{base[2], ob[2]})
	must(t, os.MkdirAll(filepath.Join(dir, "data", "rc", "text"), 0755))
	must(t, os.WriteFile(filepath.Join(dir, exeName), exe, 0700))
	for i, row := range pb.Files {
		must(t, os.WriteFile(filepath.Join(dir, row.Path), base[i], 0640))
	}
	acf := filepath.Join(dir, "..", "..", "appmanifest_798460.acf")
	steam := func(build, state, lang string) {
		f := &example{dir: dir, acf: acf}
		f.steam(t, build, state, lang)
	}
	steam(buildID, "4", "english")
	stub := func(e *engine) {
		e.running = func() (bool, error) { return false, nil }
		e.space = func(string) (uint64, error) { return 8 << 30, nil }
	}
	ga, err := openGame(dir, digest(exe), pa.Files)
	must(t, err)
	t.Cleanup(func() { ga.root.Close() })
	old := newEngine(ga, pa)
	old.version = previousVersion
	stub(old)
	gb, err := openGame(dir, digest(exe), pb.Files)
	must(t, err)
	t.Cleanup(func() { gb.root.Close() })
	cur := newEngine(gb, pb)
	stub(cur)
	pin := digest(ta["manifest.json"].Data)
	// O executável novo traz só o manifesto da anterior.
	must(t, cur.attachPrevious(fstest.MapFS{"manifest.json": ta["manifest.json"]}, pin))
	return &upgradeCase{old: old, cur: cur, dir: dir, base: base, oa: oa, ob: ob, oldTree: ta, oldPin: pin, steam: steam}
}

func (u *upgradeCase) contents(t *testing.T, want ...[]byte) {
	t.Helper()
	for i, row := range u.cur.Files {
		b, err := os.ReadFile(filepath.Join(u.dir, row.Path))
		must(t, err)
		if !bytes.Equal(b, want[i]) {
			t.Fatalf("bytes divergentes em %s: %q", row.Path, b)
		}
	}
}

func (u *upgradeCase) run(t *testing.T, action string, yes bool) (int, string, error) {
	t.Helper()
	var out bytes.Buffer
	code, err := operateWithApproval(u.cur, action, &out, func() bool { return yes })
	return code, out.String(), err
}

func installOld(t *testing.T, u *upgradeCase) *journal {
	t.Helper()
	_, err := u.old.install()
	must(t, err)
	j, err := u.old.loadJournal()
	must(t, err)
	if j.Version != previousVersion {
		t.Fatal("registro da anterior sem a versão dela")
	}
	return j
}

func TestUpgradeFromPreviousBeta(t *testing.T) {
	u := upgradeFixture(t)
	prior := installOld(t, u)
	u.contents(t, u.oa[0], u.oa[1], u.base[2])
	if _, err := u.cur.verify(); err == nil || !strings.Contains(err.Error(), "outro pacote") {
		t.Fatal("o motor novo não pode adotar o registro da anterior:", err)
	}
	if _, err := u.cur.previous.install(); err == nil {
		t.Fatal("a anterior anexada não pode instalar")
	}
	code, out, err := u.run(t, "verify", false)
	must(t, err)
	if code != 0 || !strings.Contains(out, "Beta anterior "+previousVersion+" e backup íntegros: 2/2") {
		t.Fatal("verificação da anterior:", out)
	}
	code, out, err = u.run(t, "plan", false)
	must(t, err)
	if code != 0 || !strings.Contains(out, "Operação: atualizar da "+previousVersion) || !strings.Contains(out, "Nenhum arquivo gravado") {
		t.Fatal("simulação:", out)
	}
	code, _, err = u.run(t, "install", false)
	must(t, err)
	if code != 2 {
		t.Fatal("cancelamento:", code)
	}
	u.contents(t, u.oa[0], u.oa[1], u.base[2])
	code, out, err = u.run(t, "install", true)
	must(t, err)
	if code != 0 || !strings.Contains(out, "Atualização concluída") {
		t.Fatal("atualização:", out)
	}
	u.contents(t, u.ob...)
	applied, err := u.cur.verify()
	must(t, err)
	if !applied {
		t.Fatal("verificação pós-atualização")
	}
	// o backup da anterior fica arquivado, com os originais dela
	b, err := os.ReadFile(filepath.Join(u.dir, storeDir, "encerrada-"+prior.RunID, "originais", "0001"))
	must(t, err)
	if !bytes.Equal(b, u.base[1]) {
		t.Fatal("backup arquivado da anterior")
	}
	// repetir a instalação não sobrepõe nada; restaurar volta aos originais dos 3 recursos
	code, out, err = u.run(t, "install", true)
	must(t, err)
	if code != 0 || !strings.Contains(out, "já está instalada") {
		t.Fatal("repetição:", out)
	}
	code, _, err = u.run(t, "restore", true)
	must(t, err)
	if code != 0 {
		t.Fatal("restauração")
	}
	u.contents(t, u.base...)
}

func TestRestorePreviousBetaWithNewInstaller(t *testing.T) {
	u := upgradeFixture(t)
	installOld(t, u)
	code, out, err := u.run(t, "restore", true)
	must(t, err)
	if code != 0 || !strings.Contains(out, "backup da beta anterior") {
		t.Fatal("restauração da anterior:", out)
	}
	u.contents(t, u.base...)
	code, out, err = u.run(t, "verify", false)
	must(t, err)
	if code != 0 || !strings.Contains(out, "Base original íntegra") {
		t.Fatal("base após restaurar:", out)
	}
	// instalação limpa desta versão depois disso
	code, _, err = u.run(t, "install", true)
	must(t, err)
	if code != 0 {
		t.Fatal("instalação limpa")
	}
	u.contents(t, u.ob...)
}

func TestUpgradeRefusesDivergentInstallations(t *testing.T) {
	u := upgradeFixture(t)
	installOld(t, u)
	check := func(reason string) {
		t.Helper()
		code, _, err := u.run(t, "install", true)
		if code != 1 {
			t.Fatal("código", code)
		}
		refused(t, err, reason)
	}
	newFile := filepath.Join(u.dir, u.cur.Files[2].Path)
	must(t, os.WriteFile(newFile, []byte("mod de terceiros"), 0600))
	check("conflito")
	must(t, os.WriteFile(newFile, u.ob[2], 0600))
	check("já traduzido sem autorização")
	must(t, os.WriteFile(newFile, u.base[2], 0600))
	oldFile := filepath.Join(u.dir, u.cur.Files[0].Path)
	must(t, os.WriteFile(oldFile, []byte("outro mod"), 0600))
	check("conflito")
	must(t, os.WriteFile(oldFile, u.oa[0], 0600))
	backup := filepath.Join(u.dir, backupName(1))
	must(t, os.WriteFile(backup, []byte("backup alterado"), 0600))
	check("backup original inválido")
	must(t, os.WriteFile(backup, u.base[1], 0600))
	u.steam(buildID, "6", "english")
	check("Steam")
	u.steam(buildID, "4", "english")
	u.cur.running = func() (bool, error) { return true, nil }
	check("feche o jogo")
	u.cur.running = func() (bool, error) { return false, nil }
	u.cur.space = func(string) (uint64, error) { return 1, nil }
	check("espaço insuficiente")
	u.cur.space = func(string) (uint64, error) { return 8 << 30, nil }
	// nada foi gravado pelas recusas
	u.contents(t, u.oa[0], u.oa[1], u.base[2])
	code, _, err := u.run(t, "install", true)
	must(t, err)
	if code != 0 {
		t.Fatal("atualização após corrigir")
	}
	u.contents(t, u.ob...)
}

func TestUpgradeInterruptions(t *testing.T) {
	for _, point := range []string{"restore-replaced", "upgrade-restored", "install-replaced"} {
		t.Run(point, func(t *testing.T) {
			u := upgradeFixture(t)
			installOld(t, u)
			u.cur.checkpoint = func(p string, i int) error {
				if p == point && i == 0 {
					return errInterrupted
				}
				return nil
			}
			_, _, err := u.run(t, "install", true)
			if !errors.Is(err, errInterrupted) {
				t.Fatal("interrupção esperada:", err)
			}
			u.cur.checkpoint = nil
			switch point {
			case "restore-replaced":
				// registro da anterior pendente: o novo instalador recusa instalar e recupera pela anterior
				if j := u.cur.previousJournal(); j == nil || j.Phase != restoring {
					t.Fatal("registro pendente da anterior")
				}
				code, _, err := u.run(t, "install", true)
				if code != 1 {
					t.Fatal("instalação sobre operação pendente")
				}
				refused(t, err, "Recuperar interrupção")
				code, out, err := u.run(t, "recover", true)
				must(t, err)
				if code != 0 || !strings.Contains(out, "beta anterior") {
					t.Fatal("recuperação da anterior:", out)
				}
			case "upgrade-restored":
				// entre as etapas não há registro ativo: originais íntegros
			case "install-replaced":
				j, err := u.cur.loadJournal()
				must(t, err)
				if j == nil || j.Phase != applying || j.Version != version {
					t.Fatal("registro desta versão")
				}
				code, _, err := u.run(t, "recover", true)
				must(t, err)
				if code != 0 {
					t.Fatal("recuperação")
				}
			}
			u.contents(t, u.base...)
			code, _, err := u.run(t, "install", true)
			must(t, err)
			if code != 0 {
				t.Fatal("instalação após recuperar")
			}
			u.contents(t, u.ob...)
		})
	}
}

func TestPreviousManifestMustMatchOriginals(t *testing.T) {
	u := upgradeFixture(t)
	m := u.cur.previous.manifest
	m.Files = append([]resource(nil), m.Files...)
	m.Files[0].OriginalSha256 = digest([]byte("outro original"))
	tree := fstest.MapFS{}
	for k, v := range u.oldTree {
		tree[k] = v
	}
	if _, err := packManifest(tree, m); err != nil {
		t.Fatal(err)
	}
	refused(t, u.cur.attachPrevious(fstest.MapFS{"manifest.json": tree["manifest.json"]}, digest(tree["manifest.json"].Data)), "incompatível")
	refused(t, u.cur.attachPrevious(fstest.MapFS{"manifest.json": u.oldTree["manifest.json"]}, digest([]byte("x"))), "manifesto incorporado")
	// registro de uma versão desconhecida não é adotado por nenhum dos dois motores
	must(t, u.cur.attachPrevious(fstest.MapFS{"manifest.json": u.oldTree["manifest.json"]}, u.oldPin))
	u.old.version = "0.0.9"
	installOld := func() { _, err := u.old.install(); must(t, err) }
	installOld()
	if u.cur.previousJournal() != nil {
		t.Fatal("registro de versão desconhecida adotado")
	}
	_, _, err := u.run(t, "install", true)
	refused(t, err, "outro pacote")
	_, err = operate(u.cur, "restore", true, bufio.NewReader(strings.NewReader("")), io.Discard)
	refused(t, err, "outro pacote")
}
