// Package hardware holds what the installer measured about a machine and the decisions made from it.
package hardware

// Hardware is the report a probe produces for one machine.
type Hardware struct {
	OS            string `json:"os"`
	Arch          string `json:"arch"`
	Model         string `json:"model,omitempty"`
	CPUModel      string `json:"cpuModel,omitempty"`
	CPUCores      int    `json:"cpuCores"`
	CPUThreads    int    `json:"cpuThreads"`
	RAMBytes      uint64 `json:"ramBytes"`
	VirtEnabled   bool   `json:"virtEnabled"`
	Laptop        bool   `json:"laptop"`
	FreeDiskBytes uint64 `json:"freeDiskBytes"`
	DiskType      string `json:"diskType"` // ssd, hdd or unknown
	DockerPresent bool   `json:"dockerPresent"`
}
