package main

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"testing/fstest"
)

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func refused(t *testing.T, err error, reason string) {
	t.Helper()
	if err == nil || !strings.Contains(err.Error(), reason) {
		t.Fatalf("esperava recusa contendo %q, recebi %v", reason, err)
	}
}

func pack(t *testing.T, pairs ...[2][]byte) (*payload, fstest.MapFS) {
	t.Helper()
	m := manifest{Format: format, AppID: appID, BuildID: buildID, Language: "english", Locale: "pt-BR"}
	tree := fstest.MapFS{}
	for i, pair := range pairs {
		base, out := pair[0], pair[1]
		mask := make([]byte, len(out))
		for j, b := range out {
			mask[j] = b ^ base[j%len(base)]
		}
		gz := gzipBytes(t, mask)
		row := resource{Path: fmt.Sprintf("data/rc/text/test-%d.bin", i), OriginalSha256: digest(base),
			ModifiedSha256: digest(out), Patch: fmt.Sprintf("delta/%04d.gz", i), PatchSha256: digest(gz),
			OriginalBytes: int64(len(base)), ModifiedBytes: int64(len(out)), PatchBytes: int64(len(gz))}
		m.Files = append(m.Files, row)
		tree[row.Patch] = &fstest.MapFile{Data: gz}
	}
	p, err := packManifest(tree, m)
	must(t, err)
	return p, tree
}

func packManifest(tree fstest.MapFS, m manifest) (*payload, error) {
	data, err := json.Marshal(m)
	if err != nil {
		return nil, err
	}
	tree["manifest.json"] = &fstest.MapFile{Data: data}
	return loadPayload(tree, digest(data))
}

func gzipBytes(t *testing.T, mask []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	w := gzip.NewWriter(&buf)
	_, err := w.Write(mask)
	must(t, err)
	must(t, w.Close())
	return buf.Bytes()
}

func TestDeltaWindowsAndFailures(t *testing.T) {
	base := bytes.Repeat([]byte{56, 135, 23, 75, 95, 18, 60}, 1429)
	for _, n := range []int{0, 3, 21577, 545575} {
		out := bytes.Repeat([]byte{42}, n)
		p, tree := pack(t, [2][]byte{base, out})
		row := p.Files[0]
		gz := tree[row.Patch].Data
		var dst bytes.Buffer
		must(t, applyDelta(&dst, bytes.NewReader(base), bytes.NewReader(gz), row))
		if !bytes.Equal(dst.Bytes(), out) {
			t.Fatalf("divergência em %d bytes", n)
		}
		for _, bad := range [][]byte{gz[:len(gz)-1], append(bytes.Clone(gz), gz...), gzipBytes(t, make([]byte, n+1))} {
			if err := applyDelta(io.Discard, bytes.NewReader(base), bytes.NewReader(bad), row); err == nil {
				t.Fatalf("gzip indevido em %d bytes", n)
			}
		}
		row.OriginalBytes = 0
		refused(t, applyDelta(io.Discard, bytes.NewReader(base), bytes.NewReader(gz), row), "base vazia")
	}
}

func TestPinnedManifestAndUnsafePaths(t *testing.T) {
	p, tree := pack(t, [2][]byte{[]byte("en"), []byte("pt")}, [2][]byte{[]byte("cat"), []byte("gato")})
	_, err := loadPayload(tree, digest([]byte("wrong pin")))
	refused(t, err, "manifesto incorporado")
	for _, name := range []string{
		"/data/rc/text/test.bin", "C:/data/rc/text/test.bin", "../data/rc/text/test.bin",
		"data/rc/text/../test.bin", "data/rc/text/test.bin:stream", "data/rc/text/COM1.bin",
		"data\\rc\\text\\test.bin", "data/saves/save.bin", "data/rc/text/TEST-0.BIN", "data/rc/text/TEST-0.bin",
	} {
		m := p.manifest
		m.Files = append([]resource(nil), m.Files...)
		m.Files[1].Path = name
		_, err := packManifest(tree, m)
		refused(t, err, "entrada inválida")
	}
	p.Files[1].Patch = p.Files[0].Patch
	_, err = packManifest(tree, p.manifest)
	refused(t, err, "entrada inválida")
	tree[p.Files[0].Patch].Data[0] ^= 1
	refused(t, p.checkPatches(), "diferença incorporada inválida")
}

