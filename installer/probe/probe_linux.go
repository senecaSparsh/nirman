//go:build linux

package probe

import (
	"os"
	"os/exec"
	"path/filepath"
	"runtime"

	"nirman/installer/hardware"
)

func probeOS() (hardware.Hardware, error) {
	meminfo, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return hardware.Hardware{}, err
	}
	cpuinfo, err := os.ReadFile("/proc/cpuinfo")
	if err != nil {
		return hardware.Hardware{}, err
	}
	cores, threads, model, virt := ParseCPU(string(cpuinfo))
	chassis, _ := os.ReadFile("/sys/class/dmi/id/chassis_type")
	batteries, _ := filepath.Glob("/sys/class/power_supply/BAT*")
	lsblk, _ := exec.Command("lsblk", "-J", "-b", "-o", "NAME,TYPE,SIZE,ROTA,MOUNTPOINT").Output()
	devs, _ := ParseLsblk(lsblk)
	df, _ := exec.Command("df", "-Pk", "/").Output()
	_, dockerErr := exec.Command("docker", "--version").Output()
	return hardware.Hardware{
		OS:            runtime.GOOS,
		Arch:          runtime.GOARCH,
		CPUModel:      model,
		CPUCores:      cores,
		CPUThreads:    threads,
		RAMBytes:      ParseMemTotal(string(meminfo)),
		VirtEnabled:   virt,
		Laptop:        IsLaptop(string(chassis), len(batteries) > 0),
		FreeDiskBytes: ParseDFAvailable(string(df)),
		DiskType:      RootDiskType(devs),
		DockerPresent: dockerErr == nil,
	}, nil
}
