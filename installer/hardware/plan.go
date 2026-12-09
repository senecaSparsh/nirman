package hardware

import "fmt"

// GiB is one gibibyte in bytes.
const GiB = 1 << 30

// Tier is the size of profile a machine can carry.
type Tier string

const (
	TierBlocked  Tier = "blocked"
	TierCompact  Tier = "compact"
	TierStandard Tier = "standard"
	TierLarge    Tier = "large"
)

// Profile is the resource plan the Docker stack starts with.
type Profile struct {
	Tier                    Tier   `json:"tier"`
	AppMemoryMB             int    `json:"appMemoryMB"`
	PostgresMemoryMB        int    `json:"postgresMemoryMB"`
	PostgresSharedBuffersMB int    `json:"postgresSharedBuffersMB"`
	BackupRetentionDays     int    `json:"backupRetentionDays"`
	OCREnabled              bool   `json:"ocrEnabled"`
	ExpectedUsers           string `json:"expectedUsers"`
}

// Result is what the owner sees before anything on the machine changes.
type Result struct {
	Profile  Profile  `json:"profile"`
	Blockers []string `json:"blockers"`
	Warnings []string `json:"warnings"`
}

// InstallPath says how Nirman ends up running on the machine.
type InstallPath string

const (
	PathLinuxInPlace InstallPath = "linux-in-place"
	PathLinuxWipe    InstallPath = "linux-wipe"
	PathWindowsWSL   InstallPath = "windows-wsl2"
	PathMacDocker    InstallPath = "macos-docker-desktop"
)

// PathChoice is the install path plus what must be fixed or confirmed before it can run.
type PathChoice struct {
	Path     InstallPath `json:"path"`
	Blockers []string    `json:"blockers"`
	Warnings []string    `json:"warnings"`
}

// Profiles follow the capacity model in docs/CAPACITY.md: container RAM sets concurrency,
// Postgres gets a fixed share, and the rest is left to the operating system.
var profiles = map[Tier]Profile{
	TierCompact:  {Tier: TierCompact, AppMemoryMB: 2048, PostgresMemoryMB: 2048, PostgresSharedBuffersMB: 512, BackupRetentionDays: 7, ExpectedUsers: "about 25 to 50"},
	TierStandard: {Tier: TierStandard, AppMemoryMB: 4096, PostgresMemoryMB: 3072, PostgresSharedBuffersMB: 768, BackupRetentionDays: 14, ExpectedUsers: "about 100"},
	TierLarge:    {Tier: TierLarge, AppMemoryMB: 6144, PostgresMemoryMB: 4096, PostgresSharedBuffersMB: 1024, BackupRetentionDays: 30, ExpectedUsers: "about 150"},
}

func rank(t Tier) int {
	switch t {
	case TierLarge:
		return 3
	case TierStandard:
		return 2
	case TierCompact:
		return 1
	}
	return 0
}

func lower(a, b Tier) Tier {
	if rank(a) <= rank(b) {
		return a
	}
	return b
}

// Plan picks the best profile the measured machine can carry. It only reads its input.
func Plan(h Hardware) Result {
	r := Result{Blockers: []string{}, Warnings: []string{}}
	ram, free := h.RAMBytes/GiB, h.FreeDiskBytes/GiB
	if h.Arch != "amd64" && h.Arch != "arm64" {
		r.Blockers = append(r.Blockers, fmt.Sprintf("unsupported processor %q: a 64-bit amd64 or arm64 machine is required", h.Arch))
	}
	if ram < 6 {
		r.Blockers = append(r.Blockers, fmt.Sprintf("%d GB RAM is below the 6 GB minimum", ram))
	}
	if h.CPUCores < 2 {
		r.Blockers = append(r.Blockers, "at least 2 CPU cores are required")
	}
	if free < 60 {
		r.Blockers = append(r.Blockers, fmt.Sprintf("%d GB free disk is below the 60 GB minimum", free))
	}
	if len(r.Blockers) > 0 {
		r.Profile.Tier = TierBlocked
		return r
	}

	byRAM := TierCompact
	switch {
	case ram >= 16:
		byRAM = TierLarge
	case ram >= 10:
		byRAM = TierStandard
	}
	byCores := TierCompact
	switch {
	case h.CPUCores >= 6:
		byCores = TierLarge
	case h.CPUCores >= 4:
		byCores = TierStandard
	}
	byDisk := TierLarge
	switch {
	case free < 120:
		byDisk = TierCompact
	case free < 200:
		byDisk = TierStandard
	}
	tier := lower(byRAM, lower(byCores, byDisk))

	if ram < 8 {
		r.Warnings = append(r.Warnings, fmt.Sprintf("%d GB RAM is tight: 8 GB or more is recommended", ram))
	}
	if rank(byCores) < rank(byRAM) {
		r.Warnings = append(r.Warnings, fmt.Sprintf("%d CPU cores limit this machine to the %s profile", h.CPUCores, tier))
	}
	if rank(byDisk) < rank(byRAM) {
		r.Warnings = append(r.Warnings, fmt.Sprintf("%d GB free disk limits this machine to the %s profile", free, tier))
	}
	switch h.DiskType {
	case "ssd":
	case "hdd":
		r.Warnings = append(r.Warnings, "the data disk is a hard drive: the database will be slow, an SSD is strongly recommended")
	default:
		r.Warnings = append(r.Warnings, "the disk type could not be detected: confirm it is an SSD")
	}
	if h.Laptop {
		r.Warnings = append(r.Warnings, "this is a laptop: it must stay plugged in and never sleep, which the installer will set")
	}

	p := profiles[tier]
	p.OCREnabled = tier == TierLarge && ram >= 24
	r.Profile = p
	return r
}

// ChoosePath picks the install path for a machine. wipeAllowed is the owner's explicit consent
// to erase a Windows machine for the Linux appliance; without it nothing is erased.
func ChoosePath(h Hardware, wipeAllowed bool) PathChoice {
	c := PathChoice{Blockers: []string{}, Warnings: []string{}}
	switch h.OS {
	case "linux":
		c.Path = PathLinuxInPlace
	case "darwin":
		c.Path = PathMacDocker
		c.Warnings = append(c.Warnings, "Docker Desktop is free only for companies under 250 employees and $10M revenue; larger companies need a paid plan")
	case "windows":
		if wipeAllowed {
			c.Path = PathLinuxWipe
			c.Warnings = append(c.Warnings, "every file on this machine will be erased")
			break
		}
		c.Path = PathWindowsWSL
		c.Warnings = append(c.Warnings, "this machine must restart unattended: the installer sets auto-login and a startup task")
		if !h.VirtEnabled {
			c.Blockers = append(c.Blockers, "virtualization is off: turn on Intel VT-x or AMD-V in the BIOS, then run the installer again")
		}
	default:
		c.Blockers = append(c.Blockers, fmt.Sprintf("operating system %q is not supported", h.OS))
	}
	return c
}