func ownedDir(t *testing.T) string {
	t.Helper()
	base, err := filepath.EvalSymlinks(os.TempDir())
	must(t, err)
	dir, err := os.MkdirTemp(base, "nnk-beta-test-")
	must(t, err)
	token := newRun()
	marker := filepath.Join(dir, "proprietario")
	must(t, os.WriteFile(marker, []byte(token), 0600))
	t.Logf("fixture %s, propriedade %s", dir, token)
	t.Cleanup(func() {
		if t.Failed() || os.Getenv("NNK_KEEP_TESTS") == "1" {
			t.Log("fixture preservado:", dir)
			return
		}
		actual, err := filepath.EvalSymlinks(dir)
		if err != nil || filepath.Clean(dir) != filepath.Clean(actual) || filepath.Dir(actual) != base {
			t.Error("caminho temporário mudou, preservado:", dir)
			return
		}
		data, err := os.ReadFile(marker)
		if err != nil || string(data) != token {
			t.Error("propriedade temporária mudou, preservado:", dir)
			return
		}
		must(t, os.RemoveAll(actual))
	})
	return dir
}

type example struct {
	*engine
	tree      fstest.MapFS
	dir, acf  string
	base, out [][]byte
}

func fixture(t *testing.T) *example {
	t.Helper()
	dir := filepath.Join(ownedDir(t), "steamapps", "common", "Jogo com acentuação")
	exe := []byte("executável sintético que não será executado")
	base := [][]byte{[]byte("arquivo com conteúdo original"), []byte("x")}
	out := [][]byte{[]byte("traduzido"), []byte("texto muito maior")}
	p, tree := pack(t, [2][]byte{base[0], out[0]}, [2][]byte{base[1], out[1]})
	must(t, os.MkdirAll(filepath.Join(dir, "data", "rc", "text"), 0755))
	must(t, os.WriteFile(filepath.Join(dir, exeName), exe, 0700))
	for i, row := range p.Files {
		must(t, os.WriteFile(filepath.Join(dir, row.Path), base[i], 0640))
	}
	f := &example{tree: tree, dir: dir, base: base, out: out, acf: filepath.Join(dir, "..", "..", "appmanifest_798460.acf")}
	f.steam(t, buildID, "4", "english")
	g, err := openGame(dir, digest(exe), p.Files)
	must(t, err)
	t.Cleanup(func() { g.root.Close() })
	f.engine = newEngine(g, p)
	f.running = func() (bool, error) { return false, nil }
	f.space = func(string) (uint64, error) { return 8 << 30, nil }
	return f
}

func (f *example) steam(t *testing.T, build, state, lang string) {
	t.Helper()
	s := fmt.Sprintf("\"AppState\" { \"appid\" \"%s\" \"installdir\" \"%s\" \"buildid\" \"%s\" \"StateFlags\" \"%s\" \"MountedConfig\" { \"language\" \"%s\" } }",
		appID, filepath.Base(f.dir), build, state, lang)
	must(t, os.WriteFile(f.acf, []byte(s), 0600))
}

func (f *example) contents(t *testing.T, want [][]byte) {
	t.Helper()
	for i, row := range f.Files {
		b, err := os.ReadFile(filepath.Join(f.dir, row.Path))
		must(t, err)
		if !bytes.Equal(b, want[i]) {
			t.Fatalf("bytes divergentes: %s", row.Path)
		}
	}
}

func (f *example) installOK(t *testing.T) {
	t.Helper()
	repeated, err := f.install()
	must(t, err)
	if repeated {
		t.Fatal("instalação nova marcada como repetição")
	}
}

func TestPlanCancelAndRefusals(t *testing.T) {
	f := fixture(t)
	check := func(want string) { _, err := f.planInstall(); refused(t, err, want) }
	f.running = func() (bool, error) { return true, nil }
	check("feche o jogo")
	f.running = func() (bool, error) { return false, nil }
	f.steam(t, "1", "4", "english")
	check("build")
	f.steam(t, buildID, "6", "english")
	check("estado")
	f.steam(t, buildID, "4", "french")
	check("idioma")
	f.steam(t, buildID, "4", "english")
	f.space = func(string) (uint64, error) { return 0, nil }
	check("espaço insuficiente")
	f.space = func(string) (uint64, error) { return 8 << 30, nil }
	target := filepath.Join(f.dir, f.Files[0].Path)
	must(t, os.WriteFile(target, []byte("mod"), 0600))
	check("conflito")
	must(t, os.WriteFile(target, f.out[0], 0600))
	check("pilha de desenvolvimento")
	refused(t, f.restoreReady(nil, false), "nenhum registro ativo")
	must(t, os.WriteFile(target, f.base[0], 0600))
	for _, action := range []string{"plan", "install"} {
		code, err := operate(f.engine, action, false, bufio.NewReader(strings.NewReader("N\n")), io.Discard)
		must(t, err)
		if action == "plan" && code != 0 || action == "install" && code != 2 {
			t.Fatal("código inesperado", code)
		}
		_, err = os.Stat(filepath.Join(f.dir, storeDir))
		if !errors.Is(err, fs.ErrNotExist) {
			t.Fatal("simulação ou cancelamento escreveu")
		}
		f.contents(t, f.base)
	}
}

