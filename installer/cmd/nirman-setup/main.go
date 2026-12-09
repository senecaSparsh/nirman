// Command nirman-setup measures this machine and prints the profile and install path it would use.
// It changes nothing on the machine.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"nirman/installer/hardware"
	"nirman/installer/probe"
)

func main() {
	wipe := flag.Bool("allow-wipe", false, "consent to erase this machine for the Linux appliance")
	flag.Parse()
	h, err := probe.Local()
	if err != nil {
		fmt.Fprintln(os.Stderr, "nirman-setup:", err)
		os.Exit(1)
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(map[string]any{
		"hardware": h,
		"plan":     hardware.Plan(h),
		"install":  hardware.ChoosePath(h, *wipe),
	}); err != nil {
		fmt.Fprintln(os.Stderr, "nirman-setup:", err)
		os.Exit(1)
	}
}
