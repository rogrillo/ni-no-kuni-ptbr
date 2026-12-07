package main

import (
	"errors"
	"strings"
	"testing"
)

func TestWindowWithoutWrites(t *testing.T) {
	for _, kde := range []bool{true, false} {
		t.Run(map[bool]string{true: "KDialog", false: "Zenity"}[kde], func(t *testing.T) {
			f := fixture(t)
			var response string
			var failure error
			ui := desktopUI{kde, func(args ...string) (string, error) {
				if strings.Contains(strings.Join(args, " "), "--passivepopup") {
					return "", nil
				}
				return response, failure
			}}
			response = "3"
			selected, err := ui.pick("Escolha", []string{"Simular", "Instalar", "Verificar"})
			must(t, err)
			if selected != 2 {
				t.Fatal("opção incorreta")
			}
			for _, bad := range []string{"", "0", "-1", "99", "abc"} {
				response = bad
				if _, err := ui.pick("Escolha", []string{"A", "B"}); err == nil {
					t.Fatal("opção inválida aceita", bad)
				}
			}
			failure = dismissed
			must(t, ui.perform(f.engine, "install"))
			f.contents(t, f.base)
			failure = errors.New("janela indisponível")
			if ui.perform(f.engine, "install") == nil {
				t.Fatal("erro ignorado")
			}
			f.contents(t, f.base)
			failure = nil
			if kde {
				response = "1"
				must(t, ui.perform(f.engine, "install"))
				f.contents(t, f.base)
			}
			response = "2"
			ok, err := ui.approve("Confirmar?")
			must(t, err)
			if !ok {
				t.Fatal("confirmação perdida")
			}
			must(t, ui.perform(f.engine, "plan"))
			must(t, ui.perform(f.engine, "verify"))
			f.contents(t, f.base)
		})
	}
}
