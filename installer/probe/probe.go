// Package probe measures the machine the installer runs on.
package probe

import "nirman/installer/hardware"

// Local measures this machine.
func Local() (hardware.Hardware, error) {
	return probeOS()
}
