package hardware

import "testing"

func gb(n uint64) uint64 { return n * GiB }

func TestPlan(t *testing.T) {
	cases := []struct {
		name     string
		hw       Hardware
		tier     Tier
		blockers int
		warnings int
		ocr      bool
	}{
		{"4 GB is blocked", Hardware{Arch: "amd64", CPUCores: 4, RAMBytes: gb(4), FreeDiskBytes: gb(200), DiskType: "ssd"}, TierBlocked, 1, 0, false},
		{"one core is blocked", Hardware{Arch: "amd64", CPUCores: 1, RAMBytes: gb(16), FreeDiskBytes: gb(500), DiskType: "ssd"}, TierBlocked, 1, 0, false},
		{"40 GB disk is blocked", Hardware{Arch: "amd64", CPUCores: 8, RAMBytes: gb(16), FreeDiskBytes: gb(40), DiskType: "ssd"}, TierBlocked, 1, 0, false},
		{"32-bit is blocked", Hardware{Arch: "386", CPUCores: 4, RAMBytes: gb(8), FreeDiskBytes: gb(200), DiskType: "ssd"}, TierBlocked, 1, 0, false},
		{"6 GB is compact but tight", Hardware{Arch: "amd64", CPUCores: 4, RAMBytes: gb(6), FreeDiskBytes: gb(200), DiskType: "ssd"}, TierCompact, 0, 1, false},
		{"8 GB mini PC is compact", Hardware{Arch: "amd64", CPUCores: 4, RAMBytes: gb(8), FreeDiskBytes: gb(220), DiskType: "ssd"}, TierCompact, 0, 0, false},
		{"12 GB is standard", Hardware{Arch: "amd64", CPUCores: 6, RAMBytes: gb(12), FreeDiskBytes: gb(300), DiskType: "ssd"}, TierStandard, 0, 0, false},
		{"16 GB desktop is large", Hardware{Arch: "amd64", CPUCores: 8, RAMBytes: gb(16), FreeDiskBytes: gb(500), DiskType: "ssd"}, TierLarge, 0, 0, false},
		{"32 GB runs OCR", Hardware{Arch: "amd64", CPUCores: 8, RAMBytes: gb(32), FreeDiskBytes: gb(1000), DiskType: "ssd"}, TierLarge, 0, 0, true},
		{"4 cores cap 16 GB to standard", Hardware{Arch: "amd64", CPUCores: 4, RAMBytes: gb(16), FreeDiskBytes: gb(500), DiskType: "ssd"}, TierStandard, 0, 1, false},
		{"150 GB disk caps 16 GB to standard", Hardware{Arch: "amd64", CPUCores: 8, RAMBytes: gb(16), FreeDiskBytes: gb(150), DiskType: "ssd"}, TierStandard, 0, 1, false},
		{"hard drive warns", Hardware{Arch: "amd64", CPUCores: 8, RAMBytes: gb(16), FreeDiskBytes: gb(500), DiskType: "hdd"}, TierLarge, 0, 1, false},
		{"laptop warns", Hardware{Arch: "arm64", CPUCores: 8, RAMBytes: gb(16), FreeDiskBytes: gb(500), DiskType: "ssd", Laptop: true}, TierLarge, 0, 1, false},
	}
	for _, c := range cases {
		r := Plan(c.hw)
		if r.Profile.Tier != c.tier || len(r.Blockers) != c.blockers || len(r.Warnings) != c.warnings || r.Profile.OCREnabled != c.ocr {
			t.Errorf("%s: got tier=%s blockers=%d warnings=%d ocr=%v", c.name, r.Profile.Tier, len(r.Blockers), len(r.Warnings), r.Profile.OCREnabled)
		}
	}
}

func TestChoosePath(t *testing.T) {
	cases := []struct {
		name  string
		hw    Hardware
		wipe  bool
		path  InstallPath
		block int
	}{
		{"linux is kept", Hardware{OS: "linux"}, false, PathLinuxInPlace, 0},
		{"mac uses Docker Desktop", Hardware{OS: "darwin"}, false, PathMacDocker, 0},
		{"windows is erased only with consent", Hardware{OS: "windows", VirtEnabled: true}, true, PathLinuxWipe, 0},
		{"windows keeps Windows with WSL2", Hardware{OS: "windows", VirtEnabled: true}, false, PathWindowsWSL, 0},
		{"windows without virtualization is blocked", Hardware{OS: "windows", VirtEnabled: false}, false, PathWindowsWSL, 1},
		{"unknown OS is blocked", Hardware{OS: "plan9"}, false, "", 1},
	}
	for _, c := range cases {
		got := ChoosePath(c.hw, c.wipe)
		if got.Path != c.path || len(got.Blockers) != c.block {
			t.Errorf("%s: got path %q with %d blockers, want %q with %d", c.name, got.Path, len(got.Blockers), c.path, c.block)
		}
	}
}
