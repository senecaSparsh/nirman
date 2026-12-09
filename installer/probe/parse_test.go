package probe

import "testing"

const meminfoSample = "MemTotal:       16314988 kB\nMemFree:         1234567 kB\n"

const cpuinfoX86 = `processor	: 0
model name	: Intel(R) N100
physical id	: 0
core id		: 0
flags		: fpu sse vmx

processor	: 1
model name	: Intel(R) N100
physical id	: 0
core id		: 0
flags		: fpu sse vmx

processor	: 2
model name	: Intel(R) N100
physical id	: 0
core id		: 1
flags		: fpu sse vmx

processor	: 3
model name	: Intel(R) N100
physical id	: 0
core id		: 1
flags		: fpu sse vmx
`

const cpuinfoARM = "processor\t: 0\nBogoMIPS\t: 48.00\n\nprocessor\t: 1\nBogoMIPS\t: 48.00\n"

const lsblkSSDRoot = `{"blockdevices":[
 {"name":"sda","type":"disk","size":"512110190592","rota":false,"mountpoint":null,"children":[
   {"name":"sda1","type":"part","size":536870912,"rota":false,"mountpoint":"/boot/efi"},
   {"name":"sda2","type":"part","size":511570000000,"rota":false,"mountpoint":"/"}]},
 {"name":"sdb","type":"disk","size":"2000398934016","rota":"1","mountpoint":null,"children":[
   {"name":"sdb1","type":"part","size":"2000397885440","rota":"1","mountpoint":"/data"}]}]}`

const lsblkHDDRoot = `{"blockdevices":[{"name":"sdb","type":"disk","size":"2000398934016","rota":"1","mountpoint":null,"children":[{"name":"sdb1","type":"part","size":"2000397885440","rota":"1","mountpoint":"/"}]}]}`

func TestParseMemTotal(t *testing.T) {
	if got := ParseMemTotal(meminfoSample); got != 16314988*1024 {
		t.Fatalf("MemTotal = %d", got)
	}
}

func TestParseCPU(t *testing.T) {
	cores, threads, model, virt := ParseCPU(cpuinfoX86)
	if cores != 2 || threads != 4 || model != "Intel(R) N100" || !virt {
		t.Errorf("x86: cores=%d threads=%d model=%q virt=%v", cores, threads, model, virt)
	}
	cores, threads, _, virt = ParseCPU(cpuinfoARM)
	if cores != 2 || threads != 2 || virt {
		t.Errorf("arm: cores=%d threads=%d virt=%v", cores, threads, virt)
	}
}

func TestParseDFAvailable(t *testing.T) {
	out := "Filesystem     1024-blocks      Used Available Capacity Mounted on\n/dev/disk3s1s1   976490576 500000000 476490576    52% /\n"
	if got := ParseDFAvailable(out); got != 476490576*1024 {
		t.Fatalf("available = %d", got)
	}
}

func TestIsLaptop(t *testing.T) {
	if !IsLaptop("10", false) || IsLaptop("3", false) || !IsLaptop("3", true) {
		t.Fatal("laptop detection is wrong")
	}
}

func TestIsLaptopFromPmset(t *testing.T) {
	if !IsLaptopFromPmset("Now drawing from 'AC Power'\n -InternalBattery-0 (id=24117347)\t88%; charging") || IsLaptopFromPmset("Now drawing from 'AC Power'\n") {
		t.Fatal("pmset laptop detection is wrong")
	}
}

func TestRootDiskType(t *testing.T) {
	cases := []struct{ name, js, want string }{
		{"root on SSD", lsblkSSDRoot, "ssd"},
		{"root on hard drive", lsblkHDDRoot, "hdd"},
	}
	for _, c := range cases {
		devs, err := ParseLsblk([]byte(c.js))
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got := RootDiskType(devs); got != c.want {
			t.Errorf("%s: got %q want %q", c.name, got, c.want)
		}
	}
	if got := RootDiskType(nil); got != "unknown" {
		t.Errorf("no lsblk data: got %q", got)
	}
}
