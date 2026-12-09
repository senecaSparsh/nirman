package probe

import (
	"bufio"
	"encoding/json"
	"strconv"
	"strings"
)

// ParseMemTotal returns MemTotal from /proc/meminfo content in bytes.
func ParseMemTotal(meminfo string) uint64 {
	sc := bufio.NewScanner(strings.NewReader(meminfo))
	for sc.Scan() {
		if f := strings.Fields(sc.Text()); len(f) >= 2 && f[0] == "MemTotal:" {
			kb, _ := strconv.ParseUint(f[1], 10, 64)
			return kb * 1024
		}
	}
	return 0
}

// ParseCPU reads cores, threads, model name and hardware virtualization from /proc/cpuinfo content.
func ParseCPU(cpuinfo string) (cores, threads int, model string, virt bool) {
	seen := map[string]bool{}
	var physical string
	sc := bufio.NewScanner(strings.NewReader(cpuinfo))
	for sc.Scan() {
		key, val, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		key, val = strings.TrimSpace(key), strings.TrimSpace(val)
		switch key {
		case "processor":
			threads++
		case "physical id":
			physical = val
		case "core id":
			seen[physical+"/"+val] = true
		case "model name", "Model", "Hardware":
			if model == "" {
				model = val
			}
		case "flags":
			for _, f := range strings.Fields(val) {
				if f == "vmx" || f == "svm" {
					virt = true
				}
			}
		}
	}
	cores = len(seen)
	if cores == 0 {
		cores = threads
	}
	return cores, threads, model, virt
}

// ParseDFAvailable returns the available bytes from `df -Pk` output.
func ParseDFAvailable(out string) uint64 {
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) < 2 {
		return 0
	}
	f := strings.Fields(lines[len(lines)-1])
	if len(f) < 4 {
		return 0
	}
	kb, _ := strconv.ParseUint(f[3], 10, 64)
	return kb * 1024
}

// IsLaptopFromPmset reports whether `pmset -g batt` lists an internal battery.
func IsLaptopFromPmset(out string) bool {
	return strings.Contains(out, "InternalBattery")
}

// IsLaptop reports a portable DMI chassis type (8, 9, 10, 14, 31, 32) or an internal battery.
func IsLaptop(chassisType string, hasBattery bool) bool {
	switch strings.TrimSpace(chassisType) {
	case "8", "9", "10", "14", "31", "32":
		return true
	}
	return hasBattery
}

// BlockDevice is one entry of `lsblk -J -b`.
type BlockDevice struct {
	Name       string
	Type       string
	SizeBytes  uint64
	Rotational *bool
	Mount      string
	Children   []BlockDevice
}

type rawBlockDevice struct {
	Name       string           `json:"name"`
	Type       string           `json:"type"`
	Size       json.RawMessage  `json:"size"`
	Rota       json.RawMessage  `json:"rota"`
	Mountpoint string           `json:"mountpoint"`
	Children   []rawBlockDevice `json:"children"`
}

// ParseLsblk reads `lsblk -J -b` output. Different lsblk versions emit numbers or strings.
func ParseLsblk(js []byte) ([]BlockDevice, error) {
	var doc struct {
		Blockdevices []rawBlockDevice `json:"blockdevices"`
	}
	if err := json.Unmarshal(js, &doc); err != nil {
		return nil, err
	}
	return convertDevices(doc.Blockdevices), nil
}

func convertDevices(in []rawBlockDevice) []BlockDevice {
	out := make([]BlockDevice, 0, len(in))
	for _, d := range in {
		b := BlockDevice{Name: d.Name, Type: d.Type, SizeBytes: flexUint(d.Size), Mount: d.Mountpoint, Children: convertDevices(d.Children)}
		if r, ok := flexBool(d.Rota); ok {
			b.Rotational = &r
		}
		out = append(out, b)
	}
	return out
}

// RootDiskType reports "ssd", "hdd" or "unknown" for the device that holds "/".
func RootDiskType(devs []BlockDevice) string {
	for _, d := range devs {
		if holdsRoot(d) {
			switch {
			case d.Rotational == nil:
				return "unknown"
			case *d.Rotational:
				return "hdd"
			}
			return "ssd"
		}
	}
	return "unknown"
}

func holdsRoot(d BlockDevice) bool {
	if d.Mount == "/" {
		return true
	}
	for _, c := range d.Children {
		if holdsRoot(c) {
			return true
		}
	}
	return false
}

func flexUint(raw json.RawMessage) uint64 {
	var n uint64
	if json.Unmarshal(raw, &n) == nil {
		return n
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		n, _ = strconv.ParseUint(s, 10, 64)
	}
	return n
}

func flexBool(raw json.RawMessage) (bool, bool) {
	var b bool
	if json.Unmarshal(raw, &b) == nil {
		return b, true
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s == "1" || s == "true", true
	}
	return false, false
}