func TestInstallVerifyRepeatRestore(t *testing.T) {
	f := fixture(t)
	f.installOK(t)
	f.contents(t, f.out)
	applied, err := f.verify()
	must(t, err)
	if !applied {
		t.Fatal("verificação não encontrou a beta")
	}
	before, err := f.loadJournal()
	must(t, err)
	repeated, err := f.install()
	must(t, err)
	if !repeated {
		t.Fatal("instalação repetida")
	}
	after, err := f.loadJournal()
	must(t, err)
	if before.RunID != after.RunID {
		t.Fatal("backup sobreposto")
	}
	f.steam(t, "mais-nova", "4", "german")
	must(t, f.restore(false))
	f.contents(t, f.base)
	applied, err = f.verify()
	must(t, err)
	if applied {
		t.Fatal("permaneceu com o registro ativo")
	}
	_, err = os.Stat(filepath.Join(f.dir, storeDir, "encerrada-"+before.RunID, "originais", "0000"))
	must(t, err)
}

func TestLockAndBackupTampering(t *testing.T) {
	f := fixture(t)
	lock, err := f.acquire(true)
	must(t, err)
	_, err = f.install()
	refused(t, err, "outra operação")
	must(t, lock.Close())
	f.installOK(t)
	backup := filepath.Join(f.dir, backupName(0))
	must(t, os.WriteFile(backup, []byte("backup alterado"), 0600))
	refused(t, f.restore(false), "backup original inválido")
	f.contents(t, f.out)
	must(t, os.WriteFile(backup, f.base[0], 0600))
	target := filepath.Join(f.dir, f.Files[1].Path)
	must(t, os.WriteFile(target, []byte("novo mod"), 0600))
	refused(t, f.restore(false), "conflito")
	got, err := os.ReadFile(target)
	must(t, err)
	if string(got) != "novo mod" {
		t.Fatal("bytes de terceiros sobrescritos")
	}
}

func TestInterruptionsAndCompensation(t *testing.T) {
	for _, op := range []string{"install-replaced", "restore-replaced", "ordinary-error"} {
		t.Run(op, func(t *testing.T) {
			f := fixture(t)
			if op == "restore-replaced" {
				f.installOK(t)
			}
			f.checkpoint = func(p string, i int) error {
				if i == 0 && p == op {
					return errInterrupted
				}
				if i == 0 && p == "install-replaced" && op == "ordinary-error" {
					return errors.New("falha simulada")
				}
				return nil
			}
			var err error
			if op == "restore-replaced" {
				err = f.restore(false)
			} else {
				_, err = f.install()
			}
			if op == "ordinary-error" {
				refused(t, err, "compensada")
			} else {
				if !errors.Is(err, errInterrupted) {
					t.Fatal("interrupção esperada:", err)
				}
				j, err := f.loadJournal()
				must(t, err)
				if j == nil || (j.Phase != applying && j.Phase != restoring) {
					t.Fatal("registro não recuperável")
				}
				f.checkpoint = nil
				must(t, f.restore(true))
			}
			f.contents(t, f.base)
			applied, err := f.verify()
			must(t, err)
			if applied {
				t.Fatal("registro ativo sobrescreveu restauração")
			}
		})
	}
}

func TestRefuseLinkedAndPartialGame(t *testing.T) {
	f := fixture(t)
	target := filepath.Join(f.dir, f.Files[0].Path)
	alias := target + ".hard"
	must(t, os.Link(target, alias))
	_, err := f.planInstall()
	refused(t, err, "múltiplos vínculos")
	must(t, os.Remove(alias))
	data := filepath.Join(f.dir, "data")
	actual := filepath.Join(f.dir, "data-preserve")
	must(t, os.Rename(data, actual))
	if runtime.GOOS == "windows" {
		cmd := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
			"New-Item -ErrorAction Stop -ItemType Junction -Path $env:NNK_TEST_LINK -Target $env:NNK_TEST_TARGET | Out-Null")
		cmd.Env = append(os.Environ(), "NNK_TEST_LINK="+data, "NNK_TEST_TARGET="+actual)
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("criar junção de teste: %v %s", err, output)
		}
	} else {
		must(t, os.Symlink(actual, data))
	}
	_, err = f.planInstall()
	refused(t, err, "redirecionamento")
	must(t, os.Remove(data))
	_, err = f.planInstall()
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatal("cópia parcial aceita:", err)
	}
	must(t, os.Rename(actual, data))
	f.contents(t, f.base)
}

func TestSteamKeyValues(t *testing.T) {
	v, err := parseVDF("\"LibraryFolders\" { \"1\" { \"path\" \"X:\\\\Steam Library\" } }")
	must(t, err)
	if v.child("libraryfolders").child("1").str("path") != "X:\\Steam Library" {
		t.Fatal("caminho Steam alterado")
	}
	for _, s := range []string{"\"a\" {", "\"a\" \"b\" \"A\" \"c\"", "#include \"b\"", "}"} {
		if _, err := parseVDF(s); err == nil {
			t.Fatalf("VDF indevido aceito: %s", s)
		}
	}
}
