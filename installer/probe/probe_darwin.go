//go:build darwin

package probe

import (
	"os/exec"
	"runtime"
	"strconv"
	"strings"

	"nirman/installer/hardware"
)

func sysctl(key string) string {
	out, err := exec.Command("sysctl", "-n", key).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func probeOS() (hardware.Hardware, error) {
	ram, _ := strconv.ParseUint(sysctl("hw.memsize"), 10, 64)
	cores, _ := strconv.Atoi(sysctl("hw.physicalcpu"))
	threads, _ := strconv.Atoi(sysctl("hw.logicalcpu"))
	model := sysctl("hw.model")
	df, _ := exec.Command("df", "-Pk", "/").Output()
	info, _ := exec.Command("diskutil", "info", "/").Output()
	disk := "unknown"
	for _, line := range strings.Split(string(info), "\n") {
		if line = strings.TrimSpace(line); strings.HasPrefix(line, "Solid State:") {
			disk = "hdd"
			if strings.HasSuffix(line, "Yes") {
				disk = "ssd"
			}
		}
	}
	pmset, _ := exec.Command("pmset", "-g", "batt").Output()
	_, dockerErr := exec.Command("docker", "--version").Output()
	return hardware.Hardware{
		OS:            runtime.GOOS,
		Arch:          runtime.GOARCH,
		Model:         model,
		CPUModel:      sysctl("machdep.cpu.brand_string"),
		CPUCores:      cores,
		CPUThreads:    threads,
		RAMBytes:      ram,
		VirtEnabled:   sysctl("kern.hv_support") == "1",
		Laptop:        IsLaptopFromPmset(string(pmset)),
		FreeDiskBytes: ParseDFAvailable(string(df)),
		DiskType:      disk,
		DockerPresent: dockerErr == nil,
	}, nil
}
