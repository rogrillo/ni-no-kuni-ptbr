package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

func redirected(info os.FileInfo) bool { return info.Mode()&os.ModeSymlink != 0 }

func objectID(f *os.File) (string, uint64, uint64, error) {
	var info syscall.Stat_t
	err := syscall.Fstat(int(f.Fd()), &info)
	return fmt.Sprintf("%x:%x", info.Dev, info.Ino), uint64(info.Dev), uint64(info.Nlink), err
}

func freeSpace(dir string) (uint64, error) {
	var info syscall.Statfs_t
	err := syscall.Statfs(dir, &info)
	return info.Bavail * uint64(info.Bsize), err
}

func tryLock(f *os.File) error {
	return syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
}

func syncDir(root *os.Root, dir string) error {
	f, err := root.Open(dir)
	if err != nil {
		return err
	}
	defer f.Close()
	return f.Sync()
}

func replace(root *os.Root, from, to string) error {
	if err := root.Rename(from, to); err != nil {
		return err
	}
	return errors.Join(syncDir(root, filepath.Dir(from)), syncDir(root, filepath.Dir(to)))
}

func gameRunning() (bool, error) {
	procs, err := os.ReadDir("/proc")
	if err != nil {
		return false, err
	}
	prefix := strings.ToLower(exeName[:15])
	for _, proc := range procs {
		if _, err := strconv.Atoi(proc.Name()); err != nil {
			continue
		}
		dir := filepath.Join("/proc", proc.Name())
		comm, _ := os.ReadFile(filepath.Join(dir, "comm"))
		if name := strings.ToLower(strings.TrimSpace(string(comm))); name == prefix || name == strings.ToLower(exeName) {
			return true, nil
		}
		args, _ := os.ReadFile(filepath.Join(dir, "cmdline"))
		for _, arg := range strings.Split(string(args), "\x00") {
			name := filepath.Base(strings.ReplaceAll(arg, "\\", "/"))
			if strings.EqualFold(name, exeName) {
				return true, nil
			}
		}
	}
	return false, nil
}

func steamRoots() []string {
	home, _ := os.UserHomeDir()
	roots := []string{
		filepath.Join(home, ".steam", "steam"),
		filepath.Join(home, ".local", "share", "Steam"),
		filepath.Join(home, ".var", "app", "com.valvesoftware.Steam", ".local", "share", "Steam"),
		filepath.Join(home, ".var", "app", "com.valvesoftware.Steam", "data", "Steam"),
	}
	if xdg := os.Getenv("XDG_DATA_HOME"); filepath.IsAbs(xdg) {
		roots = append(roots, filepath.Join(xdg, "Steam"))
	}
	for _, mount := range []string{"/run/media", "/media", filepath.Join("/run/media", os.Getenv("USER")), filepath.Join("/media", os.Getenv("USER"))} {
		volumes, _ := os.ReadDir(mount)
		for _, v := range volumes {
			if v.IsDir() {
				dir := filepath.Join(mount, v.Name())
				roots = append(roots, dir, filepath.Join(dir, "SteamLibrary"))
			}
		}
	}
	return roots
}
