package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

var kernel32 = syscall.NewLazyDLL("kernel32.dll")

func redirected(info os.FileInfo) bool {
	data, isWindows := info.Sys().(*syscall.Win32FileAttributeData)
	return info.Mode()&os.ModeSymlink != 0 || isWindows && data.FileAttributes&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0
}

func objectID(f *os.File) (string, uint64, uint64, error) {
	var info syscall.ByHandleFileInformation
	err := syscall.GetFileInformationByHandle(syscall.Handle(f.Fd()), &info)
	volume := uint64(info.VolumeSerialNumber)
	return fmt.Sprintf("%x:%08x%08x", volume, info.FileIndexHigh, info.FileIndexLow), volume, uint64(info.NumberOfLinks), err
}

func freeSpace(dir string) (uint64, error) {
	p, err := syscall.UTF16PtrFromString(dir)
	if err != nil {
		return 0, err
	}
	var free uint64
	ok, _, callErr := kernel32.NewProc("GetDiskFreeSpaceExW").Call(
		uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&free)), 0, 0)
	if ok == 0 {
		return 0, callErr
	}
	return free, nil
}

func tryLock(f *os.File) error {
	var over syscall.Overlapped
	ok, _, err := kernel32.NewProc("LockFileEx").Call(f.Fd(), 3, 0, 1, 0, uintptr(unsafe.Pointer(&over)))
	if ok == 0 {
		return err
	}
	return nil
}

// Root mantém a travessia e a troca relativas aos handles dos diretórios.
// O arquivo é sincronizado antes da troca e o estado é inferido pelos hashes.
func replace(root *os.Root, from, to string) error {
	return root.Rename(from, to)
}

func syncDir(_ *os.Root, _ string) error { return nil }

func gameRunning() (bool, error) {
	snapshot, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return false, err
	}
	defer syscall.CloseHandle(snapshot)
	var proc syscall.ProcessEntry32
	proc.Size = uint32(unsafe.Sizeof(proc))
	for err = syscall.Process32First(snapshot, &proc); err == nil; err = syscall.Process32Next(snapshot, &proc) {
		if strings.EqualFold(syscall.UTF16ToString(proc.ExeFile[:]), exeName) {
			return true, nil
		}
	}
	if errors.Is(err, syscall.ERROR_NO_MORE_FILES) {
		err = nil
	}
	return false, err
}

func steamRoots() []string {
	var roots []string
	for _, key := range []struct {
		hive          syscall.Handle
		subkey, value string
	}{
		{syscall.HKEY_CURRENT_USER, "Software\\Valve\\Steam", "SteamPath"},
		{syscall.HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\Valve\\Steam", "InstallPath"},
		{syscall.HKEY_LOCAL_MACHINE, "SOFTWARE\\Valve\\Steam", "InstallPath"},
	} {
		if value := registryString(key.hive, key.subkey, key.value); value != "" {
			roots = append(roots, value)
		}
	}
	return append(roots, filepath.Join(os.Getenv("ProgramFiles(x86)"), "Steam"), filepath.Join(os.Getenv("ProgramFiles"), "Steam"))
}

func registryString(hive syscall.Handle, subkey, value string) string {
	sub, _ := syscall.UTF16PtrFromString(subkey)
	name, _ := syscall.UTF16PtrFromString(value)
	var opened syscall.Handle
	if err := syscall.RegOpenKeyEx(hive, sub, 0, syscall.KEY_QUERY_VALUE, &opened); err != nil {
		return ""
	}
	defer syscall.RegCloseKey(opened)
	var kind uint32
	buf := make([]uint16, 32768)
	length := uint32(len(buf) * 2)
	if err := syscall.RegQueryValueEx(opened, name, nil, &kind, (*byte)(unsafe.Pointer(&buf[0])), &length); err != nil ||
		kind != syscall.REG_SZ || length%2 != 0 || length > uint32(len(buf)*2) {
		return ""
	}
	return syscall.UTF16ToString(buf[:length/2])
}
