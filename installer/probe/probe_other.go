//go:build !linux && !darwin

package probe

import (
	"fmt"
	"runtime"

	"nirman/installer/hardware"
)

func probeOS() (hardware.Hardware, error) {
	return hardware.Hardware{}, fmt.Errorf("the %s probe is not built yet", runtime.GOOS)
}
