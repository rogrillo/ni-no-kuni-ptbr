package main

import (
	"errors"
	"strings"
	"testing"
)

func TestDesktopChoices(t *testing.T) {
	for _, kde := range []bool{true, false} {
		f := fixture(t)
		answer := ""
		var failure error
		ui := desktopUI{kde, func(args ...string) (string, error) {
			if strings.Contains(strings.Join(args, " "), "--passivepopup") {
				return "", nil
			}
			return answer, failure
		}}
		for _, bad := range []string{"", "0", "-1", "9", "abc"} {
			answer = bad
			if _, err := ui.pick("teste", []string{"A", "B"}); err == nil {
				t.Fatal("invalid choice", bad)
			}
		}
		failure = dismissed
		must(t, ui.perform(f.engine, "install"))
		f.contents(t, f.base)
		failure = errors.New("dialog unavailable")
		if ui.perform(f.engine, "install") == nil {
			t.Fatal("dialog error ignored")
		}
		f.contents(t, f.base)
		failure = nil
		if kde {
			answer = "1"
			must(t, ui.perform(f.engine, "install"))
			f.contents(t, f.base)
		}
		answer = "2"
		must(t, ui.perform(f.engine, "plan"))
		must(t, ui.perform(f.engine, "install"))
		f.contents(t, f.out)
		must(t, ui.perform(f.engine, "verify"))
		must(t, ui.perform(f.engine, "restore"))
		f.contents(t, f.base)
		must(t, ui.perform(f.engine, "verify"))
	}
}
